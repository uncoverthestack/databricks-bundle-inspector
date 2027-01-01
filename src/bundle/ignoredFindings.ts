/**
 * Takes out the findings a `# dabi-ignore` comment hides (#760), and says so when a comment
 * hides nothing. What is taken out is returned too, so every place that shows findings can say
 * how many were ignored.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import type { BundleGraph, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { forEachLimited } from "./forEachLimited.js";
import { ignoreCommentsIn, type IgnoreComment } from "./ignoreComments.js";
import { BUNDLE_FILE_NAMES } from "./includeFiles.js";
import type { InspectorIssue, InspectorIssueKind } from "./issues.js";
import { isNotChecked } from "./notCheckedFindings.js";
import { sameModuleKey } from "./repeatedFindings.js";

/** Never hidden: the Databricks CLI's own message, and checks that couldn't run. */
const NEVER_IGNORED: ReadonlySet<InspectorIssueKind> = new Set([
  "cli_diagnostic",
  "inspector_check_failed",
  "file_scan_failed",
]);

/**
 * Whether a comment can hide a finding. One without a line has no line to put a comment on, and
 * a note about what wasn't checked is not a warning: hiding it would make the bundle look checked.
 */
export function canBeIgnored(issue: Pick<InspectorIssue, "kind" | "file" | "line">): boolean {
  return issue.file !== undefined && issue.line !== undefined && !NEVER_IGNORED.has(issue.kind) && !isNotChecked(issue);
}

export interface FindingsAfterIgnoring {
  /** What to show: every finding no comment hides, and one per comment that hides nothing. */
  issues: InspectorIssue[];
  /** What the comments hide. */
  ignored: InspectorIssue[];
}

export interface IgnoreContext {
  bundleRoot: string;
  graph: Pick<BundleGraph, "nodes" | "edges">;
  /** The CLI's output the findings came from. */
  bundle: Pick<ParsedBundleConfig, "include" | "targets">;
  /** The real target checked; nothing for the structural preview. */
  target?: string | undefined;
}

/**
 * The CLI's own errors whose every stand-in a comment hides (#1499). Validate stopped there, so
 * without them a bundle that can't be deployed would look fine. At the line of the finding when the
 * CLI names none.
 */
function cliErrorsNoLongerSaid(kept: readonly InspectorIssue[], ignored: readonly InspectorIssue[]): InspectorIssue[] {
  const said = new Set(kept.map(({ cliError }) => cliError));
  const errors: InspectorIssue[] = [];
  for (const { cliError, file, line, column, taskId, taskName } of ignored) {
    if (cliError === undefined || said.has(cliError)) continue;
    said.add(cliError);
    errors.push({
      ...cliError,
      ...(cliError.line === undefined && file !== undefined ? { file, ...(line !== undefined ? { line } : {}), ...(column !== undefined ? { column } : {}) } : {}),
      ...(taskId !== undefined && cliError.resourceId === undefined ? { taskId, ...(taskName !== undefined ? { taskName } : {}) } : {}),
      fixHint: "Change this before you deploy: with this target, bundle validate and deploy both stop here. A dabi-ignore comment can't hide it.",
    });
  }
  return errors;
}

const withoutCliError = (issues: readonly InspectorIssue[]): InspectorIssue[] =>
  issues.map(({ cliError: _cliError, ...issue }) => issue);

/** How many files are read at once. */
const READ_LIMIT = 16;

interface ReadFile {
  text: string;
  comments: IgnoreComment[];
}

async function filesWithComments(files: Iterable<string>): Promise<Map<string, ReadFile>> {
  const found = new Map<string, ReadFile>();
  await forEachLimited([...new Set(files)], READ_LIMIT, async (file) => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text === undefined) return;
    const comments = ignoreCommentsIn(file, text);
    if (comments.length > 0) found.set(file, { text, comments });
  });
  return found;
}

export async function applyIgnoreComments(issues: readonly InspectorIssue[], context: IgnoreContext): Promise<FindingsAfterIgnoring> {
  const lookedAt = filesFullyLookedAt(issues, context);
  const files = await filesWithComments([
    ...issues.filter(canBeIgnored).map((issue) => path.resolve(issue.file!)),
    ...lookedAt,
  ]);
  if (files.size === 0) return { issues: withoutCliError(issues), ignored: [] };

  const hides = (issue: InspectorIssue) =>
    canBeIgnored(issue) && files.get(path.resolve(issue.file!))?.comments.some((comment) => comment.covers === issue.line) === true;
  // A module that isn't uploaded is listed once, at its first import: ignored there, it doesn't
  // come back at the next one.
  const modules = new Set<string>();
  const seen = new Set<string>();
  for (const issue of issues) {
    const module = sameModuleKey(issue);
    if (module === undefined || seen.has(module)) continue;
    seen.add(module);
    if (hides(issue)) modules.add(module);
  }
  const kept: InspectorIssue[] = [];
  const ignored: InspectorIssue[] = [];
  for (const issue of issues) {
    const module = sameModuleKey(issue);
    (hides(issue) || (module !== undefined && modules.has(module)) ? ignored : kept).push(issue);
  }

  kept.push(...cliErrorsNoLongerSaid(kept, ignored));

  for (const file of [...lookedAt].sort()) {
    const read = files.get(file);
    if (read) kept.push(...unusedCommentIssues(file, read, issues));
  }
  return { issues: withoutCliError(kept), ignored: withoutCliError(ignored) };
}

/**
 * The files a comment can be called unused in: those whose every finding shows in this check.
 *
 * Only the structural preview, and only when no target brings its own resources or sync rules, which
 * often have the warning a comment is there for. A task's file counts when nothing
 * about the tasks that run it was left unchecked, and so does the YAML a job is written in. Never
 * a file outside the bundle, which another bundle may use.
 */
function filesFullyLookedAt(issues: readonly InspectorIssue[], { bundleRoot, graph, bundle, target }: IgnoreContext): Set<string> {
  const files = new Set<string>();
  if (target !== undefined) return files;
  const settings = Object.values(bundle.targets ?? {}) as Array<Record<string, unknown> | null>;
  if (settings.some((each) => ["resources", "sync", "artifacts"].some((field) => each?.[field] !== undefined))) return files;

  const inBundle = (file: string) => {
    const relative = path.relative(bundleRoot, file);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  };
  const add = (file: string) => {
    if (inBundle(file)) files.add(path.resolve(file));
  };
  const bundleFile = BUNDLE_FILE_NAMES.map((name) => path.join(bundleRoot, name)).find((file) => existsSync(file));
  if (bundleFile) add(bundleFile);
  for (const included of bundle.include ?? []) add(path.resolve(bundleRoot, included));

  const uncheckedOwners = new Set<string>();
  const uncheckedFiles = new Set<string>();
  for (const issue of issues) {
    // The code of a file that isn't a notebook may not have been read either.
    if (!isNotChecked(issue) && !NEVER_IGNORED.has(issue.kind) && issue.kind !== "not_a_notebook") continue;
    if (issue.taskId) uncheckedOwners.add(issue.taskId);
    if (issue.resourceId) uncheckedOwners.add(issue.resourceId);
    if (issue.file) uncheckedFiles.add(path.resolve(issue.file));
  }
  const jobOf = new Map(graph.nodes.map((node) => [node.id, node.parentId ?? node.taskData?.parentJobId]));
  // The YAML of such a job or resource too: a warning on one of its lines may depend on that code.
  for (const node of graph.nodes) {
    const job = jobOf.get(node.id);
    if (!uncheckedOwners.has(node.id) || job === undefined) continue;
    uncheckedOwners.add(job);
  }
  for (const node of graph.nodes) {
    if (node.sourceFile && uncheckedOwners.has(node.id)) files.delete(path.resolve(node.sourceFile));
  }
  const usedBy = new Map<string, string[]>();
  for (const edge of graph.edges) usedBy.set(edge.target, [...(usedBy.get(edge.target) ?? []), edge.source]);
  for (const node of graph.nodes) {
    if (node.nodeType !== "file" || node.location !== "local" || node.data.exists !== true) continue;
    const file = node.data.resolvedPath;
    if (typeof file !== "string" || node.scanFailures?.length || uncheckedFiles.has(path.resolve(file))) continue;
    if ((usedBy.get(node.id) ?? []).some((task) => uncheckedOwners.has(task))) continue;
    add(file);
  }
  return files;
}

/** The lines of a bundle file's `targets:` section, whose settings the preview doesn't apply. */
function targetsSection(text: string): { from: number; to: number } | undefined {
  const lines = new LineCounter();
  const root = parseDocument(text, { lineCounter: lines, uniqueKeys: false, logLevel: "silent" }).contents;
  if (!isMap(root)) return undefined;
  const index = root.items.findIndex((item) => isScalar(item.key) && item.key.value === "targets");
  const start = (item: (typeof root.items)[number] | undefined) =>
    isScalar(item?.key) && item.key.range ? lines.linePos(item.key.range[0]).line : undefined;
  const from = start(root.items[index]);
  return from === undefined ? undefined : { from, to: (start(root.items[index + 1]) ?? Infinity) - 1 };
}

/**
 * A note for each comment that hides nothing. Not on a line with a finding of any kind, even
 * one a comment can't hide, nor on one that uses a variable: its value may come from a target.
 *
 * Never a warning (#1445): a target can change what a line gets in more ways than can be listed,
 * such as development mode, a preset or a variable used elsewhere, so it may need the comment.
 */
function unusedCommentIssues(file: string, { text, comments }: ReadFile, issues: readonly InspectorIssue[]): InspectorIssue[] {
  const withFinding = new Set(issues.filter((issue) => issue.file && path.resolve(issue.file) === file).map((issue) => issue.line));
  const lines = text.split("\n");
  const yaml = /\.ya?ml$/i.test(file);
  const targets = yaml ? targetsSection(text) : undefined;
  return comments
    .filter(({ line, covers }) => {
      if (targets && line >= targets.from && line <= targets.to) return false;
      if (covers === undefined) return true;
      return !withFinding.has(covers) && !(yaml && lines[covers - 1]?.includes("${"));
    })
    .map(({ line, column, endColumn }) => ({
      id: `unused-ignore-comment:${file}:${line}`,
      severity: "info",
      kind: "unused_ignore_comment",
      title: "Nothing to ignore here. A target may still need this comment.",
      fixHint: "Pick each target and check again. If the line has no warning on any of them, remove the comment, or move it to the line with the warning or the line right above that one.",
      file,
      line,
      ...(column !== undefined ? { column } : {}),
      ...(endColumn !== undefined ? { endColumn } : {}),
    }));
}
