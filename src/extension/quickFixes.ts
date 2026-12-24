import * as vscode from "vscode";
import type { InspectorIssueKind, IssueFix } from "../bundle/issues.js";
import { ignoreCommentAbove } from "../bundle/ignoreComments.js";
import { fixEdit } from "../bundle/quickFix.js";
import { codeValue } from "../bundle/issueDocs.js";

/** A fix the last check offered, keyed to the diagnostic it belongs to. */
export interface StoredFix extends IssueFix {
  kind: InspectorIssueKind;
  /** 0-based, as the diagnostic's range. */
  line: number;
  /** 1-based, as the issue reported it. */
  column?: number | undefined;
  message: string;
}

// VS Code hands the provider copies of its diagnostics, not the objects the extension
// created, so fixes are found again by file, line and message. Files are keyed by
// `Uri.toString()`, which gives one spelling of a Windows drive letter.
const fixesByBundle = new Map<string, Map<string, StoredFix[]>>();

/** A finding a comment can hide (#760), known by the diagnostic that shows it. */
export type IgnorableFinding = Pick<StoredFix, "kind" | "line" | "message">;
const ignorableByBundle = new Map<string, ReadonlyMap<string, readonly IgnorableFinding[]>>();

/** Replaces the fixes a bundle offers, and the findings a comment can hide, with those from its latest check. */
export function setBundleFixes(
  bundleRoot: string,
  fixes: Map<string, StoredFix[]>,
  ignorable: ReadonlyMap<string, readonly IgnorableFinding[]> = new Map(),
): void {
  fixesByBundle.set(bundleRoot, fixes);
  ignorableByBundle.set(bundleRoot, ignorable);
}

export function forgetBundleFixes(bundleRoot: string): void {
  fixesByBundle.delete(bundleRoot);
  ignorableByBundle.delete(bundleRoot);
}

const isAbout = (finding: IgnorableFinding, diagnostic: vscode.Diagnostic): boolean =>
  finding.line === diagnostic.range.start.line &&
  finding.message === diagnostic.message &&
  finding.kind === codeValue(diagnostic.code);

export const IGNORE_LINE_TITLE = "Ignore warnings on this line";

/** Writes `# dabi-ignore` above each line that has a finding a comment can hide. */
function ignoreActions(document: vscode.TextDocument, diagnostics: readonly vscode.Diagnostic[]): vscode.CodeAction[] {
  const key = document.uri.toString();
  const byLine = new Map<number, vscode.Diagnostic[]>();
  for (const diagnostic of diagnostics) {
    if (![...ignorableByBundle.values()].some((files) => files.get(key)?.some((finding) => isAbout(finding, diagnostic)))) continue;
    const { line } = diagnostic.range.start;
    byLine.set(line, [...(byLine.get(line) ?? []), diagnostic]);
  }
  return [...byLine].flatMap(([line, hidden]) => {
    const comment = ignoreCommentAbove(document.uri.fsPath, document.getText(), line + 1);
    if (comment === undefined) return [];
    const action = new vscode.CodeAction(IGNORE_LINE_TITLE, vscode.CodeActionKind.QuickFix);
    action.edit = new vscode.WorkspaceEdit();
    action.edit.insert(document.uri, new vscode.Position(line, 0), comment);
    action.diagnostics = hidden;
    return [action];
  });
}

/** A fix and the fixes of the bundle it came from. */
interface FoundFix {
  fix: StoredFix;
  bundleRoot: string;
  bundleFixes: ReadonlyMap<string, StoredFix[]>;
}

function storedFixFor(uri: vscode.Uri, diagnostic: vscode.Diagnostic): FoundFix | undefined {
  for (const [bundleRoot, fixes] of fixesByBundle) {
    const match = fixes
      .get(uri.toString())
      ?.find((fix) => isAbout(fix, diagnostic));
    if (match) return { fix: match, bundleRoot, bundleFixes: fixes };
  }
  return undefined;
}

/** Every fix of one kind a bundle's last check offered, with the file each is in. */
export function fixesOfKind(
  bundleFixes: ReadonlyMap<string, readonly StoredFix[]>,
  kind: InspectorIssueKind,
): Array<{ file: string; fix: StoredFix }> {
  const found: Array<{ file: string; fix: StoredFix }> = [];
  const seen = new Set<string>();
  for (const [file, fixes] of bundleFixes) {
    for (const fix of fixes) {
      if (fix.kind !== kind || fix.column === undefined) continue;
      // One finding per place: two tasks can report the same value at the same spot.
      const place = `${file}\n${fix.line}\n${fix.column}`;
      if (seen.has(place)) continue;
      seen.add(place);
      found.push({ file, fix });
    }
  }
  return found;
}

/** The text a fix replaces in a document, or `undefined` when the line no longer holds it. */
function replacementIn(document: vscode.TextDocument, fix: StoredFix): { range: vscode.Range; text: string } | undefined {
  if (fix.column === undefined || fix.line >= document.lineCount) return undefined;
  const edit = fixEdit(document.lineAt(fix.line).text, fix.oldText, fix.newText, fix.column);
  if (!edit) return undefined;
  return { range: new vscode.Range(fix.line, edit.start, fix.line, edit.end), text: edit.text };
}

export const QUICK_FIX_APPLIED_COMMAND = "databricksBundleInspector.quickFixApplied";

/**
 * Offers the inspector's fixes in the Quick Fix menu (the light bulb), only while the
 * file still holds the value the check read, at the place it read it. Below them, in code files
 * too, an entry that ignores the line's warnings.
 */
export class InspectorQuickFixProvider implements vscode.CodeActionProvider {
  async provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): Promise<vscode.CodeAction[]> {
    const ignore = ignoreActions(document, context.diagnostics);
    // The fixes replace YAML values; code gets no edit but the comment.
    if (document.languageId !== "yaml") return ignore;
    const actions: vscode.CodeAction[] = [];
    const fixAllOffered = new Set<string>();
    for (const diagnostic of context.diagnostics) {
      const found = storedFixFor(document.uri, diagnostic);
      if (!found) continue;
      const { fix } = found;
      const edit = replacementIn(document, fix);
      if (!edit) continue;

      const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
      action.edit = new vscode.WorkspaceEdit();
      action.edit.replace(document.uri, edit.range, edit.text);
      action.diagnostics = [diagnostic];
      action.isPreferred = true;
      action.command = { command: QUICK_FIX_APPLIED_COMMAND, title: "", arguments: [fix.kind] };
      actions.push(action);
      // Look before changing: the suggested file next to the YAML, without leaving it.
      if (fix.opens) {
        const open = new vscode.CodeAction(`Open "${fix.newText}" to the side`, vscode.CodeActionKind.QuickFix);
        open.command = {
          command: "vscode.open",
          title: open.title,
          arguments: [vscode.Uri.file(fix.opens), { viewColumn: vscode.ViewColumn.Beside, preview: true, preserveFocus: true }],
        };
        open.diagnostics = [diagnostic];
        actions.push(open);
      }
      // The same mistake in other tasks: all of them in one step (#985).
      const offered = `${found.bundleRoot}\n${fix.kind}`;
      if (fixAllOffered.has(offered)) continue;
      fixAllOffered.add(offered);
      const all = await fixAllAction(document, found, diagnostic);
      if (all) actions.push(all);
    }
    return [...actions, ...ignore];
  }
}

/**
 * One action that applies every fix of the same kind in the bundle, each only where its
 * file still holds the value the check read. Offered when two or more still apply.
 */
async function fixAllAction(
  current: vscode.TextDocument,
  found: FoundFix,
  diagnostic: vscode.Diagnostic,
): Promise<vscode.CodeAction | undefined> {
  const sameKind = fixesOfKind(found.bundleFixes, found.fix.kind);
  if (sameKind.length < 2) return undefined;
  const edit = new vscode.WorkspaceEdit();
  let count = 0;
  const documents = new Map<string, vscode.TextDocument | undefined>([[current.uri.toString(), current]]);
  for (const { file, fix } of sameKind) {
    if (!documents.has(file)) {
      // Reads the file as it is now, with unsaved changes if it is open; shows nothing.
      documents.set(file, await vscode.workspace.openTextDocument(vscode.Uri.parse(file)).then((d) => d, () => undefined));
    }
    const document = documents.get(file);
    const replacement = document && replacementIn(document, fix);
    if (!document || !replacement) continue;
    edit.replace(document.uri, replacement.range, replacement.text);
    count++;
  }
  if (count < 2) return undefined;
  const action = new vscode.CodeAction(`Fix all ${count} in this bundle`, vscode.CodeActionKind.QuickFix);
  action.edit = edit;
  action.diagnostics = [diagnostic];
  action.command = { command: QUICK_FIX_APPLIED_COMMAND, title: "", arguments: [found.fix.kind] };
  return action;
}
