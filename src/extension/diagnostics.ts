import * as vscode from "vscode";
import { readFile } from "node:fs/promises";
import path from "path";
import { existsSync } from "node:fs";
import { BUNDLE_FILE_NAMES } from "../bundle/includeFiles.js";
import { validateBundle } from "../bundle/validateBundle.js";
import type { BundleDiagnostic } from "../bundle/validateBundle.js";
import { checkedGraphOf, cliDiagnosticsOf } from "../bundle/inspectBundle.js";
import { countNotChecked, isNotChecked, type NotCheckedCount } from "../bundle/notCheckedFindings.js";
import { applyIgnoreComments, canBeIgnored } from "../bundle/ignoredFindings.js";
import { buildInspectorIssues, issueHighlight, issueMessage, type InspectorIssue } from "../bundle/issues.js";
import { messageWithFix } from "../bundle/issueMessage.js";
import { getIncludedFiles, parseBundleIncludes } from "./bundleIncludes.js";
import type { BundleGraph } from "../bundle/graph/bundleGraph.js";
import { forgetBundleFixes, setBundleFixes, type IgnorableFinding, type StoredFix } from "./quickFixes.js";
import { issueDocsUrl } from "../bundle/issueDocs.js";
import type { InspectorIssueKind } from "../bundle/issues.js";
import { BundleRequestOwners, type RequestCheck } from "./requestOwnership.js";
import { isNote, normalizeSeverity } from "../bundle/issueSeverity.js";
import { oncePerNotebookLine } from "../bundle/repeatedFindings.js";

// The installed version, so a code links to the docs of the behaviour the user has.
let docsVersion: string | undefined;
export function setIssueDocsVersion(version: string | undefined): void {
  docsVersion = version;
}

/** A finding's code in the Problems panel: its name, linked to its section in the docs. */
function linkedCode(kind: InspectorIssueKind): { value: string; target: vscode.Uri } {
  return { value: kind, target: vscode.Uri.parse(issueDocsUrl(kind, docsVersion)) };
}

/**
 * The source the Problems panel prints after each finding. Kept short: the panel gives
 * the finding and its source one row, and a long source cuts the finding off (#954).
 */
export const INSPECTOR_SOURCE = "Bundle Inspector";
/** The source of the Databricks CLI's own messages, so they can be told from the inspector's. */
export const CLI_SOURCE = "Databricks CLI";

/**
 * A finding's source as shown. The bundle names are added only when the open folders
 * hold several bundles: with one, they say nothing the reader doesn't know.
 */
export function shownSource(source: string, bundleNames: readonly string[], severalBundles: boolean): string {
  return severalBundles ? `${source} (${bundleNames.join(", ")})` : source;
}

/**
 * A finding's level as VS Code's. A note here is a note in the graph: both read {@link normalizeSeverity},
 * so an unknown level is a warning in both places, never a note in one and an issue in the other (#1025).
 */
function diagnosticSeverity(severity: string | undefined): vscode.DiagnosticSeverity {
  const level = normalizeSeverity(severity);
  return level === "error" ? vscode.DiagnosticSeverity.Error
    : level === "warning" ? vscode.DiagnosticSeverity.Warning
    : vscode.DiagnosticSeverity.Information;
}

function toVsCodeDiagnostics(
  bundleDiagnostics: BundleDiagnostic[],
  bundleDir: string,
): Map<string, vscode.Diagnostic[]> {
  const map = new Map<string, vscode.Diagnostic[]>();
  for (const d of bundleDiagnostics) {
    if (!d.path) continue;
    const absPath = path.resolve(bundleDir, d.path);
    const line = Math.max(0, (d.line ?? 1) - 1);
    const col = Math.max(0, (d.column ?? 1) - 1);
    const range = new vscode.Range(line, col, line, Number.MAX_SAFE_INTEGER);
    const diagnostic = new vscode.Diagnostic(range, d.message, diagnosticSeverity(d.severity));
    diagnostic.source = CLI_SOURCE;
    diagnostic.code = linkedCode("cli_diagnostic");
    const existing = map.get(absPath) ?? [];
    existing.push(diagnostic);
    map.set(absPath, existing);
  }
  return map;
}

/** What a diagnostic says apart from its text in the editor, which can end with how to fix it. */
interface AboutDiagnostic {
  /** The finding alone, without its "Fix:" line: what tells two findings apart, and what a one-line list shows. */
  finding: string;
  /** The task or resource it is about, when the finding names one. */
  owner: string | undefined;
}

/** What a finding is about, for the sidebar's list of problems: its task, else its resource's key. */
function findingOwner(issue: InspectorIssue): string | undefined {
  return issue.taskName ?? issue.resourceId?.split(".").at(-1);
}

function inspectorIssuesToVsCodeDiagnostics(
  issues: InspectorIssue[],
  bundleDir: string,
  fixes: Map<string, StoredFix[]>,
  about: Map<vscode.Diagnostic, AboutDiagnostic>,
  ignorable: Map<string, IgnorableFinding[]>,
): Map<string, vscode.Diagnostic[]> {
  const map = new Map<string, vscode.Diagnostic[]>();
  for (const issue of issues) {
    if (!issue.file) continue;
    const line = Math.max(0, (issue.line ?? 1) - 1);
    const { start: column, end } = issueHighlight(issue);
    const range = new vscode.Range(line, column, line, end);
    const diagnostic = new vscode.Diagnostic(
      range,
      messageWithFix(issue),
      diagnosticSeverity(issue.severity),
    );
    diagnostic.source = INSPECTOR_SOURCE;
    diagnostic.code = linkedCode(issue.kind);
    about.set(diagnostic, { finding: issueMessage(issue), owner: findingOwner(issue) });
    const key = vscode.Uri.file(issue.file).toString();
    if (canBeIgnored(issue)) ignorable.set(key, [...(ignorable.get(key) ?? []), { kind: issue.kind, line, message: diagnostic.message }]);
    if (issue.fix) {
      const fileFixes = fixes.get(key) ?? [];
      fileFixes.push({ ...issue.fix, kind: issue.kind, line, column: issue.column, message: diagnostic.message });
      fixes.set(key, fileFixes);
    }
    const existing = map.get(issue.file) ?? [];
    existing.push(diagnostic);
    map.set(issue.file, existing);
  }
  return map;
}

export type BundleValidationResult = Awaited<ReturnType<typeof validateBundle>>;

/** A problem one bundle's last check found in a file, and what it is about. */
interface StoredDiagnostic extends AboutDiagnostic {
  diagnostic: vscode.Diagnostic;
}

// What each bundle's last check found, by file. Issues found in code land on notebooks
// and files, not only bundle YAML. A file several bundles load (a shared include) shows
// what all of them found, so removing or fixing one bundle leaves the others' findings
// (see publishFiles). Each bundle's counts come from its own findings here.
const diagnosticsByBundle = new Map<string, Map<string, StoredDiagnostic[]>>();
/** Whether the findings in the Problems panel currently name their bundles (see {@link shownSource}). */
let sourcesNameBundles = false;

export type BundleDiagnosticCheck = RequestCheck;
const diagnosticRequests = new BundleRequestOwners();
/** Call before validation starts, so CLI completion order cannot decide which result wins. */
export function beginBundleDiagnosticCheck(bundleRoot: string): BundleDiagnosticCheck {
  return diagnosticRequests.begin(bundleRoot);
}

function codeValue(code: vscode.Diagnostic["code"]): string {
  return typeof code === "object" ? String(code.value) : String(code ?? "");
}

/**
 * Puts in the Problems panel what every bundle found in each of these files. A finding
 * that several bundles report is listed once; one bundle's repeated findings (tasks
 * sharing an anchor) all stay. With several bundles checked, each source names its bundles.
 * The fix is left out of the comparison: it can name what only one bundle has, such as its
 * parameters, and the finding is still the same one.
 */
function publishFiles(files: Iterable<string>, collection: vscode.DiagnosticCollection): void {
  const several = diagnosticsByBundle.size > 1;
  // Going from one bundle to several, or back, changes every finding's source: show them all again.
  const republish = several !== sourcesNameBundles;
  sourcesNameBundles = several;
  const all = republish ? [...files, ...[...diagnosticsByBundle.values()].flatMap((byFile) => [...byFile.keys()])] : files;
  for (const file of new Set(all)) {
    const shown = new Map<string, { diagnostic: vscode.Diagnostic; labels: string[] }>();
    for (const [root, byFile] of diagnosticsByBundle) {
      const seen = new Map<string, number>();
      for (const { diagnostic, finding } of byFile.get(file) ?? []) {
        const { start } = diagnostic.range;
        const same = [start.line, start.character, diagnostic.severity, finding, codeValue(diagnostic.code)].join("\n");
        const nth = seen.get(same) ?? 0;
        seen.set(same, nth + 1);
        const key = `${same}\n${nth}`;
        const label = path.basename(root);
        const existing = shown.get(key);
        if (!existing) shown.set(key, { diagnostic, labels: [label] });
        else if (!existing.labels.includes(label)) existing.labels.push(label);
      }
    }
    const uri = vscode.Uri.file(file);
    if (shown.size === 0) {
      collection.delete(uri);
      continue;
    }
    collection.set(
      uri,
      [...shown.values()].map(({ diagnostic, labels }) => {
        if (!several || !diagnostic.source) return diagnostic;
        const named = new vscode.Diagnostic(diagnostic.range, diagnostic.message, diagnostic.severity);
        if (diagnostic.code !== undefined) named.code = diagnostic.code;
        named.source = shownSource(diagnostic.source, labels, several);
        if (diagnostic.tags) named.tags = diagnostic.tags;
        if (diagnostic.relatedInformation) named.relatedInformation = diagnostic.relatedInformation;
        return named;
      }),
    );
  }
}

function isProblem(severity: vscode.DiagnosticSeverity): boolean {
  return severity === vscode.DiagnosticSeverity.Error || severity === vscode.DiagnosticSeverity.Warning;
}

// The files each bundle's last successful check loaded, from the CLI's own list: the
// bundle file and every file `include` selected. Not VS Code's file search, which follows
// other glob rules and files.exclude.
const loadedFilesByBundle = new Map<string, Set<string>>();

/** What {@link loadedFilesByBundle} holds, for finding the bundle of an open file. */
export function bundleLoadedFiles(): ReadonlyMap<string, ReadonlySet<string>> {
  return loadedFilesByBundle;
}

// Issues with no file to point at (an unresolved variable, a CLI error about the bundle
// as a whole). They cannot go in the Problems panel and show only in the graph.
const graphOnlyByBundle = new Map<string, { problems: number; errors: number; notes: number }>();

// Every finding of each bundle's last check, only when the check was complete: the CLI
// ran and the inspector read all of its findings. A check that failed part way has none,
// so it is never taken for a bundle with no problems.
const completeFindingsByBundle = new Map<string, InspectorIssue[]>();

// What each bundle's last check couldn't look at (#979). Not problems, so they are in no
// count above and not in the Problems panel; the sidebar, the status bar and the graph say them.
const notCheckedByBundle = new Map<string, NotCheckedCount>();

// How many findings a `# dabi-ignore` comment hides in each bundle (#760): in no count and not in
// the Problems panel, so the sidebar and the graph say how many there are.
const ignoredByBundle = new Map<string, number>();

/** What a bundle's last check couldn't look at, or `undefined` when it checked everything. */
export function bundleNotChecked(bundleRoot: string): NotCheckedCount | undefined {
  const count = notCheckedByBundle.get(bundleRoot);
  return count && count.pickTarget + count.other > 0 ? count : undefined;
}

/** The findings of a bundle's last check, or undefined when that check was not complete. */
export function completeCheckFindings(bundleRoot: string): readonly InspectorIssue[] | undefined {
  return completeFindingsByBundle.get(bundleRoot);
}

/**
 * What the last check of one bundle found: errors and warnings (`problems`), and
 * information-level entries (`notes`). `graphOnly` says how many of them have no file
 * to point at, so they are in the graph but not in the Problems panel.
 */
export function bundleProblemCount(
  bundleRoot: string,
): { problems: number; errors: number; notes: number; graphOnly: number; notChecked: NotCheckedCount | undefined; ignored: number } {
  const graphOnly = graphOnlyByBundle.get(bundleRoot) ?? { problems: 0, errors: 0, notes: 0 };
  const count = {
    problems: graphOnly.problems,
    errors: graphOnly.errors,
    notes: graphOnly.notes,
    graphOnly: graphOnly.problems + graphOnly.notes,
    notChecked: bundleNotChecked(bundleRoot),
    ignored: ignoredByBundle.get(bundleRoot) ?? 0,
  };
  for (const stored of diagnosticsByBundle.get(bundleRoot)?.values() ?? []) {
    for (const { diagnostic } of stored) {
      if (diagnostic.severity === vscode.DiagnosticSeverity.Error) count.errors++;
      if (isProblem(diagnostic.severity)) count.problems++;
      else count.notes++;
    }
  }
  return count;
}

/** One problem of a bundle, where it is. */
export interface BundleProblem {
  uri: vscode.Uri;
  range: vscode.Range;
  severity: vscode.DiagnosticSeverity;
  /** The finding on one line, without how to fix it. */
  message: string;
  /** The task or resource it is about, when the finding names one. */
  owner: string | undefined;
}

/**
 * The errors and warnings of a bundle's last check, by file then line, as the Problems
 * panel lists them, and how many more have no file to point at (the graph shows those).
 * Together they make up the count the sidebar and the status bar show.
 *
 * @param level `"notes"` lists the information-level entries instead, for a bundle that has nothing worse.
 */
export function bundleProblems(
  bundleRoot: string,
  level: "problems" | "notes" = "problems",
): { inFiles: BundleProblem[]; graphOnly: number } {
  const inFiles: BundleProblem[] = [];
  const byFile = diagnosticsByBundle.get(bundleRoot) ?? new Map<string, StoredDiagnostic[]>();
  for (const file of [...byFile.keys()].sort()) {
    const uri = vscode.Uri.file(file);
    const problems = (byFile.get(file) ?? [])
      .filter(({ diagnostic }) => isProblem(diagnostic.severity) === (level === "problems"))
      .map(({ diagnostic: { range, severity }, finding, owner }) => ({ uri, range, severity, message: finding, owner }))
      .sort((a, b) => a.range.start.compareTo(b.range.start));
    inFiles.push(...problems);
  }
  return { inFiles, graphOnly: graphOnlyByBundle.get(bundleRoot)?.[level] ?? 0 };
}

/** Clears what a bundle put in the Problems panel, for a bundle that is gone. */
export function forgetBundleDiagnostics(
  bundleRoot: string,
  collection: vscode.DiagnosticCollection,
): void {
  const files = [...(diagnosticsByBundle.get(bundleRoot)?.keys() ?? [])];
  diagnosticsByBundle.delete(bundleRoot);
  diagnosticRequests.forget(bundleRoot);
  publishFiles(files, collection);
  graphOnlyByBundle.delete(bundleRoot);
  loadedFilesByBundle.delete(bundleRoot);
  completeFindingsByBundle.delete(bundleRoot);
  notCheckedByBundle.delete(bundleRoot);
  ignoredByBundle.delete(bundleRoot);
  forgetBundleFixes(bundleRoot);
}

/**
 * What the last checks of several bundles found together, as the Problems panel shows
 * it: a file two bundles report on (nested bundles) counts once, with the diagnostics it
 * holds now. Issues with no file are added per bundle.
 */
export function folderProblemCount(
  bundleRoots: Iterable<string>,
  collection: vscode.DiagnosticCollection,
): { problems: number; errors: number; notes: number; graphOnly: number; notChecked: NotCheckedCount | undefined } {
  const count: ReturnType<typeof folderProblemCount> = { problems: 0, errors: 0, notes: 0, graphOnly: 0, notChecked: undefined };
  const files = new Set<string>();
  for (const root of bundleRoots) {
    const notChecked = bundleNotChecked(root);
    if (notChecked) {
      count.notChecked = {
        pickTarget: (count.notChecked?.pickTarget ?? 0) + notChecked.pickTarget,
        other: (count.notChecked?.other ?? 0) + notChecked.other,
      };
    }
    const graphOnly = graphOnlyByBundle.get(root) ?? { problems: 0, errors: 0, notes: 0 };
    count.problems += graphOnly.problems;
    count.errors += graphOnly.errors;
    count.notes += graphOnly.notes;
    count.graphOnly += graphOnly.problems + graphOnly.notes;
    for (const file of diagnosticsByBundle.get(root)?.keys() ?? []) files.add(file);
  }
  for (const file of files) {
    for (const diagnostic of collection.get(vscode.Uri.file(file)) ?? []) {
      if (diagnostic.severity === vscode.DiagnosticSeverity.Error) count.errors++;
      if (
        diagnostic.severity === vscode.DiagnosticSeverity.Error ||
        diagnostic.severity === vscode.DiagnosticSeverity.Warning
      ) {
        count.problems++;
      } else {
        count.notes++;
      }
    }
  }
  return count;
}

/**
 * Updates diagnostics for one bundle root from an existing validation result.
 *
 * Diagnostics are updated per-file so existing entries for files not in the new
 * result are cleared and stale errors do not linger after a fix.
 *
 * @returns The bundle graph read for the issues, or `undefined` when validation failed.
 */
export async function updateBundleDiagnostics(
  result: BundleValidationResult,
  bundleRoot: string,
  collection: vscode.DiagnosticCollection,
  fileToBundleRoot: Map<string, string>,
  check: BundleDiagnosticCheck = beginBundleDiagnosticCheck(bundleRoot),
): Promise<BundleGraph | undefined> {
  if (!check.isCurrent()) return undefined;
  // Collect files previously tracked for this bundle so we can clear stale ones
  const prevFiles = new Set([
    ...[...fileToBundleRoot.entries()]
      .filter(([, root]) => root === bundleRoot)
      .map(([f]) => f),
    ...(diagnosticsByBundle.get(bundleRoot)?.keys() ?? []),
  ]);

  const fresh = toVsCodeDiagnostics(cliDiagnosticsOf(result), bundleRoot);
  let graph: BundleGraph | undefined;
  let inspectorIssues: InspectorIssue[] | undefined;
  let notChecked: NotCheckedCount | undefined;
  let checkFailed = false;
  const fixes = new Map<string, StoredFix[]>();
  const ignorable = new Map<string, IgnorableFinding[]>();
  let ignoredFindings: InspectorIssue[] = [];
  // When validation failed, what the CLI reported without a file is all there is.
  const cliGraphOnly = result.ok ? [] : cliDiagnosticsOf(result).filter((d) => !d.path);
  // A CLI recommendation with no file is a note, as the graph counts it (#1025).
  const graphOnly = {
    problems: cliGraphOnly.filter((d) => !isNote(d.severity)).length,
    errors: cliGraphOnly.filter((d) => d.severity === "error").length,
    notes: cliGraphOnly.filter((d) => isNote(d.severity)).length,
  };
  const about = new Map<vscode.Diagnostic, AboutDiagnostic>();
  const findingOf = (diagnostic: vscode.Diagnostic) => about.get(diagnostic)?.finding ?? diagnostic.message;
  if (result.ok) {
    try {
      // Read file contents as the inspector panel does, so issues found in code
      // (e.g. a secret scope named by its resource key) also reach the Problems panel.
      graph = await checkedGraphOf(result, bundleRoot);
      const found = buildInspectorIssues(
        graph,
        result.data,
        result.issues ?? [],
        bundleRoot,
      );
      ({ issues: inspectorIssues, ignored: ignoredFindings } = await applyIgnoreComments(found, { bundleRoot, graph, bundle: result.data }));
      // What wasn't checked is not a problem in the bundle: no row in the Problems panel (#979).
      const problems = oncePerNotebookLine(inspectorIssues.filter((issue) => !isNotChecked(issue)));
      // The structural preview: a job only a target writes is in no finding, as in the graph.
      const targetOnly = (graph.targetOnlyJobs ?? []).map(() => ({ kind: "job_only_in_target" }));
      notChecked = countNotChecked([...inspectorIssues, ...targetOnly], false);
      const inspectorDiagnostics = inspectorIssuesToVsCodeDiagnostics(
        problems,
        bundleRoot,
        fixes,
        about,
        ignorable,
      );
      // The inspector's issues already hold every CLI diagnostic, with its code, so
      // the CLI's own copies would show each message twice.
      fresh.clear();
      for (const [absPath, diagnostics] of inspectorDiagnostics) {
        fresh.set(absPath, diagnostics);
      }
      for (const issue of problems) {
        if (issue.file) continue;
        if (issue.severity === "error") graphOnly.errors++;
        if (isNote(issue.severity)) graphOnly.notes++;
        else graphOnly.problems++;
      }
    } catch (err) {
      checkFailed = true;
      graph = undefined;
      // Error text can hold source contents or variable values; do not persist it in logs.
      console.warn(`[BundleInspector] issue diagnostics failed for ${bundleRoot}`, { name: err instanceof Error ? err.name : "Error" });
    }
  }

  if (!check.isCurrent()) return undefined;
  completeFindingsByBundle.delete(bundleRoot);
  // A check that stopped part way keeps the last complete answer, as the counts do.
  if (notChecked) notCheckedByBundle.set(bundleRoot, notChecked);
  else if (!checkFailed) notCheckedByBundle.delete(bundleRoot);
  if (!checkFailed) ignoredByBundle.set(bundleRoot, oncePerNotebookLine(ignoredFindings).length);
  // Update the include map with CLI-resolved paths
  if (result.ok) {
    const loaded = new Set<string>();
    for (const included of result.data.include ?? []) {
      fileToBundleRoot.set(path.resolve(bundleRoot, included), bundleRoot);
      loaded.add(path.resolve(bundleRoot, included));
    }
    const bundleFile = BUNDLE_FILE_NAMES.map((name) => path.join(bundleRoot, name)).find((file) => existsSync(file));
    if (bundleFile) loaded.add(bundleFile);
    loadedFilesByBundle.set(bundleRoot, loaded);
  }

  if (checkFailed) {
    for (const [file, stored] of diagnosticsByBundle.get(bundleRoot) ?? []) {
      const current = fresh.get(file) ?? [];
      const keyOf = (diagnostic: vscode.Diagnostic, finding: string) => {
        const code = codeValue(diagnostic.code);
        const message = finding.replace(/^Out of date: /, "");
        // Complete findings label CLI fields; an incomplete check still has the raw
        // CLI wording. Both describe the same current warning at the same location.
        const field = code === "cli_diagnostic" || code === "unknown_or_deprecated_field"
          ? /^(?:unknown or deprecated field|unknown field|deprecated field):\s*(.+)$/i.exec(message)?.[1] : undefined;
        return JSON.stringify([
          diagnostic.range.start.line, diagnostic.range.start.character, diagnostic.severity,
          field ? "unknown_or_deprecated_field" : code, field ?? message,
        ]);
      };
      const currentCounts = new Map<string, number>();
      for (const diagnostic of current) {
        const key = keyOf(diagnostic, findingOf(diagnostic));
        currentCounts.set(key, (currentCounts.get(key) ?? 0) + 1);
      }
      const stale = stored.filter(({ diagnostic, finding }) => {
        if (codeValue(diagnostic.code) === "inspector_check_failed") return false;
        const key = keyOf(diagnostic, finding);
        const replacements = currentCounts.get(key) ?? 0;
        if (replacements > 0) {
          currentCounts.set(key, replacements - 1);
          return false;
        }
        return true;
      }).map(({ diagnostic, finding, owner }) => {
        const outOfDate = (text: string) => (text.startsWith("Out of date: ") ? text : `Out of date: ${text}`);
        const old = new vscode.Diagnostic(diagnostic.range, outOfDate(diagnostic.message), diagnostic.severity);
        if (diagnostic.source !== undefined) old.source = diagnostic.source;
        if (diagnostic.code !== undefined) old.code = diagnostic.code;
        about.set(old, { finding: outOfDate(finding), owner });
        return old;
      });
      fresh.set(file, [...stale, ...current]);
    }
    // Old quick fixes are unsafe once their source may have changed.
    fixes.clear();
    ignorable.clear();
    const file = BUNDLE_FILE_NAMES.map((name) => path.join(bundleRoot, name)).find(existsSync) ?? path.join(bundleRoot, "databricks.yml");
    const diagnostic = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), "The inspector could not finish checking this bundle. Earlier findings are out of date. Check the bundle again.", vscode.DiagnosticSeverity.Error);
    diagnostic.source = INSPECTOR_SOURCE;
    diagnostic.code = linkedCode("inspector_check_failed");
    fresh.set(file, [...(fresh.get(file) ?? []), diagnostic]);
    const previous = graphOnlyByBundle.get(bundleRoot);
    if (previous) Object.assign(graphOnly, previous);
  } else if (inspectorIssues) {
    // Ignored is not fixed: what these are compared with must not take it for that.
    completeFindingsByBundle.set(bundleRoot, [...inspectorIssues, ...ignoredFindings]);
  }
  // A Databricks CLI that can't be found or run is not a fault in the bundle's files: the
  // status bar and the sidebar say it, so `databricks.yml` gets no error for it (#987).
  const cliUnusable = !result.ok &&
    (result.error.errorCode === "CLI_NOT_FOUND" || result.error.errorCode === "CLI_NOT_EXECUTABLE");
  if (!result.ok && !cliUnusable && graphOnly.errors === 0 && ![...fresh.values()].some((diagnostics) =>
    diagnostics.some((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error))) {
    const file = BUNDLE_FILE_NAMES.map((name) => path.join(bundleRoot, name)).find(existsSync) ?? path.join(bundleRoot, "databricks.yml");
    const diagnostic = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), result.error.error, vscode.DiagnosticSeverity.Error);
    diagnostic.source = INSPECTOR_SOURCE;
    diagnostic.code = linkedCode("cli_diagnostic");
    fresh.set(file, [...(fresh.get(file) ?? []), diagnostic]);
  }

  // Files that are clean now lose this bundle's old findings; other bundles' stay.
  diagnosticsByBundle.set(
    bundleRoot,
    new Map(
      [...fresh].map(([file, diagnostics]) => [
        file,
        diagnostics.map((diagnostic) => ({ diagnostic, finding: findingOf(diagnostic), owner: about.get(diagnostic)?.owner })),
      ]),
    ),
  );
  publishFiles([...prevFiles, ...fresh.keys()], collection);
  graphOnlyByBundle.set(bundleRoot, graphOnly);
  setBundleFixes(bundleRoot, fixes, ignorable);
  return graph;
}

/**
 * Runs bundle validate for a single bundle root and updates diagnostics for
 * files that belong to that bundle.
 */
export async function runBundleDiagnostics(
  bundleRoot: string,
  configuredCliPath: string | undefined,
  collection: vscode.DiagnosticCollection,
  fileToBundleRoot: Map<string, string>,
): Promise<{ result: BundleValidationResult; graph: BundleGraph | undefined; current: boolean }> {
  const check = beginBundleDiagnosticCheck(bundleRoot);
  const result = await validateBundle(bundleRoot, undefined, configuredCliPath);
  const graph = await updateBundleDiagnostics(
    result,
    bundleRoot,
    collection,
    fileToBundleRoot,
    check,
  );
  return { result, graph, current: check.isCurrent() };
}

/** The raw `include` patterns of a bundle, read from its `databricks.yml`. */
export async function readIncludePatterns(bundleRoot: string): Promise<string[]> {
  for (const fileName of ["databricks.yml", "databricks.yaml"]) {
    try {
      return parseBundleIncludes(
        await readFile(path.join(bundleRoot, fileName), "utf-8"),
      );
    } catch {
      // Try the alternate bundle filename.
    }
  }
  return [];
}

/**
 * Tracks the inspected bundle file and its declared includes so saves can refresh
 * diagnostics without scanning unrelated bundle YAML files in the workspace.
 */
export async function trackBundleFiles(
  bundleRoot: string,
  fileToBundleRoot: Map<string, string>,
): Promise<void> {
  for (const fileName of ["databricks.yml", "databricks.yaml"]) {
    const bundlePath = path.join(bundleRoot, fileName);
    try {
      await readFile(bundlePath, "utf-8");
      fileToBundleRoot.set(bundlePath, bundleRoot);
      const included = await getIncludedFiles(bundlePath);
      for (const f of included) {
        fileToBundleRoot.set(f, bundleRoot);
      }
    } catch {
      // Ignore the alternate bundle filename when it is not present.
    }
  }
}
