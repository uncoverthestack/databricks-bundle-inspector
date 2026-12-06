import * as path from "node:path";
import * as vscode from "vscode";
import type { BundleGraph } from "../bundle/graph/bundleGraph.js";
import { effectiveParameters, valueText, type EffectiveParameter } from "../bundle/parameterValues.js";
import {
  forEachItemValues,
  isReferenceName,
  placeholdersIn,
  previewPlaceholder,
  previewText,
  type SqlPreviewValue,
} from "../bundle/sqlPreview.js";

export const SQL_PREVIEW_SCHEME = "dbi-sql-preview";
export const SQL_PREVIEW_COMMAND = "databricksBundleInspector.previewSqlFile";

/** A task that runs a SQL file, with the values it passes to it. */
interface SqlFileUse {
  taskName: string;
  /** The target the values are for: the one picked in the graph. None: values outside any target. */
  target?: string;
  /** The target picked in the graph whose check failed, so the values are outside any target. */
  fellBack?: { target: string; needsSignIn: boolean };
  /** Parameter names whose value comes from a `${var.x}`, which `--var` or `BUNDLE_VAR_` can change. */
  fromVariable: Set<string>;
  values: Map<string, SqlPreviewValue>;
  /** One set of values per for-each item, when the inputs are written in the bundle. */
  items?: Array<Map<string, SqlPreviewValue>>;
}

const samePath = (a: string, b: string) =>
  process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** How the preview words each of a task's {@link effectiveParameters}. */
function previewValues(parameters: ReadonlyMap<string, EffectiveParameter>): Map<string, SqlPreviewValue> {
  return new Map(
    [...parameters].map(([name, { value, origin }]) => {
      const fromJob = origin.jobParameter !== undefined;
      const replaced = origin.replacedTaskValue !== undefined ? ` (the job's value is used over the task's ${origin.replacedTaskValue})` : "";
      const source = origin.kind === "job"
        ? `job parameter${replaced}`
        : fromJob ? `task parameter, from job parameter ${origin.jobParameter}` : "task parameter";
      return [name, { value: valueText(value), source, ...(fromJob ? { fromJobParameter: true } : {}) }];
    }),
  );
}

/** Why a target picked in the graph fell back, by its fallback code: these need a sign-in. */
const SIGN_IN_CODES = new Set(["not_logged_in", "no_profile", "several_profiles", "login_expired", "login_other", "login_unreachable"]);

/** What the graph shows for its bundle: the picked target's graph, or why that target fell back. */
export type PickedTarget =
  | { target: string; graph: BundleGraph }
  | { target: string; fellBackCode: string | undefined };

export class SqlPreviewIndex {
  /** Each bundle's check outside any target, the one the Problems panel uses. */
  private readonly graphs = new Map<string, BundleGraph>();
  /** The target picked in the graph, for the one bundle the graph shows. */
  private picked: { bundleRoot: string; picked: PickedTarget } | undefined;
  private readonly listeners = new Set<() => void>();

  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  set(bundleRoot: string, graph: BundleGraph | undefined): void {
    if (!graph) return;
    this.graphs.set(bundleRoot, graph);
    this.notify();
  }

  /** The graph's bundle and target. `undefined` when the graph shows no target or is closed. */
  setPicked(bundleRoot: string, picked: PickedTarget | undefined): void {
    this.picked = picked ? { bundleRoot, picked } : undefined;
    this.notify();
  }

  forget(bundleRoot: string): void {
    this.graphs.delete(bundleRoot);
    if (this.picked?.bundleRoot === bundleRoot) this.picked = undefined;
    this.notify();
  }

  /** Every SQL file task that runs this file, in every bundle checked. */
  usesOf(filePath: string): SqlFileUse[] {
    const uses: SqlFileUse[] = [];
    const roots = new Set(this.graphs.keys());
    if (this.picked && "graph" in this.picked.picked) roots.add(this.picked.bundleRoot);
    for (const bundleRoot of roots) {
      const outside = this.graphs.get(bundleRoot);
      const picked = this.picked?.bundleRoot === bundleRoot ? this.picked.picked : undefined;
      const graph = picked && "graph" in picked ? picked.graph : outside;
      if (!graph) continue;
      const shown = picked && "graph" in picked
        ? { target: picked.target }
        : picked ? { fellBack: { target: picked.target, needsSignIn: SIGN_IN_CODES.has(picked.fellBackCode ?? "") } } : {};
      for (const node of graph.nodes) {
        const task = node.taskData;
        if (!task) continue;
        for (const data of task.nestedTask ? [task, task.nestedTask] : [task]) {
          const runsFile = data.fileReferences.some(
            (ref) => ref.referenceType === "sql" && ref.source !== "GIT" && ref.resolvedPath && samePath(ref.resolvedPath, filePath),
          );
          if (!runsFile) continue;
          const parameters = effectiveParameters({
            taskParameterReferences: data.taskParameterReferences,
            jobParameterReferences: task.jobParameterReferences,
            variableReferences: [...task.variableReferences, ...data.variableReferences],
          });
          const values = previewValues(parameters);
          const items = data === task.nestedTask ? forEachItemValues(values, task.forEachInputs) : undefined;
          const fromVariable = new Set([...parameters].filter(([, p]) => p.fromVariable).map(([name]) => name));
          uses.push({ taskName: node.displayName, values, fromVariable, ...shown, ...(items ? { items } : {}) });
        }
      }
    }
    return uses;
  }
}

/** A Markdown code span: backslashes don't escape inside one, so the fence is longer than any backtick run in the text. */
const code = (text: string) => {
  const fence = "`".repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  return `${fence} ${text} ${fence}`;
};

export class SqlPreviewHoverProvider implements vscode.HoverProvider {
  constructor(private readonly index: SqlPreviewIndex) {}

  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    if (document.uri.scheme !== "file" || !document.fileName.toLowerCase().endsWith(".sql")) return undefined;
    const line = document.lineAt(position.line).text;
    const placeholder = placeholdersIn(line).find((p) => position.character >= p.start && position.character < p.end);
    if (!placeholder) return undefined;
    const uses = this.index.usesOf(document.fileName);
    if (uses.length === 0) return undefined;

    const markdown = new vscode.MarkdownString();
    const several = uses.length > 1;
    const first = previewPlaceholder(placeholder, uses[0]!.values);
    if (first.kind === "bad_padding") {
      markdown.appendMarkdown("Not filled in: only spaces are allowed inside the braces.");
    } else if (uses.every((use) => previewPlaceholder(placeholder, use.values).kind === "reference_in_file")) {
      markdown.appendMarkdown("Not filled in SQL files, stays as written. Pass it in a task parameter to use it.");
    } else {
      const fellBack = uses[0]!.fellBack;
      if (fellBack) {
        const target = escapeMarkdown(fellBack.target);
        markdown.appendMarkdown(fellBack.needsSignIn
          ? `Showing values outside any target: ${target} needs a sign-in. Sign in from the graph to see ${target}'s values.\n\n`
          : `Showing values outside any target: ${target} couldn't be checked. The graph says why.\n\n`);
      }
      const target = uses[0]!.target;
      markdown.appendMarkdown(`Databricks will run this line as${target ? ` (target ${escapeMarkdown(target)})` : ""}:\n\n`);
      for (const use of uses) {
        const who = several ? `${escapeMarkdown(use.taskName)}: ` : "";
        if (use.items) {
          use.items.forEach((values, i) => markdown.appendMarkdown(`${who}item ${i + 1}: ${code(previewText(line, values).trim())}  \n`));
          markdown.appendMarkdown("\n");
        } else {
          markdown.appendMarkdown(`${who}${code(previewText(line, use.values).trim())}\n\n`);
        }
      }
      const notes = new Set<string>();
      for (const use of uses) {
        for (const p of placeholdersIn(line)) {
          const preview = previewPlaceholder(p, use.values);
          const who = several ? ` (${use.taskName})` : "";
          const shadows = isReferenceName(p.name) ? ". This name matches a Databricks reference, so this value is used, not Databricks' own" : "";
          if (preview.kind === "filled") notes.add(`${p.name}: ${preview.value.source}${shadows}${who}`);
          if (preview.kind === "run_time") notes.add(`${p.name}: ${preview.value.source}, ${preview.reference}. Filled in when the job runs.${who}`);
          if (preview.kind === "variable") notes.add(`${p.name}: ${preview.value.source}, variable ${preview.variable}. Its value depends on the target.${who}`);
          if (preview.kind === "not_passed") notes.add(`${p.name}: not passed, stays as written.${who}`);
          if (preview.kind === "reference_in_file") notes.add(`${p.name}: not filled in SQL files, stays as written.${who}`);
        }
      }
      for (const note of notes) markdown.appendMarkdown(`${escapeMarkdown(note)}  \n`);
      const names = placeholdersIn(line).filter((p) => !p.badPadding).map((p) => p.name);
      const fromJob = uses.some((use) => names.some((name) => use.values.get(name)?.fromJobParameter));
      const fromVariable = uses.some((use) => names.some((name) => use.fromVariable.has(name)));
      const footer = [
        !target && !fellBack ? "Values as set outside any target; a target can change them." : "",
        fromVariable ? "Variables can also be set with --var or BUNDLE_VAR_ when deploying." : "",
        fromJob ? "Run now can change job parameters." : "",
      ].filter(Boolean).join(" ");
      markdown.appendMarkdown(`\n${escapeMarkdown(footer)}${footer ? " " : ""}`);
      markdown.appendMarkdown(`[Preview whole file](command:${SQL_PREVIEW_COMMAND}?${encodeURIComponent(JSON.stringify([document.uri.toString()]))})`);
      markdown.isTrusted = { enabledCommands: [SQL_PREVIEW_COMMAND] };
    }
    return new vscode.Hover(markdown, new vscode.Range(position.line, placeholder.start, position.line, placeholder.end));
  }
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+!|<>]/g, (ch) => `\\${ch}`);
}

/** The read-only "as run" side of the whole-file preview: `dbi-sql-preview:<file>?<task index>`. */
export class SqlPreviewContentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;
  private readonly stopListening: () => void;

  constructor(private readonly index: SqlPreviewIndex) {
    this.stopListening = this.index.onDidChange(() => this.refresh());
  }

  /** Refreshes open preview tabs — all of them, or only those backing `filePath`. */
  refresh(filePath?: string): void {
    for (const doc of vscode.workspace.textDocuments ?? []) {
      if (doc.uri.scheme !== SQL_PREVIEW_SCHEME) continue;
      if (filePath !== undefined && !samePath(decodeURIComponent(doc.uri.fragment), filePath)) continue;
      this.changed.fire(doc.uri);
    }
  }

  dispose(): void {
    this.stopListening();
    this.changed.dispose();
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const filePath = decodeURIComponent(uri.fragment);
    const use = this.index.usesOf(filePath)[Number(uri.query) || 0];
    const text = (await vscode.workspace.openTextDocument(vscode.Uri.file(filePath))).getText();
    return use ? previewText(text, use.values) : text;
  }
}

/** Opens the file beside the text Databricks will run, one view per task that runs it. */
export async function openSqlPreview(index: SqlPreviewIndex, uriText: unknown): Promise<void> {
  const uri = typeof uriText === "string" ? vscode.Uri.parse(uriText) : vscode.window.activeTextEditor?.document.uri;
  if (!uri) return;
  const uses = index.usesOf(uri.fsPath);
  let chosen = 0;
  if (uses.length > 1) {
    const picked = await vscode.window.showQuickPick(uses.map((use, i) => ({ label: use.taskName, i })), { placeHolder: "Which task's values?" });
    if (!picked) return;
    chosen = picked.i;
  }
  const right = vscode.Uri.from({ scheme: SQL_PREVIEW_SCHEME, path: `/${path.basename(uri.fsPath)} (as run)`, query: String(chosen), fragment: encodeURIComponent(uri.fsPath) });
  const task = uses[chosen]?.taskName;
  const target = uses[chosen]?.target;
  await vscode.commands.executeCommand("vscode.diff", uri, right, `${path.basename(uri.fsPath)} ↔ as run${task ? ` by ${task}` : ""}${target ? ` in ${target}` : ""} (preview)`);
}
