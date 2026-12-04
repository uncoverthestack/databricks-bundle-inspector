import * as path from "node:path";
import * as vscode from "vscode";
import type { BundleGraph } from "../bundle/graph/bundleGraph.js";
import type { TaskNodeData } from "../bundle/resources/task.js";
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
  values: Map<string, SqlPreviewValue>;
  /** One set of values per for-each item, when the inputs are written in the bundle. */
  items?: Array<Map<string, SqlPreviewValue>>;
}

const samePath = (a: string, b: string) =>
  process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The values a SQL file task passes: the job's parameters, then the task's, the job's winning on a shared name. */
function valuesFor(data: TaskNodeData): Map<string, SqlPreviewValue> {
  const values = new Map<string, SqlPreviewValue>();
  for (const parameter of data.taskParameterReferences) {
    if (parameter.ignoredByJob) continue;
    const value = parameter.effectiveValue ?? parameter.value;
    if (value === undefined) continue;
    const source = parameter.isOverriddenByJob && parameter.jobParameterName
      ? `task parameter, from job parameter ${parameter.jobParameterName}`
      : "task parameter";
    values.set(parameter.name, { value, source, ...(parameter.isOverriddenByJob ? { fromJobParameter: true } : {}) });
  }
  for (const parameter of data.jobParameterReferences) {
    if (parameter.default === undefined) continue;
    const task = data.taskParameterReferences.find((p) => p.name === parameter.name);
    const over = task?.value !== undefined && task.value !== parameter.default ? ` (the job's value is used over the task's ${task.value})` : "";
    values.set(parameter.name, { value: parameter.default, source: `job parameter${over}`, fromJobParameter: true });
  }
  return values;
}

export class SqlPreviewIndex {
  private readonly graphs = new Map<string, BundleGraph>();

  set(bundleRoot: string, graph: BundleGraph | undefined): void {
    if (graph) this.graphs.set(bundleRoot, graph);
  }

  forget(bundleRoot: string): void {
    this.graphs.delete(bundleRoot);
  }

  /** Every SQL file task that runs this file, in every bundle checked. */
  usesOf(filePath: string): SqlFileUse[] {
    const uses: SqlFileUse[] = [];
    for (const graph of this.graphs.values()) {
      for (const node of graph.nodes) {
        const task = node.taskData;
        if (!task) continue;
        for (const data of task.nestedTask ? [task, task.nestedTask] : [task]) {
          const runsFile = data.fileReferences.some(
            (ref) => ref.referenceType === "sql" && ref.source !== "GIT" && ref.resolvedPath && samePath(ref.resolvedPath, filePath),
          );
          if (!runsFile) continue;
          const values = valuesFor({ ...data, jobParameterReferences: task.jobParameterReferences });
          const items = data === task.nestedTask ? forEachItemValues(values, task.forEachInputs) : undefined;
          uses.push({ taskName: node.displayName, values, ...(items ? { items } : {}) });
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
    } else if (first.kind === "reference_in_file") {
      markdown.appendMarkdown("Not filled in SQL files, stays as written. Pass it in a task parameter to use it.");
    } else {
      markdown.appendMarkdown("Databricks will run this line as:\n\n");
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
        }
      }
      for (const note of notes) markdown.appendMarkdown(`${escapeMarkdown(note)}  \n`);
      const fromJob = uses.some((use) => placeholdersIn(line).some((p) => !p.badPadding && use.values.get(p.name)?.fromJobParameter));
      markdown.appendMarkdown(`\nValues as set outside any target; a target can change them.${fromJob ? " Run now can change job parameters." : ""} `);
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
export class SqlPreviewContentProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly index: SqlPreviewIndex) {}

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
  await vscode.commands.executeCommand("vscode.diff", uri, right, `${path.basename(uri.fsPath)} ↔ as run${task ? ` by ${task}` : ""} (preview)`);
}
