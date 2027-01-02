import { missingUploadWords } from "./workspacePaths.js";
import { rootIncludedFiles } from "./includeFiles.js";
import { GENERIC_FIX_HINT, issueMessage } from "./issueMessage.js";
import type { CodeLanguage } from "./code/notebookViews.js";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { withVisibleDirectionControls } from "./visibleText.js";
import path from "node:path";
import type { BundleDiagnostic } from "./parseBundleDiagnostics.js";
import { isAuthDiagnostic } from "./authDiagnostics.js";
import type { ParsedBundleConfig, TargetConfig } from "./graph/bundleGraph.js";
import type { BundleGraph, BundleGraphNode } from "./graph/bundleGraph.js";
import { bundleSecretScopes } from "./graph/bundleGraph.js";
import { taskRuntimeSecrets } from "./runtimeSecrets.js";
import type { ValidationIssue } from "./validateBundle.js";
import type { FileReference, TaskNodeData } from "./resources/task.js";
import { FILE_EXTENSIONS, type RunTarget, type TaskValueUsage } from "./taskFileDetections.js";
import { splitVariableReference, unresolvedVariableForTarget } from "./targetResolution.js";
import { rejectedVariable, suggestReference, type UnresolvedSettingVariable } from "./settingVariables.js";
import { notebookHeaderFor, NOTEBOOK_MARKER_RULE_CLI_VERSION, type NotebookHeaderRule, type NotebookPathProblem } from "./notebookFiles.js";
import { createSyncExclusion, ignoreFileLabel, syncListOf, syncsFromBundleRoot, type SyncExclusion, type UploadSyncLimitation } from "./syncRules.js";
import { globSync, hasGlobCharacters } from "./goGlob.js";
import { importUploadIssues } from "./importUploadChecks.js";
import { mayBeBuilt, requirementsFile, wheelBuildHint } from "./localLibraries.js";
import { findUnloadedResourceFiles, readIncludeEntries } from "./includeFiles.js";
import { writtenValueAt } from "./quickFix.js";
import { filesUnder, movedFileSuggestion, type ExpectedFile, type FileList } from "./pathSuggestions.js";
import { isRemotePath } from "./resources/task.js";
import { closestName } from "./closestName.js";
import { suggestName } from "./nameSuggestion.js";
import { queryOutputColumns } from "./sqlColumns.js";
import { splitName } from "./pipelineDataFlow.js";
import { pipelineParameterIssues } from "./pipelineParameters.js";
import { pipelineSettingIssues } from "./pipelineSettings.js";
import { rejectedSettingIssues } from "./rejectedSettings.js";
import { UNREADABLE_READ_ID } from "./notCheckedFindings.js";
import { withPreinitFiles } from "./preinitFiles.js";
import { checkRunTarget, unquote } from "./runTargets.js";
import { findVariableLoops } from "./variableLoops.js";
import { findWorkspacePathClashes } from "./workspacePathClashes.js";
import type { VariableSources } from "./variableSources.js";
import { own } from "./ownKeys.js";
import { issueLocation, replacementFix, sourceFileForTask } from "./issueParts.js";
import { type SqlTaskAnalysis } from "./analysis/sqlParameters.js";
import { prepareAnalysis } from "./analysis/prepare.js";
import type { PreparedAnalysis } from "./analysis/snapshot.js";
import { analysisFactsFromGraph } from "./graph/analysisSnapshot.js";
import { pipelineGlobIssue, pipelineUploadCheck, syncExclusionIssue, taskUploadIssue } from "./uploadChecks.js";
import { taskValueIssues } from "./taskValueChecks.js";
import { alertColumnIssues, continuousPipelineTaskIssues, pipelineSelectionIssues } from "./pipelineAndAlertChecks.js";
import { passedParameterIssues } from "./passedParameterChecks.js";
import { alertEmptyResultIssues } from "./alertEmptyResultChecks.js";
import { alertFileNote } from "./alertFileNote.js";
import { resourcePath, resourcePathIssues } from "./resourcePathChecks.js";
import { rejectedResourceKey } from "./resourceKeys.js";
import { lakebaseEndpointIssues } from "./lakebaseEndpointChecks.js";
import { appResourceNameIssues } from "./appResourceNames.js";
import { resourceNameIssues } from "./namesInResource.js";
import { schemaRenameIssues, schemasRenamedBySomeTarget, schemasRenamedByTarget } from "./schemaRenameChecks.js";

import { type InspectorIssue } from "./analysis/findings.js";
export { INSPECTOR_ISSUE_KINDS } from "./analysis/findings.js";
export type { InspectorIssue, InspectorIssueKind, InspectorIssueSeverity, IssueFix } from "./analysis/findings.js";

/**
 * A local path the structural preview leaves unresolved because it uses a variable, so
 * none of the checks that read the file ran. Remote paths are not local files.
 */
function usesVariable(rawPath: string): boolean {
  return /(?:^|[^$])\$\{/.test(rawPath) && !isRemotePath(rawPath);
}

/**
 * Says a file was not checked, so that "not checked" never looks like "no problems".
 * With no target picked, the variables that the files give a value are filled in first (perTarget.ts),
 * so this is one they don't, or one that is set outside them.
 */
/**
 * How the Problems panel and graph say to check a path that uses a variable. The command-line
 * tool shows {@link CHECK_WITH_TARGET_CLI} in its place.
 */
export const PICK_TARGET_IN_GRAPH = "Pick a target in the graph to check it.";
export const CHECK_WITH_TARGET_CLI = "Use --target to check it.";

/** Deploy passes, as the CLI checks only relative paths, and the run then finds no file there (#1465). */
function missingUploadIssue(graph: BundleGraph, value: string): Pick<InspectorIssue, "severity" | "title" | "fixHint"> | undefined {
  const missing = graph.missingUploads?.[value];
  return missing && { severity: "warning", ...missingUploadWords(missing) };
}

function pathNotCheckedIssue(
  rawPath: string,
  targetName: string | null | undefined,
): Pick<InspectorIssue, "severity" | "kind" | "title" | "fixHint"> {
  return {
    severity: "info",
    kind: "path_not_checked",
    title: targetName
      ? `Not checked: "${rawPath}" still uses a variable for target "${targetName}", so the file isn't known.`
      : `Not checked: "${rawPath}" uses a variable, so the file isn't known yet. ${PICK_TARGET_IN_GRAPH}`,
    fixHint:
      "The bundle's files don't give the variable a value, so the missing file, notebook and code checks don't run on this file.",
  };
}

/**
 * The fix for an include entry, at the column its value starts after `- `, so the
 * Quick Fix menu checks the exact place and never edits part of a longer value.
 * Nothing when the entry isn't written there as one value (a flow list, an escape).
 */
function includeEntryFix(
  bundleText: string | undefined,
  line: number,
  entry: string,
  suggestion: string,
): Pick<InspectorIssue, "column" | "fix"> {
  const lineText = bundleText?.split(/\r?\n/)[line - 1] ?? "";
  const marker = /^\s*-\s+/.exec(lineText);
  if (!marker) return {};
  const column = marker[0].length + 1;
  if (writtenValueAt(lineText, column) !== entry) return {};
  return { column, fix: replacementFix(entry, suggestion) };
}

/**
 * The fix for a notebook path without its extension: the path as written in the file
 * gets the extension. The CLI reports paths from the bundle root, while a resource file
 * holds them from its own folder, so the fix is built from the file. Nothing is offered
 * when the written value leads somewhere else, as a variable or target override does.
 */
function missingExtensionFix(
  rawPath: string,
  problem: NotebookPathProblem,
  resolvedPath: string | undefined,
  file: string | undefined,
  line: number | undefined,
  column: number | undefined,
): Pick<InspectorIssue, "fix"> {
  if (problem.kind !== "missing_extension") return {};
  const written = writtenPathAt(resolvedPath, file, line, column);
  if (!written) return {};
  // Only the extension added, as written; or, when the suggestion also fixes letter case
  // (#477), the whole suggested path.
  const replacement = problem.suggestedPath.startsWith(rawPath)
    ? written + problem.suggestedPath.slice(rawPath.length)
    : problem.suggestedPath;
  return { fix: replacementFix(written, replacement) };
}

/**
 * The path as written at the issue's place, when it is the one that leads to
 * `resolvedPath` from the file's folder. Undefined when the value came from somewhere
 * else (a variable, a target override), so a fix never edits the wrong text.
 */
function writtenPathAt(
  resolvedPath: string | undefined,
  file: string | undefined,
  line: number | undefined,
  column: number | undefined,
): string | undefined {
  if (!resolvedPath || !file || !line || !column) return undefined;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const written = writtenValueAt(text.split(/\r?\n/)[line - 1] ?? "", column);
  return written && path.resolve(path.dirname(file), written) === resolvedPath ? written : undefined;
}

/**
 * The title, detail and fix for a local path that doesn't exist, with "Did you mean"
 * when one file in the bundle fits (see pathSuggestions.ts). Without one, as before.
 */
function missingPathSuggestion(
  rawPath: string,
  resolvedPath: string | undefined,
  file: string | undefined,
  line: number | undefined,
  column: number | undefined,
  expects: ExpectedFile | undefined,
  bundleFiles: () => FileList,
  excluded: (file: string) => boolean,
  notebookRule: NotebookHeaderRule | undefined,
): Pick<InspectorIssue, "detail" | "fix"> {
  // A path from `/` is a workspace path to the CLI, which never looks for it locally
  // (checked on CLI 0.299.0 and 1.21.0): a local file is no answer to it.
  if (!expects || !resolvedPath || !file || rawPath.startsWith("/") || path.isAbsolute(rawPath)) return { detail: rawPath };
  const suggestion = movedFileSuggestion({ rawPath, resolvedPath, sourceFile: file, expects, files: bundleFiles, excluded, ...(notebookRule ? { notebookRule } : {}) });
  if (!suggestion) return { detail: rawPath };
  const written = writtenPathAt(resolvedPath, file, line, column);
  return {
    detail: `${rawPath}. Did you mean "${suggestion}"?`,
    ...(written
      ? { fix: { ...replacementFix(written, suggestion), opens: path.resolve(path.dirname(file), suggestion) } }
      : {}),
  };
}

/**
 * What a task's path field takes, for a suggestion. None for folders, dbt projects and
 * paths in a Git source, which aren't files in this bundle.
 */
function expectedFileFor(ref: Pick<FileReference, "referenceType" | "source">): ExpectedFile | undefined {
  if (ref.source === "GIT") return undefined;
  if (ref.referenceType === "notebook") return "notebook";
  if (ref.referenceType === "python_script" || ref.referenceType === "sql") return "file";
  if (ref.referenceType === "python_wheel" || ref.referenceType === "jar") return "any";
  return undefined;
}

function isMissingLocalPath(ref: {
  resolvedPath: string | undefined;
  exists: boolean | undefined;
}): boolean {
  return ref.resolvedPath !== undefined && ref.exists === false;
}

function parentJobHasGitSource(
  graph: BundleGraph,
  task: BundleGraphNode,
): boolean {
  const parentJobId = task.parentId ?? task.taskData?.parentJobId;
  if (!parentJobId) return false;
  const parentJob = nodeWithId(graph, parentJobId);
  const gitSource = parentJob?.data?.git_source;
  return Boolean(gitSource && typeof gitSource === "object");
}

function validationFile(
  bundleRoot: string,
  diagnostic: BundleDiagnostic,
): string | undefined {
  return diagnostic.path
    ? path.resolve(bundleRoot, diagnostic.path)
    : undefined;
}

/** `resources.<group>.<key>` for a config path inside a resource, e.g. `resources.jobs.ingest.tasks[0]`. */
function resourceIdFromYamlPath(yamlPath: string | undefined): string | undefined {
  const match = /^(resources\.[^.[\]]+\.[^.[\]]+)/.exec(yamlPath ?? "");
  return match?.[1];
}

/**
 * Whether an issue should be listed for a job: issues on one of its tasks, on the
 * job itself, or bundle-wide. Issues on another resource (e.g. a pipeline) are not.
 */
export function issueBelongsToJob(
  issue: Pick<InspectorIssue, "taskId" | "resourceId">,
  jobId: string,
  jobTaskIds: ReadonlySet<string>,
): boolean {
  if (issue.taskId) return jobTaskIds.has(issue.taskId);
  return !issue.resourceId || issue.resourceId === jobId;
}

/**
 * The title and fix for a path that breaks the CLI's notebook rules. Worded as a
 * hint: the inspector reads the local file, while the CLI decides at deploy.
 */
function notebookProblemIssue(
  path: string,
  problem: NotebookPathProblem,
): Pick<InspectorIssue, "kind" | "title" | "fixHint"> {
  if (problem.kind === "missing_extension") {
    return {
      kind: "notebook_missing_extension",
      title: `Notebook "${path}" may not be found. Did you mean "${problem.suggestedPath}"?`,
      fixHint:
        "Add the file extension to the path: a local notebook needs it (.py, .r, .scala, .sql or .ipynb).",
    };
  }
  if (problem.kind === "is_a_folder") {
    return {
      kind: "path_is_a_folder",
      title: `"${path}" is a folder, not a ${problem.expects}.`,
      fixHint:
        problem.expects === "notebook"
          ? "Point it at a notebook in the folder, with its extension (.py, .r, .scala, .sql or .ipynb)."
          : "Point it at a file in the folder.",
    };
  }
  if (problem.kind === "is_a_notebook") {
    return {
      kind: "file_is_a_notebook",
      title: `"${path}" may be a notebook, not a file.`,
      fixHint:
        "Remove the file's first line, or run it from a notebook task or a pipeline notebook library. That line is the Databricks notebook header, so the CLI treats the file as a notebook.",
    };
  }
  const header = notebookHeaderFor(path);
  return {
    kind: "not_a_notebook",
    title: `"${path}" may not be a notebook.`,
    fixHint: header && problem.kind === "not_a_notebook" && problem.markerNotExact
      ? `Make its first line exactly "${header}", or update the Databricks CLI. Versions before ${NOTEBOOK_MARKER_RULE_CLI_VERSION} need it exact, so an invisible byte order mark or other text on that line makes it a plain file.`
      : header
      ? `Add "${header}" as its first line, or run it from a task that takes a file.`
      : /\.ipynb$/i.test(path)
        ? "Save it as a valid Jupyter notebook: it needs cells and metadata, at nbformat 4 or later."
        : "Use a file with a notebook extension: .py, .r, .scala, .sql or .ipynb.",
  };
}

/**
 * A notebook that starts with a byte order mark (#589): it deploys, then its first cell
 * fails to run. The title is the approved wording; a pipeline says "pipeline".
 */
function byteOrderMarkIssue(runs: "job" | "pipeline"): Pick<InspectorIssue, "kind" | "title" | "fixHint"> {
  return {
    kind: "notebook_byte_order_mark",
    title: `This notebook starts with an invisible byte-order mark, so the ${runs} may fail when it runs. Save it as UTF-8 without BOM.`,
    fixHint:
      "Save the file as UTF-8 without BOM: some editors add this mark when saving. Databricks uploads the file as a notebook, then the first cell fails: Python with \"invalid non-printable character U+FEFF\", SQL with PARSE_SYNTAX_ERROR.",
  };
}

/**
 * `%run` and `dbutils.notebook.run` targets that aren't a notebook the bundle deploys
 * (#233): `bundle validate` passes and the run fails. See runTargets.ts for the rule.
 * A notebook that exists but isn't uploaded gets the usual `excluded_from_sync`.
 */
function runTargetIssues(
  graph: BundleGraph,
  task: BundleGraphNode,
  taskData: TaskNodeData,
  syncExclusionOf: (file: string) => SyncExclusion | undefined,
  bundleRoot: string,
): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  for (const ref of taskData.fileReferences) {
    if (ref.referenceType !== "notebook" || ref.source === "GIT" || !ref.exists) continue;
    const fileNode = nodeWithId(graph, `file:${ref.resolvedPath ?? ref.path}`);
    const runs = fileNode?.codeFacts?.runTargets ?? [];
    // The same %run can be in two cells of one notebook, each a problem of its own.
    const sharedCells = new Map<string | null, number>();
    for (const run of runs) {
      // Only the task's own notebook: the shared cell wasn't tested in notebooks reached with %run.
      const ownNotebook = !ref.resolvedPath || path.resolve(run.file) === path.resolve(ref.resolvedPath);
      if (ownNotebook && run.textBelow !== undefined) {
        const nth = (sharedCells.get(run.target) ?? 0) + 1;
        sharedCells.set(run.target, nth);
        issues.push({
          id: `run-shares-cell:${task.id}:${run.file}:${run.target}${nth > 1 ? `:${nth}` : ""}`,
          severity: "error",
          kind: "run_shares_cell",
          title: "This line is in the same cell as the %run above it, so the run may fail.",
          fixHint: `Put %run ${run.target ?? ""} in a cell by itself. Even a comment or a second %run below it fails the run with "Failed to parse %run command".`,
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: ref.yamlPath,
          ...issueLocation(run.file, run.textBelow),
        });
      }
      const check = checkRunTarget(run.file, run.target, graph.notebookRule, bundleRoot);
      const how = run.kind === "run" ? "%run" : "dbutils.notebook.run";
      const shown = run.target === null ? "" : unquote(run.target);
      const base = {
        id: `run-target:${task.id}:${run.file}:${run.line}`,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        ...issueLocation(run.file, run.line),
      };
      if (check.status === "notebook") {
        const exclusion = syncExclusionOf(check.file);
        if (exclusion) issues.push({ ...base, severity: "warning", ...syncExclusionIssue(shown, exclusion, bundleRoot, check.file) });
        else {
          for (const issue of notebookRunWidgetIssues(run, shown, base)) {
            // Calls of the same notebook are told apart by their order, never the line (#1056).
            let id = issue.id;
            for (let call = 2; issues.some((other) => other.id === id); call++) id = `${issue.id}:${call}`;
            issues.push({ ...issue, id });
          }
        }
        continue;
      }
      // Out of the bundle folder: a notebook in the workspace that may be there (#768).
      if (check.status === "unchecked" || check.status === "outside") continue;
      const fix =
        "Point it at a notebook in the bundle: a relative path (./name or ../folder/name), with or without the file extension.";
      if (check.status === "missing") {
        issues.push({
          ...base,
          severity: "error",
          kind: "run_target_not_found",
          title: `${how} target "${shown}" may not exist.${check.suggestion ? ` Did you mean "${check.suggestion}"?` : ""}`,
          fixHint: `${fix} No notebook is at that path next to this one, so the run fails with "Notebook not found".`,
        });
      } else if (check.status === "file") {
        issues.push({
          ...base,
          severity: "error",
          kind: "run_target_not_found",
          title: `${how} target "${shown}" may be a file, not a notebook.`,
          fixHint: `Add the Databricks notebook header as the first line of ${path.basename(check.file)}, or import it as Python code instead. Without the header it deploys as a plain file, which ${how} can't run.`,
        });
      } else {
        issues.push({
          ...base,
          severity: "error",
          kind: "run_target_not_found",
          title: `${how} target "${shown}" may be a folder, not a notebook.`,
          fixHint: `${fix} ${how} runs one notebook.`,
        });
      }
    }
  }
  return issues;
}

/**
 * Widgets the notebook started by a `dbutils.notebook.run` reads and the call doesn't pass
 * (#936): the started notebook fails, and so does the task. Shown where the fix goes: on the call, or on the read of a widget that notebook has removed.
 */
function notebookRunWidgetIssues(
  run: RunTarget,
  shown: string,
  base: Pick<InspectorIssue, "taskId" | "taskName" | "yamlPath">,
): InspectorIssue[] {
  return (run.unsetWidgets ?? []).map(({ name, beforeCreate, removedAt }) => {
    const pass = `{${JSON.stringify(name)}: "<value>"}`;
    const common = {
      ...base,
      id: `notebook-run-widget-not-set:${base.taskId}:${run.file}:${shown}:${name}`,
      severity: "warning" as const,
      kind: "widget_not_set" as const,
    };
    if (removedAt) {
      return {
        ...common,
        title: `Notebook "${shown}", run with dbutils.notebook.run, may read widget "${name}" after removing it.`,
        fixHint: `Read the widget before removing it, or move the read to a later cell. That notebook removes it and then reads it in the same cell, where even a value passed in the call is gone.`,
        ...issueLocation(removedAt.file, removedAt.line),
      };
    }
    return {
      ...common,
      title: `Notebook "${shown}", run with dbutils.notebook.run, reads widget "${name}", which may not be set.`,
      fixHint: beforeCreate
        ? `Move the line that creates the widget above the read, or pass it in this call's arguments: ${pass}. That notebook reads it before creating it.`
        : `Pass it in this call's arguments: ${pass}, or give the widget a default in that notebook. The task's and job's parameters don't reach it.`,
    };
  });
}

/**
 * A notebook task on a SQL warehouse whose notebook has a cell that isn't SQL (#934): it
 * deploys, and the run fails with "SQL warehouses only support executing SQL cells".
 */
function warehouseCellIssues(
  graph: BundleGraph,
  task: BundleGraphNode,
  taskData: TaskNodeData,
  written: unknown,
): InspectorIssue[] {
  const notebookTask = (written as { notebook_task?: { warehouse_id?: unknown } } | undefined)?.notebook_task;
  if (!notebookTask?.warehouse_id) return [];
  return taskData.fileReferences.flatMap((ref) => {
    if (ref.referenceType !== "notebook" || ref.source === "GIT" || !ref.exists) return [];
    const cell = nodeWithId(graph, `file:${ref.resolvedPath ?? ref.path}`)?.codeFacts?.nonSqlCell;
    if (!cell) return [];
    const name = path.basename(cell.file);
    return [{
      id: `warehouse-cell:${task.id}:${cell.file}:${cell.line}`,
      severity: "error" as const,
      kind: "warehouse_notebook_not_sql" as const,
      title: `This ${cell.what} cell in ${name} may fail the run: a SQL warehouse runs only SQL cells.`,
      fixHint: `Rewrite this cell in SQL, or remove warehouse_id so the notebook runs on serverless or cluster compute. The run fails at this cell.`,
      taskId: task.id,
      taskName: task.displayName,
      yamlPath: ref.yamlPath,
      ...issueLocation(cell.file, cell.line),
    }];
  });
}

/** A Run Job task in this bundle that passes parameters to a job. */
interface RunJobCaller {
  jobKey: string;
  taskKey: string;
}

/**
 * For each job, the names Run Job tasks in the bundle pass to it, and which tasks pass
 * them (#943). `job_parameters` reach the child's widgets, declared there or not.
 * `notebook_params` do too, but the run fails when the child declares job parameters or
 * the caller also sets `job_parameters` (live, CLI v1.30.0, 2026-12-08).
 */
function runJobPassedNames(parsedBundle: ParsedBundleConfig): Map<string, Map<string, RunJobCaller[]>> {
  const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const jobs = record(parsedBundle.resources?.jobs);
  const passed = new Map<string, Map<string, RunJobCaller[]>>();
  for (const [jobKey, job] of Object.entries(jobs)) {
    const tasks = record(job).tasks;
    for (const task of Array.isArray(tasks) ? tasks : []) {
      const inner = record(record(record(task).for_each_task).task);
      for (const part of [record(task), inner]) {
        const runJob = record(part.run_job_task);
        const child = /^\$\{resources\.jobs\.([^.}]+)\.id\}$/.exec(String(runJob.job_id ?? "").trim())?.[1];
        if (child === undefined || !own(jobs, child)) continue;
        const jobParameters = Object.keys(record(runJob.job_parameters));
        const declared = record(jobs[child]).parameters;
        const legacyWorks = jobParameters.length === 0 && (!Array.isArray(declared) || declared.length === 0);
        const names = legacyWorks ? Object.keys(record(runJob.notebook_params)) : jobParameters;
        const byName = passed.get(child) ?? new Map<string, RunJobCaller[]>();
        passed.set(child, byName);
        for (const name of names) {
          byName.set(name, [...(byName.get(name) ?? []), { jobKey, taskKey: String(part.task_key ?? record(task).task_key) }]);
        }
      }
    }
  }
  return passed;
}

/** The row and fix for a widget only calling jobs pass: the line that gives it a default. */
function callerOnlyWidget(name: string, language: CodeLanguage, callers: RunJobCaller[]): { title: string; fixHint: string } {
  const jobKeys = [...new Set(callers.map((caller) => caller.jobKey))];
  const more = jobKeys.length > 1 ? ` and ${jobKeys.length - 1} more` : "";
  const line =
    language === "sql"
      ? `CREATE WIDGET TEXT ${/^\w+$/.test(name) ? name : `\`${name}\``} DEFAULT '<value>';`
      : `dbutils.widgets.text(${JSON.stringify(name)}, "<value>")`;
  const who = callers.map((caller) => `Task "${caller.taskKey}" in job "${caller.jobKey}"`);
  return {
    title: `Widget "${name}" may come only from job "${jobKeys[0]}"${more}: give it a default.`,
    fixHint: `Add this above the read:\n${line}\n${who[0]}${who.length > 1 ? ` (and ${who.length - 1} more)` : ""} can still pass its own value.`,
  };
}

/**
 * Compares the widgets a notebook task's notebook reads with the parameters the task
 * receives: its `base_parameters` and the job's parameters, which Databricks pushes
 * down to notebook tasks. A widget read with no parameter and no default fails the run.
 */
function widgetParameterIssues(
  graph: BundleGraph,
  task: BundleGraphNode,
  taskData: TaskNodeData,
  jobParameterNames: ReadonlySet<string>,
  fromCallers: ReadonlyMap<string, RunJobCaller[]> | undefined,
): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  for (const ref of taskData.fileReferences) {
    if (ref.referenceType !== "notebook" || ref.source === "GIT" || !ref.exists) continue;
    const fileNode = nodeWithId(graph, `file:${ref.resolvedPath ?? ref.path}`);
    const usage = fileNode?.codeFacts?.widgetUsage;
    // A notebook that uses %run can get widgets from the notebook it runs.
    if (!usage || taskData.parameterNamesUnknown) continue;

    const taskParameters = taskData.taskParameterReferences;
    const passed = new Set([...taskParameters.map((p) => p.name), ...jobParameterNames]);
    // %run inherits the caller's widgets, including task and job parameters.
    for (const unset of usage.unsetRunReads) {
      if (passed.has(unset.name)) continue;
      const id = `run-widget-not-set:${task.id}:${unset.file}:${unset.name}`;
      if (issues.some((issue) => issue.id === id)) continue;
      issues.push({
        id,
        severity: "warning",
        kind: "widget_not_set",
        title: `Notebook "${unset.target}", run with %run, reads widget "${unset.name}", which may not be set.`,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        fixHint: unset.beforeCreate
          ? `Move the line that creates the widget above the read, or pass it with %run ${unset.target} $${unset.name}="<value>". That notebook reads it before creating it.`
          : `Set "${unset.name}" before the %run, pass it in the task's base_parameters or the job's parameters, pass it with %run ${unset.target} $${unset.name}="<value>", or give the widget a default in that notebook.`,
        ...issueLocation(unset.file, unset.line),
      });
    }
    // A %run the inspector can't follow can define widgets it doesn't see.
    if (usage.hasUnresolvedRuns) continue;

    const defaults = new Set(usage.defaults);
    // A parameter a local helper module reads by its literal name is used too (#956).
    const readNames = new Set([...usage.reads.map((read) => read.name), ...usage.runReadNames, ...usage.importedReadNames]);
    const unreadParameters = [...passed].filter((name) => !readNames.has(name));
    // Suppress a duplicate parameter finding only when the widget warning offers that name.
    // Rejected or ambiguous suggestions leave unused/case findings visible (#948).
    const suggested = new Set<string>();
    const reported = new Set<string>();

    // A widget created by a name we can't know may be any read one, so none is reported
    // as unset (#767). Parameters the notebook never reads are still checked below.
    for (const read of usage.hasDynamicCreates ? [] : usage.reads) {
      // getArgument(name, default) returns the default when the widget isn't set.
      // Reads in a try with an except, or after a getAll() membership check, may handle unset widgets.
      if (read.withDefault || read.guarded || passed.has(read.name) || reported.has(read.name)) continue;
      if (defaults.has(read.name) && !read.beforeCreate) continue;
      reported.add(read.name);
      // A calling job passes this exact name, so it isn't a misspelling of another one.
      // A read before the widget is created needs the line moved, not a default added.
      const callers = read.beforeCreate ? undefined : fromCallers?.get(read.name);
      const suggestion = callers ? undefined : suggestName(read.name, unreadParameters);
      if (suggestion) suggested.add(suggestion);
      const called = callers && callerOnlyWidget(read.name, read.language, callers);
      const lostFrom = defaults.has(read.name) ? undefined : own(usage.lostDefaults ?? {}, read.name);
      issues.push({
        id: `widget-not-passed:${task.id}:${ref.resolvedPath}:${read.name}`,
        severity: "warning",
        kind: "widget_not_set",
        title: lostFrom !== undefined
          ? `Widget "${read.name}" may not be set: the cell with %run ${lostFrom} has other lines above it.`
          : called ? called.title : suggestion
          ? `Notebook reads widget "${read.name}", which this task may not pass. Did you mean "${suggestion}"?`
          : `Notebook reads widget "${read.name}", which this task may not pass.`,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        fixHint: lostFrom !== undefined
          ? `Put %run ${lostFrom} in a cell by itself, or pass "${read.name}" in the task's base_parameters or the job's parameters. Widgets that notebook creates are lost when anything is above %run in its cell, even a comment.`
          : called ? called.fixHint : read.beforeCreate
          ? `Move the line that creates the widget above the read, or pass "${read.name}" in the task's base_parameters or the job's parameters. The notebook reads it before creating it.`
          : `Pass "${read.name}" in the task's base_parameters or the job's parameters, or give the widget a default in the notebook.`,
        ...issueLocation(ref.resolvedPath, read.line),
      });
    }

    // A parameter named like a widget apart from letter case doesn't set it: the run keeps
    // the widget's default (#769). Only Python widgets were checked live, and only names the
    // notebook writes out; one with no default already gets widget_not_set with the name.
    if (!usage.hasDynamicReads) {
      const pythonWidgets = [
        ...usage.reads.filter((read) => read.language === "python").map((read) => read.name),
        ...Object.keys(usage.defaultLanguages).filter((name) => own(usage.defaultLanguages, name)?.includes("python")),
      ].filter((name) => !passed.has(name)).sort();
      const jobOnly = [...jobParameterNames].filter((name) => !taskParameters.some((parameter) => parameter.name === name));
      for (const name of [...taskParameters.map((parameter) => parameter.name), ...jobOnly]) {
        if (readNames.has(name) || defaults.has(name) || suggested.has(name)) continue;
        const widget = pythonWidgets.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
        if (!widget) continue;
        suggested.add(name);
        const parameter = taskParameters.find((candidate) => candidate.name === name);
        const read = usage.reads.find((candidate) => candidate.name === widget);
        issues.push({
          id: `parameter-name-case:${task.id}:${ref.resolvedPath}:${name}`,
          severity: "warning",
          kind: "parameter_name_case",
          title: `${parameter ? "Parameter" : "Job parameter"} "${name}" may not set widget "${widget}": widget names are case sensitive.`,
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: parameter?.yamlPath ?? ref.yamlPath,
          fixHint: `Rename the ${parameter ? "parameter" : "job parameter"} to "${widget}", or the widget to "${name}". The run keeps the widget's default instead of the value passed.`,
          ...(parameter
            ? issueLocation(parameter.sourceFile || sourceFileForTask(task), parameter.sourceLine || undefined, parameter.sourceColumn)
            : issueLocation(ref.resolvedPath, read?.line)),
        });
      }
    }

    // Only the task's own parameters: job parameters reach every task, used or not.
    // A widget the notebook defines is meant to be set, even if it's read elsewhere.
    const unread = taskParameters.filter(
      (parameter) =>
        !readNames.has(parameter.name) &&
        !defaults.has(parameter.name) &&
        !suggested.has(parameter.name),
    );
    if (unread.length === 0) continue;

    // Names read at runtime can't be matched, so say what wasn't checked instead of
    // guessing that these parameters are unused.
    if (usage.hasDynamicReads) {
      const names = unread.map((parameter) => `"${parameter.name}"`).join(", ");
      issues.push({
        id: `parameters-not-checked:${task.id}:${ref.yamlPath}`,
        severity: "info",
        kind: "parameters_not_checked",
        title: `Not checked whether the notebook uses ${names}: it reads widgets by names only known at runtime.`,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        fixHint:
          "The notebook reads a widget name from a variable, calls dbutils.widgets.getAll() or getCurrentBindings(), or passes dbutils.widgets to other code, so the inspector can't match these parameters to reads.",
        ...issueLocation(ref.resolvedPath, fileNode?.codeFacts?.dynamicWidgetReadLine ?? 1),
      });
      continue;
    }

    // A widget read whose line doesn't parse may be of any name (#1020): say that, not "runtime".
    if (usage.unreadableRead) {
      const names = unread.map((parameter) => `"${parameter.name}"`).join(", ");
      const { file, line } = usage.unreadableRead;
      const where = ref.resolvedPath && path.resolve(ref.resolvedPath) === file ? `line ${line}` : `line ${line} of ${path.basename(file)}`;
      issues.push({
        id: `${UNREADABLE_READ_ID}${task.id}:${ref.yamlPath}`,
        severity: "info",
        kind: "parameters_not_checked",
        title: `Not checked whether the notebook uses ${names}: ${where} can't be read.`,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        fixHint: "A widget read on this line couldn't be read, for example a quote that isn't closed.",
        ...issueLocation(file, line),
      });
      continue;
    }

    for (const parameter of unread) {
      issues.push({
        id: `parameter-not-read:${task.id}:${parameter.yamlPath}`,
        severity: "info",
        kind: "unused_parameter",
        title: `Parameter "${parameter.name}" may not be used: the notebook doesn't read a widget with that name.`,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: parameter.yamlPath,
        fixHint: `Read it in the notebook, or remove it from base_parameters.`,
        ...issueLocation(parameter.sourceFile || sourceFileForTask(task), parameter.sourceLine || undefined, parameter.sourceColumn),
      });
    }
  }
  return issues;
}

/**
 * The 0-based columns an editor highlights for an issue on its line: from its column to
 * `endColumn` when it has one (a `{{name}}` placeholder, #484), else to the end of the line.
 */
export { issueMessage };

export function issueHighlight(issue: Pick<InspectorIssue, "column" | "endColumn">): { start: number; end: number } {
  const start = Math.max(0, (issue.column ?? 1) - 1);
  const end = issue.endColumn && issue.endColumn - 1 > start ? issue.endColumn - 1 : Number.MAX_SAFE_INTEGER;
  return { start, end };
}

/**
 * What the CLI says about a path it stops at, with the path in the first group: relative to the
 * bundle, or absolute (bundle/config/mutator/translate_paths*.go, configure_dashboards_serialized_dashboard.go
 * and load_dbalert_files.go, read on v1.34.0). The parser keeps the first line of each (#1420).
 */
const CLI_PATH_MISTAKES = [
  /^(?:notebook|file|directory) (.+) not found$/,
  /^notebook "(.+)" not found\. (?:Did you mean |Local notebook references )/,
  // A dbt project's or an app's folder. Go on Windows names the call it made.
  /^(?:stat|CreateFile|GetFileAttributesEx) (.+): (?:no such file or directory|The system cannot find the (?:file|path) specified\.)$/,
  /^failed to read serialized dashboard from file_path (.+?): open /,
  /^failed to read \.dbalert\.json file (.+?): open /,
  /^path (.+) is not contained in sync root path$/,
  /^expected a (?:notebook|file) for ".+" but got a (?:notebook|file): file at (.+) is (?:not )?a notebook$/,
  /^unable to determine if (.+) is (?:not )?a notebook: read .+: is a directory$/,
];

/** The local files a CLI message may be about: its path as printed, and counted from the bundle folder. */
function cliPathMistake(message: string, bundleRoot: string): string[] {
  const named = CLI_PATH_MISTAKES.map((pattern) => pattern.exec(message)?.[1]).find((match) => match !== undefined);
  if (named === undefined) return [];
  const local = path.resolve(bundleRoot, named);
  if (!path.isAbsolute(named)) return [path.posix.normalize(named), local];
  // The CLI prints the folder a link leads to, such as /private/tmp for /tmp.
  let root = bundleRoot;
  try { root = realpathSync(bundleRoot); } catch { /* Compared as printed. */ }
  return [local, path.resolve(bundleRoot, path.relative(root, named))];
}

function validationDiagnosticIssue(
  issue: ValidationIssue,
  diagnostic: BundleDiagnostic,
): Pick<InspectorIssue, "kind" | "title" | "detail" | "fixHint"> {
  const fieldMatch = /^(?:unknown|deprecated) field:\s*(.+)$/i.exec(
    diagnostic.message,
  );
  // CLI 1.12 and older don't know a job's `triggers` (issue 261): validate warns, and deploy
  // drops the list, leaving any legacy trigger settings in place. The field is in the
  // job schema from CLI 1.13.0. Live (2026-12-20): the same bundle deployed with 0 triggers on
  // 1.12.1, twice, and with both on 1.13.0.
  const oldCliJob = /^unknown field:/i.test(diagnostic.message) && fieldMatch?.[1]?.trim() === "triggers" ? /^resources\.jobs\.([^.[\]]+)$/.exec(diagnostic.yamlPath ?? "")?.[1] : undefined;
  if (oldCliJob) {
    return {
      kind: "unknown_or_deprecated_field",
      title: `Job "${oldCliJob}" may deploy with no triggers: this Databricks CLI doesn't know "triggers".`,
      detail: "triggers",
      fixHint: "Update the Databricks CLI to 1.13.0 or newer, or use schedule, trigger or continuous. Older versions drop the list with only this warning. A job with no legacy trigger settings will no longer start on its own.",
    };
  }
  if (fieldMatch?.[1]) {
    return {
      kind: "unknown_or_deprecated_field",
      title: "Unknown or deprecated field",
      detail: fieldMatch[1],
      fixHint:
        "Remove the field or update it to a Databricks Bundle field supported by your CLI version.",
    };
  }

  const replaced = replacedEnumValue(diagnostic);
  if (replaced) return replaced;

  return {
    kind: "cli_diagnostic",
    title: diagnostic.message ?? issue.message,
    fixHint: GENERIC_FIX_HINT,
  };
}

/**
 * Settings where `bundle deploy` passes with a value outside the allowed list and Databricks
 * stores its own value instead (#645). Checked live on CLI v1.28.0, two deploys each, reading
 * the stored job back: typos (`PAUSE`) and wrong case (`paused`) are both replaced. Other
 * settings keep the CLI's own text: some fail deploy instead, and the rest are untested.
 */
const REPLACED_ENUM_SETTINGS: { path: RegExp; outcome: string }[] = [
  { path: /^resources\.jobs\.[^.]+\.schedule\.pause_status$/, outcome: "Databricks may use UNPAUSED, so the schedule may run" },
  { path: /^resources\.jobs\.[^.]+\.trigger\.pause_status$/, outcome: "Databricks may use UNPAUSED, so the trigger may start runs" },
  // Live, both continuous jobs started a run as soon as they were deployed.
  { path: /^resources\.jobs\.[^.]+\.continuous\.pause_status$/, outcome: "Databricks may use UNPAUSED, so the job may start and keep running" },
  { path: /^resources\.jobs\.[^.]+\.performance_target$/, outcome: "Databricks may leave it unset, so runs may use standard performance" },
  { path: /^resources\.jobs\.[^.]+\.tasks\[\d+\](?:\.for_each_task\.task)?\.run_if$/, outcome: "Databricks may use ALL_SUCCESS, so the task may not run when an upstream task fails" },
];

/** The CLI's `invalid value "X" for enum field. Valid values are [A B]` (bundle/config/validate/enum.go). */
const ENUM_WARNING_RE = /^invalid value "(.*)" for enum field\. Valid values are \[(.*)\]$/;

function replacedEnumValue(
  diagnostic: BundleDiagnostic,
): Pick<InspectorIssue, "kind" | "title" | "fixHint"> | undefined {
  const match = ENUM_WARNING_RE.exec(diagnostic.message);
  const yamlPath = diagnostic.yamlPath;
  if (!match || !yamlPath) return undefined;
  const setting = REPLACED_ENUM_SETTINGS.find(({ path }) => path.test(yamlPath));
  if (!setting) return undefined;
  const allowed = (match[2] ?? "").split(" ").filter(Boolean).join(", ");
  return {
    kind: "cli_diagnostic",
    title: `"${match[1]}" isn't a value Databricks accepts here. ${setting.outcome}.`,
    fixHint: `Use one of: ${allowed}. Letter case counts.`,
  };
}

/**
 * Lookup tables for the graph being checked (#858), so finding a node or a task's file is
 * not a search of the whole graph each time. Set for one {@link buildInspectorIssues} call,
 * which runs start to end with nothing else in between, and cleared after it.
 */
let activeIndex: { graph: BundleGraph; nodeById: Map<string, BundleGraphNode>; referencesBySource: Map<string, BundleGraph["edges"]> } | undefined;

/** The first node with this id, as `graph.nodes.find` gives it. */
function nodeWithId(graph: BundleGraph, id: string): BundleGraphNode | undefined {
  return activeIndex?.graph === graph ? activeIndex.nodeById.get(id) : graph.nodes.find((node) => node.id === id);
}

export function buildInspectorIssues(
  graph: BundleGraph,
  parsedBundle: ParsedBundleConfig,
  validationIssues: ValidationIssue[],
  bundleRoot: string,
  targetName?: string | null,
  /** With a target, the structural preview of the same bundle: names as written. */
  preview?: ParsedBundleConfig,
  analysis?: PreparedAnalysis,
): InspectorIssue[] {
  const snapshot = analysis ?? prepareAnalysis(analysisFactsFromGraph(graph, { bundleRoot, ...(targetName !== undefined ? { target: targetName } : {}) }));
  const taskIds = graph.nodes.filter(node => node.nodeType === "task").map(task => task.id);
  if (snapshot.tasks.length !== taskIds.length || snapshot.sqlParameters.length !== taskIds.length || snapshot.tasks.some((task, index) =>
    task.id !== taskIds[index] || snapshot.sqlParameters[index]?.taskId !== task.id ||
    snapshot.sqlParameters[index]?.parts.length !== (task.data ? (task.data.nestedTask ? 2 : 1) : 0))) {
    throw new Error("Analysis snapshot does not match the graph's task order");
  }
  const sqlAnalysis = snapshot.sqlParameters;
  const nodeById = new Map<string, BundleGraphNode>();
  for (const node of graph.nodes) if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  const referencesBySource = new Map<string, BundleGraph["edges"]>();
  for (const edge of graph.edges) {
    if (edge.kind !== "references") continue;
    const list = referencesBySource.get(edge.source);
    if (list) list.push(edge);
    else referencesBySource.set(edge.source, [edge]);
  }
  const outer = activeIndex;
  activeIndex = { graph, nodeById, referencesBySource };
  try {
    return withPreinitFiles(buildInspectorIssuesIndexed(graph, parsedBundle, validationIssues, bundleRoot, sqlAnalysis, targetName, preview), parsedBundle);
  } finally {
    activeIndex = outer;
  }
}

/** Whether `not_a_notebook` reports this `.ipynb` file on the task or pipeline that runs it. */
function reportedAsNoJupyterNotebook(graph: BundleGraph, owner: BundleGraphNode, file: string): boolean {
  if (!/\.ipynb$/i.test(file)) return false;
  const refs = owner.nodeType === "task"
    ? parentJobHasGitSource(graph, owner) ? [] : [owner.taskData, owner.taskData?.nestedTask].flatMap((data) => data?.fileReferences ?? [])
    : (owner.pipelineLibraries ?? []).filter((ref) => ref.checked);
  return refs.some((ref) => ref.resolvedPath === file && ref.notebookProblem?.kind === "not_a_notebook");
}

function buildInspectorIssuesIndexed(
  graph: BundleGraph,
  parsedBundle: ParsedBundleConfig,
  validationIssues: ValidationIssue[],
  bundleRoot: string,
  sqlAnalysis: readonly SqlTaskAnalysis[],
  targetName?: string | null,
  preview?: ParsedBundleConfig,
): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  const tasks = graph.nodes.filter((node) => node.nodeType === "task");
  for (const node of graph.nodes) {
    for (const failure of node.scanFailures ?? []) {
      const owners = node.nodeType === "file" ? tasks.filter((task) =>
        [task.taskData, task.taskData?.nestedTask].some((data) =>
          data?.fileReferences.some((ref) => ref.resolvedPath === failure.file))) : [node];
      for (const owner of owners.length ? owners : [node]) {
        // `not_a_notebook` says it for this owner: one mistake is listed once.
        if (reportedAsNoJupyterNotebook(graph, owner, failure.file)) continue;
        issues.push({
          id: `scan-failed:${owner.id}:${failure.file}`, kind: "file_scan_failed", severity: failure.directory ? "error" : "warning",
          title: failure.directory ? "Pipeline source folder could not be read" : "Source file could not be fully checked",
          detail: failure.directory ? `${failure.file} (${failure.checks.join(", ")})` : failure.checks.join(", "),
          fixHint: "Check that the source can be read, then check the bundle again. Other findings do not cover these failed checks.",
          ...(owner.nodeType === "task" ? { taskId: owner.id, taskName: owner.displayName } : { resourceId: owner.id }),
          file: failure.directory ? owner.sourceFile ?? failure.file : failure.file,
          line: failure.directory ? owner.sourceLine ?? 1 : 1,
        });
      }
    }
  }
  // With sync.paths outside the bundle the CLI syncs from a different root, which is not
  // modelled. The default ["."], which the CLI fills in for a real target, is the bundle root.
  // Decided once: every check that uses the sync rules asks this.
  const effectiveSync = graph.effectiveSync ?? parsedBundle.sync;
  const syncRulesApply =
    !graph.uploadNeedsTarget &&
    !graph.uploadSyncLimitation &&
    // sync.paths inside the bundle root (read from the YAML files): files outside it are checked.
    (graph.syncPathFolders !== undefined ||
      (syncsFromBundleRoot(bundleRoot, effectiveSync) &&
        (graph.effectiveSync?.paths?.length ? true : syncsFromBundleRoot(bundleRoot, parsedBundle.sync))));
  // The paths a finding below is about, as written and resolved, to drop the CLI's own line for them.
  const ownPathMistakes = new FindingIds();
  /** The variables an unresolved_variable finding names, so the CLI's own line for one isn't listed too. */
  const unresolvedVariables = new FindingIds();
  const syncExclusionOf = syncRulesApply
    ? createSyncExclusion(bundleRoot, effectiveSync, graph.syncExcludeOrigins, {
        ...(graph.syncPathFolders ? { syncPathFolders: graph.syncPathFolders } : {}),
        ...(graph.uploadSyncLocation ? { syncPathsOrigin: graph.uploadSyncLocation } : {}),
      })
    : () => undefined;
  // The bundle's files, read once.
  let bundleFileList: FileList | undefined;
  const bundleFiles = () => (bundleFileList ??= filesUnder(bundleRoot));
  const excludedFromSync = (file: string) => syncExclusionOf(file) !== undefined;
  if (graph.uploadSyncLimitation && hasSyncAffectedLocalCheck(graph, tasks, bundleRoot, bundleFiles)) {
    issues.push(syncPathsIncompleteIssue(graph.uploadSyncLimitation, bundleRoot, graph.uploadSyncLocation));
  }

  const passedByCallers = runJobPassedNames(parsedBundle);
  // Tasks with no task type at all have their own finding, on the task's line (#988).
  const tasksWithoutType = new Set(
    (graph.jobStructureFindings ?? [])
      .filter((finding) => finding.kind === "task_without_type")
      .map((finding) => `resources.jobs.${finding.jobKey}.tasks.${finding.taskKey}`),
  );
  for (const [taskIndex, task] of tasks.entries()) {
    const taskData = task.taskData;
    if (!taskData) continue;

    // An unrecognised task type is a gap in the inspector, not a problem in the
    // bundle: an invalid task key is already reported by the CLI as an unknown field.
    if (taskData.taskType === "unknown" && !tasksWithoutType.has(task.id)) {
      issues.push({
        id: `unknown-task:${task.id}`,
        severity: "info",
        kind: "unknown_task_type",
        title: "Task type not recognised by the inspector",
        detail: task.displayName,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: `tasks.${taskData.taskKey}`,
        fixHint:
          "The inspector shows this task without type-specific details. It does not mean the task is invalid.",
        ...issueLocation(sourceFileForTask(task)),
      });
    }

    // A for_each task's inner task is checked too; its issues belong to the outer task.
    const checkedTaskData = taskData.nestedTask ? [taskData, taskData.nestedTask] : [taskData];

    if (!parentJobHasGitSource(graph, task)) {
      const jobParameterNames = new Set(taskData.jobParameterReferences.map((p) => p.name));
      for (const [partIndex, data] of checkedTaskData.entries()) {
        const jobKey = (task.parentId ?? data.parentJobId)?.replace(/^resources\.jobs\./, "");
        issues.push(...widgetParameterIssues(graph, task, data, jobParameterNames, passedByCallers.get(jobKey ?? "")));
        issues.push(...(sqlAnalysis[taskIndex]?.parts[partIndex]?.findings ?? []));
        issues.push(...runTargetIssues(graph, task, data, syncExclusionOf, bundleRoot));
        const raw = task.data as { for_each_task?: { task?: unknown } } | undefined;
        const rawPart = partIndex === 0 ? raw : raw?.for_each_task?.task;
        issues.push(...warehouseCellIssues(graph, task, data, rawPart));
        for (const ref of data.fileReferences) {
          // A file that isn't uploaded itself has its own finding, below.
          if (ref.source === "GIT" || !ref.resolvedPath || excludedFromSync(ref.resolvedPath)) continue;
          const imports = nodeWithId(graph, `file:${ref.resolvedPath}`)?.codeFacts?.localImports;
          if (!imports) continue;
          issues.push(...importUploadIssues({ taskId: task.id, taskName: task.displayName, yamlPath: ref.yamlPath }, imports, syncExclusionOf, bundleRoot));
        }
      }
    }

    const addMissingFile = (
      ref: Pick<FileReference, "path" | "resolvedPath" | "sourceFile" | "sourceLine" | "sourceColumn" | "yamlPath">,
      expected: ExpectedFile | undefined,
    ) => {
      const id = `missing-file:${task.id}:${ref.yamlPath}:${ref.path}`;
      ownPathMistakes.add(path.posix.normalize(ref.path.replaceAll("\\", "/")), id);
      if (ref.resolvedPath) ownPathMistakes.add(path.resolve(ref.resolvedPath), id);
      issues.push({
        id,
        severity: "error",
        kind: "missing_file",
        title: "File not found",
        ...missingPathSuggestion(
          ref.path,
          ref.resolvedPath,
          ref.sourceFile || sourceFileForTask(task),
          ref.sourceLine || undefined,
          ref.sourceColumn,
          expected,
          bundleFiles,
          excludedFromSync,
          graph.notebookRule,
        ),
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        fixHint:
          "Create the file or update the path in the task configuration.",
        ...issueLocation(
          ref.sourceFile || sourceFileForTask(task),
          ref.sourceLine || undefined,
          ref.sourceColumn,
        ),
      });
    };

    for (const ref of checkedTaskData.flatMap((data) => data.fileReferences)) {
      // Deploy refuses it (live, CLI 1.27.0): "source is set to GIT but no git_source settings
      // are provided" for a notebook, "Invalid use of git source" for a Python file (#521).
      // The path itself is checked as a local file below, as the CLI reads it.
      if (ref.strayGitSource) {
        issues.push({
          id: `git-source:${task.id}:${ref.yamlPath}:${ref.path}`,
          severity: "error",
          kind: "git_source_not_recommended",
          title: "Task has source: GIT, but its job has no git_source, so deploy may fail.",
          detail: ref.path,
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: ref.yamlPath,
          fixHint: "Remove source: GIT to use the bundle's file, or add git_source to the job.",
          ...issueLocation(
            ref.sourceFile || sourceFileForTask(task),
            ref.sourceLine || undefined,
            ref.sourceColumn,
          ),
        });
      }

      // The CLI rewrites no task path in a job with a git_source, so a relative WORKSPACE path
      // reaches the Jobs API as written, and deploy refuses it (live, CLI 1.27.0, #524):
      // "Only absolute paths are currently supported" (notebook, SQL file), "Relative paths
      // are only supported when source is set to GIT" (Python file). A variable may resolve
      // to an absolute path, and a cloud URI is not relative, so both are left alone.
      if (
        ref.source === "WORKSPACE" &&
        parentJobHasGitSource(graph, task) &&
        !ref.path.startsWith("/") &&
        !ref.path.includes("${") &&
        !/^[a-z][a-z0-9+.-]*:/i.test(ref.path)
      ) {
        issues.push({
          id: `git-source-relative:${task.id}:${ref.yamlPath}:${ref.path}`,
          severity: "error",
          kind: "git_source_not_recommended",
          title: "Task has source: WORKSPACE with a relative path in a job with git_source, so deploy may fail.",
          detail: ref.path,
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: ref.yamlPath,
          fixHint: "Use a path from /Workspace, or remove source: WORKSPACE to read the path from the job's Git repository.",
          ...issueLocation(
            ref.sourceFile || sourceFileForTask(task),
            ref.sourceLine || undefined,
            ref.sourceColumn,
          ),
        });
      }

      if (usesVariable(ref.path) && ref.source !== "GIT" && !parentJobHasGitSource(graph, task)) {
        const id = `path-not-checked:${task.id}:${ref.yamlPath}`;
        if (!issues.some((issue) => issue.id === id)) {
          issues.push({
            id,
            ...pathNotCheckedIssue(ref.path, targetName),
            taskId: task.id,
            taskName: task.displayName,
            yamlPath: ref.yamlPath,
            ...issueLocation(
              ref.sourceFile || sourceFileForTask(task),
              ref.sourceLine || undefined,
              ref.sourceColumn,
            ),
          });
        }
        continue;
      }

      // A job with a git_source runs the notebook from the repository, not this file.
      if (ref.startsWithByteOrderMark && !parentJobHasGitSource(graph, task)) {
        issues.push({
          id: `notebook-byte-order-mark:${task.id}:${ref.yamlPath}:${ref.path}`,
          severity: "error",
          ...byteOrderMarkIssue("job"),
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: ref.yamlPath,
          ...issueLocation(ref.sourceFile || sourceFileForTask(task), ref.sourceLine || undefined, ref.sourceColumn),
        });
      }

      // The CLI does not check task paths in a job with a git_source.
      if (ref.notebookProblem && !parentJobHasGitSource(graph, task)) {
        const id = `notebook-path:${task.id}:${ref.yamlPath}:${ref.path}`;
        if (ref.resolvedPath) ownPathMistakes.add(path.resolve(ref.resolvedPath), id);
        issues.push({
          id,
          severity: "error",
          ...notebookProblemIssue(ref.path, ref.notebookProblem),
          ...missingExtensionFix(
            ref.path,
            ref.notebookProblem,
            ref.resolvedPath,
            ref.sourceFile || sourceFileForTask(task),
            ref.sourceLine || undefined,
            ref.sourceColumn,
          ),
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: ref.yamlPath,
          ...issueLocation(
            ref.sourceFile || sourceFileForTask(task),
            ref.sourceLine || undefined,
            ref.sourceColumn,
          ),
        });
        continue;
      }

      const missingUpload = ref.source === "GIT" ? undefined : missingUploadIssue(graph, ref.path);
      if (missingUpload) {
        issues.push({
          id: `missing-file:${task.id}:${ref.yamlPath}:${ref.path}`,
          kind: "missing_file",
          ...missingUpload,
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: ref.yamlPath,
          ...issueLocation(ref.sourceFile || sourceFileForTask(task), ref.sourceLine || undefined, ref.sourceColumn),
        });
        continue;
      }

      const excluded = parentJobHasGitSource(graph, task) ? undefined : taskUploadIssue(task, ref, syncExclusionOf, bundleRoot);
      if (excluded) {
        issues.push(excluded);
        continue;
      }

      // A job with a git_source reads its task paths from the repo, which the CLI doesn't check
      // locally, and sets source: GIT on tasks that leave it out (CLI apply_default_task_source.go).
      if (!isMissingLocalPath(ref) || parentJobHasGitSource(graph, task)) continue;
      addMissingFile(ref, expectedFileFor(ref));
    }
    for (const { alertFile } of checkedTaskData) {
      if (alertFile && !alertFile.exists) addMissingFile(alertFile, "file");
      else if (alertFile) issues.push(alertFileNote(graph, parsedBundle, task, alertFile));
    }

    for (const ref of checkedTaskData.flatMap((data) => data.libraryReferences)) {
      if (!ref.isLocal || ref.exists !== false) continue;
      // Deploy builds artifacts before it checks library files (CLI phases/build.go), so a
      // wheel the build writes isn't there yet on a fresh checkout (#525).
      if (ref.resolvedPath && mayBeBuilt(ref.resolvedPath, graph.buildOutputs)) continue;
      issues.push({
        id: `missing-library:${task.id}:${ref.yamlPath}:${ref.identifier}`,
        severity: "error",
        kind: "missing_library",
        title: ref.notAFile ? "Local library path must name a file" : "Missing local library",
        // A glob needs matches, and every match must be a file the CLI can upload.
        detail: ref.notAFile ? `${ref.identifier} (contains a path that is not a regular file)` :
          hasGlobCharacters(ref.identifier) ? `${ref.identifier} (no file matches)` : ref.identifier,
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        fixHint:
          `Create the local library artifact or update the library path.${wheelBuildHint(ref.identifier, graph.buildOutputs)}`,
        ...issueLocation(
          ref.sourceFile || sourceFileForTask(task),
          ref.sourceLine || undefined,
          ref.sourceColumn,
        ),
      });
    }

    for (const ref of checkedTaskData.flatMap((data) => data.variableReferences)) {
      // `${var.region }`, with a space, isn't an undeclared variable: addUnfilledReferences lists it.
      const written = `\${var.${ref.variableName}}`;
      if (graph.unfilledReferences?.some(({ rename }) => rename.from.includes(written) && !rename.to.includes(written))) continue;
      const unresolved = unresolvedVariableForTarget(parsedBundle, ref.variableName, targetName);
      if (!unresolved) continue;
      // Variables that refer back to each other have their own finding (variable_reference_loop),
      // and with a target the CLI reports the loop itself.
      if (unresolved.cause?.kind === "loop") continue;
      // A defined variable whose value uses one that has no value: name that one.
      const missing = unresolved.cause?.kind === "missing" && unresolved.cause.variable !== ref.variableName
        ? unresolved.cause.variable : undefined;
      const id = `unresolved-var:${task.id}:${ref.yamlPath}:${ref.variableName}`;
      unresolvedVariables.add(missing ?? ref.variableName, id);
      issues.push({
        id,
        severity: "error",
        kind: "unresolved_variable",
        title: "Unresolved variable",
        ...unresolvedVariableText(parsedBundle, ref.variableName, missing),
        taskId: task.id,
        taskName: task.displayName,
        yamlPath: ref.yamlPath,
        ...issueLocation(
          ref.sourceFile || sourceFileForTask(task),
          ref.sourceLine || undefined,
          ref.sourceColumn,
        ),
      });
    }
  }

  for (const pipeline of graph.nodes) {
    for (const ref of pipeline.pipelineLibraries ?? []) {
      const refusedGlob = pipelineGlobIssue(pipeline, ref);
      if (refusedGlob) {
        issues.push(refusedGlob);
        continue;
      }
      if (!ref.checked && usesVariable(ref.path)) {
        issues.push({
          id: `path-not-checked:${pipeline.id}:${ref.yamlPath}`,
          ...pathNotCheckedIssue(ref.path, targetName),
          resourceId: pipeline.id,
          yamlPath: `${pipeline.id}.${ref.yamlPath}`,
          ...issueLocation(ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
        });
        continue;
      }
      if (ref.checked && ref.startsWithByteOrderMark) {
        issues.push({
          id: `notebook-byte-order-mark:${pipeline.id}:${ref.yamlPath}`,
          severity: "error",
          ...byteOrderMarkIssue("pipeline"),
          resourceId: pipeline.id,
          yamlPath: `${pipeline.id}.${ref.yamlPath}`,
          ...issueLocation(ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
        });
      }
      if (ref.checked && ref.notebookProblem) {
        const id = `notebook-path:${pipeline.id}:${ref.yamlPath}`;
        if (ref.resolvedPath) ownPathMistakes.add(path.resolve(ref.resolvedPath), id);
        issues.push({
          id,
          severity: "error",
          ...notebookProblemIssue(ref.path, ref.notebookProblem),
          ...missingExtensionFix(
            ref.path,
            ref.notebookProblem,
            ref.resolvedPath,
            ref.sourceFile,
            ref.sourceLine || undefined,
            ref.sourceColumn,
          ),
          resourceId: pipeline.id,
          yamlPath: `${pipeline.id}.${ref.yamlPath}`,
          ...issueLocation(ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
        });
        continue;
      }
      const missingUpload = missingUploadIssue(graph, ref.path);
      if (missingUpload) {
        issues.push({
          id: `missing-pipeline-source:${pipeline.id}:${ref.yamlPath}`,
          kind: "missing_pipeline_source",
          ...missingUpload,
          resourceId: pipeline.id,
          yamlPath: `${pipeline.id}.${ref.yamlPath}`,
          ...issueLocation(ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
        });
        continue;
      }
      const upload = pipelineUploadCheck(pipeline, ref, syncExclusionOf, bundleRoot);
      for (const [index, limitation] of upload.limitations.entries()) {
        if (pipeline.scanFailures?.some(failure => failure.directory && failure.file === limitation.file)) continue;
        issues.push({
          id: `check-incomplete:${pipeline.id}:${ref.yamlPath}:${index}`,
          kind: "check_incomplete",
          severity: "info",
          title: `Not checked: all files uploaded by "${ref.path}". ${limitation.detail}`,
          detail: limitation.file,
          fixHint: "Narrow the pipeline glob or check its uploaded files separately. An incomplete check does not establish that every file is uploaded or supported by the pipeline.",
          resourceId: pipeline.id,
          yamlPath: `${pipeline.id}.${ref.yamlPath}`,
          ...issueLocation(ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
        });
      }
      if (upload.value) {
        issues.push(upload.value);
        continue;
      }
      if (!ref.checked || ref.exists) continue;
      // An unreadable glob root is already reported as a scan failure. Its contents
      // are unknown, so do not also call the existing folder empty or missing.
      if (ref.kind === "glob" && pipeline.scanFailures?.some((failure) =>
        failure.directory && failure.file === ref.resolvedPath)) continue;
      // The CLI's own "notebook <path> not found" for this file is then left out (#777).
      const id = `missing-pipeline-source:${pipeline.id}:${ref.yamlPath}`;
      if (ref.kind !== "glob" && ref.resolvedPath) ownPathMistakes.add(path.resolve(ref.resolvedPath), id);
      issues.push({
        id,
        severity: "error",
        kind: "missing_pipeline_source",
        title:
          ref.kind === "glob"
            ? "Pipeline source folder has no files"
            : "Pipeline source file not found",
        ...(ref.kind === "glob"
          ? { detail: ref.path }
          : missingPathSuggestion(
              ref.path,
              ref.resolvedPath,
              ref.sourceFile,
              ref.sourceLine || undefined,
              ref.sourceColumn,
              ref.kind,
              bundleFiles,
              excludedFromSync,
              graph.notebookRule,
            )),
        resourceId: pipeline.id,
        yamlPath: `${pipeline.id}.${ref.yamlPath}`,
        fixHint:
          ref.kind === "glob"
            ? "Add the pipeline source files, or update the glob include path in the pipeline's libraries."
            : "Create the file or update the path in the pipeline's libraries.",
        ...issueLocation(ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
      });
    }
  }

  issues.push(...settingVariableIssues(graph, parsedBundle, bundleRoot, unresolvedVariables));

  // With a target the CLI has already replaced ${bundle.name}, so the preview gives the written root_path.
  const writtenBundle = targetName ? preview : parsedBundle;
  const emptyNameIssues = writtenBundle ? emptyBundleNameInRootPathIssues(writtenBundle, bundleRoot, targetName ?? undefined) : [];

  const resourcePaths = resourcePathIssues(graph);
  for (const { id, resourceId } of resourcePaths) {
    const node = resourceId === undefined ? undefined : nodeWithId(graph, resourceId);
    const local = node && resourcePath(node)?.resolvedPath;
    if (local) ownPathMistakes.add(local, id);
  }

  issues.push(...settingPathIssues(graph, targetName));

  // Errors of the CLI left out below, with the findings that say them.
  const leftOut: { error: InspectorIssue; saidBy: readonly string[] }[] = [];
  for (const [issueIndex, issue] of validationIssues.entries()) {
    for (const [diagnosticIndex, diagnostic] of (
      issue.diagnostics ?? []
    ).entries()) {
      if (issue.code === "AUTH_NOT_CONFIGURED" && isAuthDiagnostic(diagnostic)) continue;
      const saidBy: string[] = [];
      // With a real target the CLI stops at the first wrong path. The finding for the same file
      // already says so, with its line and fix (#777, #1420).
      saidBy.push(...cliPathMistake(diagnostic.message ?? "", bundleRoot).flatMap((file) => ownPathMistakes.of(file)));
      // From CLI v1.33.0 it names a key resource_key_has_dot already names, with a new name for it (#577).
      const rejectedKey = rejectedResourceKey(diagnostic.message ?? "");
      if (rejectedKey !== undefined) saidBy.push(...(graph.resourceKeyFindings ?? []).filter((finding) => finding.key === rejectedKey).map(resourceKeyFindingId));
      // The CLI stops at the first unresolved variable and names no line; unresolved_variable has it (#229).
      const rejected = rejectedVariable(diagnostic.message ?? "");
      if (rejected !== undefined) saidBy.push(...unresolvedVariables.of(rejected));
      // It only says the name is not set; empty_bundle_name_in_root_path says what that does, and where (#1210).
      if (emptyNameIssues.length > 0 && diagnostic.yamlPath === "bundle" && diagnostic.message === 'required field "name" is not set') saidBy.push(...emptyNameIssues.map(({ id }) => id));
      const normalized = validationDiagnosticIssue(issue, diagnostic);
      const resourceId = resourceIdFromYamlPath(diagnostic.yamlPath);
      const found: InspectorIssue = {
        id: `validation:${issueIndex}:${diagnosticIndex}`,
        severity: diagnostic.severity ?? "warning",
        ...normalized,
        ...(diagnostic.yamlPath ? { yamlPath: diagnostic.yamlPath } : {}),
        ...(resourceId ? { resourceId } : {}),
        ...issueLocation(
          validationFile(bundleRoot, diagnostic),
          diagnostic.line,
          diagnostic.column,
        ),
      };
      if (saidBy.length === 0) issues.push(found);
      // With a target this error is why validate failed, so a comment on our finding must not hide it (#1499).
      else if (targetName && found.severity === "error") leftOut.push({ error: found, saidBy });
    }
  }

  issues.push(...secretScopeNameIssues(graph));
  issues.push(...pipelineSelectionIssues(graph, parsedBundle));
  issues.push(...continuousPipelineTaskIssues(graph, parsedBundle, targetName));
  issues.push(...pipelineSettingIssues(graph, parsedBundle, bundleRoot));
  // An older CLI doesn't know `parameters` there: it says so and drops them, so no value is seen (#1341).
  const parametersDropped = validationIssues.some((issue) => issue.diagnostics?.some(({ message, yamlPath }) =>
    /^unknown field: parameters$/i.test(message) && /^resources\.pipelines\.|\.pipeline_task$/.test(yamlPath ?? "")));
  if (!parametersDropped) issues.push(...pipelineParameterIssues(graph, parsedBundle, bundleRoot));
  for (const pipeline of graph.nodes) {
    if (!pipeline.pipelineLocalImports) continue;
    const owner = { resourceId: pipeline.id, yamlPath: `${pipeline.id}.libraries` };
    const found = pipeline.pipelineLocalImports.flatMap((imports) => importUploadIssues(owner, imports, syncExclusionOf, bundleRoot));
    // One finding per module, at the first source that imports it.
    issues.push(...found.filter((issue, index) => found.findIndex((other) => other.id === issue.id) === index));
  }
  issues.push(...alertColumnIssues(graph));
  issues.push(...alertEmptyResultIssues(graph.alertEmptyResultFindings ?? []));
  issues.push(...lakebaseEndpointIssues(graph.lakebaseEndpointFindings ?? []));
  issues.push(...resourceNameIssues(graph.resourceNameFindings ?? []));
  issues.push(...appResourceNameIssues(graph.appResourceNameFindings ?? []));
  issues.push(...resourcePaths);
  issues.push(...passedParameterIssues(graph, parsedBundle));
  issues.push(...taskValueIssues(graph));
  issues.push(...includeIssues(parsedBundle, bundleRoot));
  issues.push(...jobStructureIssues(graph));
  issues.push(...runtimeSupportIssues(graph));
  // The preview never reports it. Validate with a target does from CLI v1.33.0, and its line for
  // the same key is left out above; before that only deploy fails (#511).
  issues.push(...resourceKeyIssues(graph, bundleRoot));
  issues.push(...rejectedSettingIssues(graph.rejectedSettings ?? []));
  for (const { name, location, missingBuild, targetNames } of graph.wheelArtifactChecks ?? []) {
    if (!missingBuild) continue;
    issues.push({
      id: `wheel-artifact-without-build:${name}`,
      kind: "wheel_artifact_without_build",
      severity: "error",
      title: `Wheel artifact "${name}" needs a build command. Its project has pyproject.toml and no setup.py.`,
      ...(targetNames ? { detail: `Applies to ${targetNames.length === 1 ? "target" : "targets"} ${targetNames.map((target) => JSON.stringify(target)).join(", ")}.` } : {}),
      fixHint: "Add a build command for this project, such as uv build --wheel. Deploy defaults to python setup.py bdist_wheel.",
      ...issueLocation(location.file, location.line, location.column),
    });
  }
  // The files deploy uploads are the same with or without a target.
  if (syncRulesApply) {
    issues.push(...workspacePathClashIssues(bundleRoot, bundleFiles().files, (file) => !excludedFromSync(file), graph.notebookRule));
  }
  // With a target the CLI reports it itself.
  if (!targetName) issues.push(...missingBundleNameIssues(parsedBundle, bundleRoot));
  issues.push(...emptyNameIssues);
  // With a target the CLI reports its own "cycle detected" error.
  if (!targetName) issues.push(...variableLoopIssues(parsedBundle, graph.variableSources ?? {}));
  // With a target the CLI has renamed the schemas, so the preview gives the written names.
  const renamedSchemas = !targetName
    ? schemasRenamedBySomeTarget(parsedBundle)
    : preview ? schemasRenamedByTarget(parsedBundle, preview, targetName) : undefined;
  if (renamedSchemas) issues.push(...schemaRenameIssues(graph, parsedBundle, renamedSchemas, tasks));
  // With a target the CLI runs these checks itself and reports its own errors (#389).
  if (!targetName) issues.push(...targetCheckIssues(graph, bundleRoot));

  issues.push(...missingResourceIssues(graph));

  addUnfilledReferences(issues, graph);

  // Names in findings come from the bundle: a hidden direction character must not make one
  // read as another wherever the finding is shown. Quick-fix edits keep the real text.
  const visible = (issue: InspectorIssue): InspectorIssue => ({
    ...issue,
    title: withVisibleDirectionControls(issue.title),
    ...(issue.detail !== undefined ? { detail: withVisibleDirectionControls(issue.detail) } : {}),
    ...(issue.fixHint !== undefined ? { fixHint: withVisibleDirectionControls(issue.fixHint) } : {}),
  });
  const cliErrors = new Map(leftOut.flatMap(({ error, saidBy }) => {
    const cliError = visible(error);
    return saidBy.map((id) => [id, cliError] as const);
  }));
  return issues.map((issue) => {
    const cliError = cliErrors.get(issue.id);
    return { ...visible(issue), ...(cliError ? { cliError } : {}) };
  });
}

/** The ids of the findings about one thing, such as a path or a variable. */
class FindingIds {
  private readonly ids = new Map<string, string[]>();
  add(about: string, id: string): void {
    this.ids.set(about, [...(this.ids.get(about) ?? []), id]);
  }
  has(about: string): boolean {
    return this.ids.has(about);
  }
  of(about: string): readonly string[] {
    return this.ids.get(about) ?? [];
  }
  names(): string[] {
    return [...this.ids.keys()];
  }
}

/** References to a resource the bundle doesn't have (#1431). See missingResources.ts. */
function missingResourceIssues(graph: BundleGraph): InspectorIssue[] {
  return (graph.missingResourceReferences ?? []).map(({ reference, names, suggestion, yamlPath, resourceId, taskId, targets, location, fromVariable }) => {
    const task = taskId !== undefined ? graph.nodes.find(({ id }) => id === taskId) : undefined;
    const where = targets.length === 0 ? "this bundle doesn't have" : `that target${targets.length === 1 ? "" : "s"} ${targets.map((target) => `"${target}"`).join(" and ")} ${targets.length === 1 ? "doesn't" : "don't"} have`;
    // A type that doesn't exist, such as `resources.pipeline`, can't be added.
    const wrongType = suggestion !== undefined && !suggestion.startsWith(`\${${names.split(".", 2).join(".")}.`);
    const inVariable = fromVariable ? " in the variable's value" : "";
    return {
      id: `missing-resource:${yamlPath}:${reference}`,
      severity: "error",
      kind: "resource_reference_not_found",
      title: `${reference} names a resource ${where}, so deploy may fail.${suggestion ? ` Did you mean ${suggestion}?` : ""}`,
      fixHint: `${wrongType ? `Change it to ${suggestion}${inVariable}.` : `${suggestion ? `Change it to ${suggestion}${inVariable} if you meant that one` : `Use a resource the bundle has${inVariable}`}, or add ${names} to the bundle.`} Deploy stops because it "is not defined in the bundle configuration".`,
      ...(suggestion && !fromVariable ? { fix: replacementFix(reference, suggestion) } : {}),
      ...(task ? { taskId: task.id, taskName: task.displayName } : { resourceId }),
      yamlPath,
      ...issueLocation(location.file, location.line, location.column),
    };
  });
}

/**
 * Bundle values in brackets the CLI doesn't fill in (#1296). When a finding already quotes that text
 * on its line, such as a file that isn't there, it gets this fix, so one mistake is listed once.
 */
function addUnfilledReferences(issues: InspectorIssue[], graph: BundleGraph): void {
  for (const { reference, corrected, rename, yamlPath, resourceId, taskId, location } of graph.unfilledReferences ?? []) {
    const how = {
      fixHint: `Write ${corrected} instead. The Databricks CLI fills in only \${...}, with no spaces inside, and leaves ${reference} as text.`,
      fix: replacementFix(rename.from, rename.to),
    };
    const place = issueLocation(location.file, location.line, location.column);
    const here = issues.filter(({ file, line, column }) => file === place.file && line === place.line && (column ?? place.column) === place.column);
    // Without a column, only the whole value tells which setting on the line it is.
    const same = here.filter(({ severity, title, detail, column }) => severity !== "info" && `${title} ${detail ?? ""}`.includes(column === undefined ? rename.from : reference));
    if (same.length > 0) {
      for (const issue of same) if (!issue.fix) Object.assign(issue, how, place);
      continue;
    }
    // Picking a target doesn't fill it in either, so "not checked" would send people the wrong way.
    for (const issue of here) if (issue.kind === "path_not_checked") issues.splice(issues.indexOf(issue), 1);
    const task = taskId !== undefined ? graph.nodes.find(({ id }) => id === taskId) : undefined;
    issues.push({
      id: `unfilled-reference:${yamlPath}`,
      severity: "warning",
      kind: "bundle_reference_not_filled_in",
      title: `${reference} may stay as text, so this setting may get the wrong value.`,
      ...(task ? { taskId: task.id, taskName: task.displayName } : resourceId ? { resourceId } : {}),
      yamlPath,
      ...how,
      ...place,
    });
  }
}

function hasSyncAffectedLocalCheck(
  graph: BundleGraph,
  tasks: BundleGraphNode[],
  bundleRoot: string,
  bundleFiles: () => FileList,
): boolean {
  for (const task of tasks) {
    if (parentJobHasGitSource(graph, task)) continue;
    const taskData = task.taskData;
    if (!taskData) continue;
    const checkedTaskData = taskData.nestedTask ? [taskData, taskData.nestedTask] : [taskData];
    for (const data of checkedTaskData) {
      for (const ref of data.fileReferences) {
        if (ref.source === "GIT" || usesVariable(ref.path) || ref.resolvedPath === undefined) continue;
        if (ref.referenceType !== "directory" && ref.referenceType !== "dbt_project") return true;
      }
    }
  }
  for (const node of graph.nodes) {
    for (const ref of node.pipelineLibraries ?? []) {
      if (!usesVariable(ref.path) && (ref.resolvedPath !== undefined || ref.checked)) return true;
    }
    if (node.nodeType === "job" && Array.isArray(node.data?.environments)) {
      for (const environment of node.data.environments) {
        const spec = (environment as { spec?: { project_environment?: unknown; dependencies?: unknown } } | null)?.spec;
        if (typeof spec?.project_environment === "string" && !/(?:^|[^$])\$\{/.test(spec.project_environment)) return true;
        if (
          Array.isArray(spec?.dependencies) &&
          spec.dependencies.some(
            (dependency) =>
              typeof dependency === "string" &&
              !/(?:^|[^$])\$\{/.test(dependency) &&
              Boolean(requirementsFile(dependency)),
          )
        ) {
          return true;
        }
      }
    }
  }
  return findWorkspacePathClashes(bundleRoot, bundleFiles().files, () => true, graph.notebookRule ?? "contains").length > 0;
}

function syncPathsIncompleteIssue(
  limitation: UploadSyncLimitation,
  bundleRoot: string,
  location?: { file: string; line?: number },
): InspectorIssue {
  const copy: Record<UploadSyncLimitation, { title: string; fixHint: string }> = {
    outside_bundle_root: {
      title: "Not checked: upload and sync rules aren't checked because sync.paths includes paths outside the bundle root.",
      fixHint:
        "The inspector only checks .gitignore, sync.include, sync.exclude and workspace path clashes when deploy uploads from the bundle root. Check the deployed files separately or remove paths outside the bundle root from sync.paths.",
    },
    unresolved_paths: {
      title: "Not checked: upload and sync rules aren't checked because sync.paths uses an unresolved variable.",
      fixHint:
        "Pick a target or resolve the variable in sync.paths so the inspector knows which root deploy uploads from.",
    },
    unresolved_include: {
      title: "Not checked: upload and sync rules aren't checked because sync.include uses a variable.",
      fixHint: "Pick a target so the inspector knows which files deploy uploads.",
    },
    unresolved_exclude: {
      title: "Not checked: upload and sync rules aren't checked because sync.exclude uses a variable.",
      fixHint: "Pick a target so the inspector knows which files deploy uploads.",
    },
  };
  const bundleEntryFile = location?.file ? undefined : readIncludeEntries(bundleRoot).file;
  const file = location?.file ?? (bundleEntryFile ? path.join(bundleRoot, bundleEntryFile) : undefined);
  return {
    id: "check-incomplete:sync-paths",
    severity: "info",
    kind: "check_incomplete",
    ...copy[limitation],
    yamlPath: `sync.${syncListOf(limitation)}`,
    ...issueLocation(file, location?.line),
  };
}

/**
 * Files deploy can't both upload, as they get the same workspace path (#370). See
 * workspacePathClashes.ts for the CLI's rule and the cases checked on a workspace.
 */
export function workspacePathClashIssues(
  bundleRoot: string,
  files: readonly string[],
  uploaded: (file: string) => boolean,
  rule: NotebookHeaderRule = "contains",
): InspectorIssue[] {
  const quoted = (name: string) => `"${name}"`;
  return findWorkspacePathClashes(bundleRoot, files, uploaded, rule).map((clash) =>
    clash.kind === "files"
      ? {
          id: `workspace-path:${clash.workspacePath}`,
          severity: "error",
          kind: "same_workspace_path",
          title: `${clash.files.map(quoted).join(" and ")} both deploy to ${quoted(clash.workspacePath)}, so bundle deploy may fail.`,
          fixHint:
            'Rename or remove one of them, or leave one out with sync.exclude. Notebooks lose their file extension when deployed, so these files get one workspace path, and the Databricks CLI stops with "point to the same remote file location".',
          ...issueLocation(path.join(bundleRoot, clash.files[0]!), 1),
        }
      : {
          id: `workspace-path:${clash.workspacePath}`,
          severity: "error",
          kind: "same_workspace_path",
          title: `Notebook ${quoted(clash.notebook)} deploys to ${quoted(clash.workspacePath)}, which is also a folder, so bundle deploy may fail.`,
          fixHint:
            'Rename the notebook or the folder. Notebooks lose their file extension when deployed, so this notebook would take the folder\'s place, and the upload fails with "type mismatch".',
          ...issueLocation(path.join(bundleRoot, clash.notebook), 1),
        },
  );
}

/** Task graph, duplicate key (#135), environment (#418) and job setting (#237) mistakes in jobs. */
/** The checks the CLI skips in the structural preview because no target is picked (#389). See targetChecks.ts. */
function targetCheckIssues(graph: BundleGraph, bundleRoot: string): InspectorIssue[] {
  const findings = graph.targetCheckFindings ?? [];
  // A key reached through a YAML merge has no line: the finding goes on databricks.yml.
  const bundleFile = findings.some((finding) => !finding.location)
    ? path.join(bundleRoot, readIncludeEntries(bundleRoot).file ?? "databricks.yml")
    : undefined;
  return findings.map((finding) => {
    const { file = bundleFile, line, column } = finding.location ?? {};
    return {
      id: `target-check:${finding.kind}:${finding.yamlPath}:${finding.title}`,
      severity: finding.severity,
      kind: finding.kind,
      title: finding.title,
      fixHint: finding.fixHint,
      yamlPath: finding.yamlPath,
      ...(finding.resourceId ? { resourceId: finding.resourceId } : {}),
      ...issueLocation(file, line, column),
    };
  });
}

/** What an unresolved variable's finding says, in a task or in any other setting. */
function unresolvedVariableText(
  parsedBundle: ParsedBundleConfig,
  variable: string,
  missing: string | undefined,
): { detail: string; fixHint: string } {
  if (missing) {
    return {
      detail: `${variable} (its value uses ${missing}, which has no value)`,
      fixHint: `Give the variable ${missing} a value in the bundle, or change the value of ${variable} so it doesn't use it.`,
    };
  }
  const suggestion = suggestReference(parsedBundle, variable);
  return {
    detail: variable,
    fixHint: suggestion
      ? `Change it to \${var.${suggestion}} if you meant that one, or define the variable in the bundle.`
      : "Define the variable in the bundle or replace the reference.",
  };
}

/** What the finding says about a variable that a target sets and the bundle doesn't declare. */
function undeclaredVariableText(parsedBundle: ParsedBundleConfig, variable: string): { detail: string; fixHint: string } {
  const suggestion = suggestReference(parsedBundle, variable);
  return {
    detail: `${variable} is given a value but isn't defined`,
    fixHint: suggestion
      ? `Rename it to ${suggestion} if you meant that one, or define ${variable} under the bundle's own variables.`
      : `Define ${variable} under the bundle's own variables, or remove it from the target.`,
  };
}

/**
 * Variable references outside tasks that name no declared variable (#229), a reference with no
 * name at all (#1163), and a target's value for a variable that isn't declared (#1336).
 *
 * @param reported The variables a task's finding already names. The ones listed here are added.
 */
function settingVariableIssues(
  graph: BundleGraph,
  parsedBundle: ParsedBundleConfig,
  bundleRoot: string,
  reported: FindingIds,
): InspectorIssue[] {
  const idOf = ({ yamlPath, variable }: UnresolvedSettingVariable) => `unresolved-var:${yamlPath}:${variable}`;
  const all = graph.unresolvedSettingVariables ?? [];
  const used = all.filter((found) => !found.inVariable || found.variable === "");
  for (const found of used) reported.add(found.missing ?? found.variable, idOf(found));
  // A variable's own value or description is listed only when nothing that uses it is, so one
  // mistake is listed once. One that only passes another variable's mistake on is left out.
  const isReported = ({ variable, assigned }: UnresolvedSettingVariable) =>
    reported.has(variable) || (assigned === true && reported.names().some((reference) => splitVariableReference(reference).name === variable));
  const definitions = all.filter((found) => found.inVariable && found.variable !== "" && !found.missing && !isReported(found));
  for (const found of definitions) reported.add(found.variable, idOf(found));
  const findings = [...used, ...definitions];
  // A setting reached through an alias has no line: the finding goes on databricks.yml.
  const bundleFile = findings.some((finding) => !finding.location)
    ? path.join(bundleRoot, readIncludeEntries(bundleRoot).file ?? "databricks.yml")
    : undefined;
  return findings.map((found) => {
    const { variable, missing, assigned, yamlPath, resourceId, targets, location } = found;
    const { file = bundleFile, line, column } = location ?? {};
    const { detail, fixHint } = assigned
      ? undeclaredVariableText(parsedBundle, variable)
      : variable
      ? unresolvedVariableText(parsedBundle, variable, missing)
      : {
          detail: "${var} names no variable",
          fixHint: "Add the variable's name, as in ${var.catalog}. To keep the text as written, use $${var} (Databricks CLI v1.15.0 or later).",
        };
    const where = targets.length > 0
      ? ` (${targets.length === 1 ? "target" : "targets"} ${targets.map((target) => `"${target}"`).join(", ")})`
      : "";
    return {
      id: idOf(found),
      severity: "error",
      kind: "unresolved_variable",
      title: "Unresolved variable",
      detail: `${detail}${where}`,
      ...(resourceId ? { resourceId } : {}),
      yamlPath,
      fixHint,
      ...issueLocation(file, line, column),
    };
  });
}

const resourceKeyFindingId = ({ group, key }: { group: string; key: string }): string => `resource-key:resources.${group}.${key}`;

/** Resource keys with a dot, which deploy doesn't accept (#511). */
function resourceKeyIssues(graph: BundleGraph, bundleRoot: string): InspectorIssue[] {
  const findings = graph.resourceKeyFindings ?? [];
  // A key reached through a YAML merge has no line: the finding goes on databricks.yml.
  const bundleFile = findings.some((finding) => !finding.location)
    ? path.join(bundleRoot, readIncludeEntries(bundleRoot).file ?? "databricks.yml")
    : undefined;
  return findings.map((finding) => {
    const { file = bundleFile, line, column } = finding.location ?? {};
    const resourceId = `resources.${finding.group}.${finding.key}`;
    return {
      id: resourceKeyFindingId(finding),
      severity: "error",
      kind: "resource_key_has_dot",
      title: finding.title,
      fixHint: finding.fixHint,
      yamlPath: resourceId,
      resourceId,
      ...issueLocation(file, line, column),
    };
  });
}

/** Clusters on a Databricks Runtime near or past end of support (issue 485). */
function runtimeSupportIssues(graph: BundleGraph): InspectorIssue[] {
  return (graph.runtimeSupportFindings ?? []).map((finding) => {
    const { file, line, column } = finding.location ?? {};
    return {
      id: `runtime-support:${finding.resourceId}:${finding.subject}`,
      severity: finding.severity,
      kind: "runtime_end_of_support",
      title: finding.title,
      ...(finding.taskKey
        ? { taskId: `${finding.resourceId}.tasks.${finding.taskKey}`, taskName: finding.taskKey }
        : { resourceId: finding.resourceId }),
      fixHint: finding.fixHint,
      ...issueLocation(file, line, column),
    };
  });
}

/** The file or folder each setting names, for the settings no other check looks at. See settingPaths.ts. */
function settingPathIssues(graph: BundleGraph, targetName: string | null | undefined): InspectorIssue[] {
  return (graph.settingPathFindings ?? []).map((finding): InspectorIssue => {
    const { problem, expects, resourceId, setting, taskKey } = finding;
    const where = {
      ...(taskKey === undefined ? { resourceId } : { taskId: `${resourceId}.tasks.${taskKey}`, taskName: taskKey }),
      yamlPath: `${resourceId}.${setting}`,
      ...issueLocation(finding.file, finding.line, finding.column),
    };
    if (problem === "not_checked") return { id: `path-not-checked:${resourceId}:${setting}`, ...pathNotCheckedIssue(finding.path, targetName), ...where };
    // `dependencies[0]` is known by its list's name.
    const field = setting.replace(/(\[\d+\])+$/, "").split(".").at(-1)!;
    if (expects === "library") {
      return {
        id: `missing-library:${resourceId}:${setting}`,
        severity: "error",
        kind: "missing_library",
        title: problem === "wrong_kind" ? "Local library path must name a file" : "Missing local library",
        detail: problem === "wrong_kind" ? `${finding.path} (contains a path that is not a regular file)` : finding.glob ? `${finding.path} (no file matches)` : finding.path,
        fixHint: `Create the local library artifact or update ${field}.${wheelBuildHint(finding.path, graph.buildOutputs)}`,
        ...where,
      };
    }
    const noun = expects === "folder" ? "folder" : "file";
    return {
      id: `missing-file:${resourceId}:${setting}`,
      severity: "error",
      kind: "missing_file",
      title: problem === "wrong_kind" ? `Not a ${noun}` : `${noun === "folder" ? "Folder" : "File"} not found`,
      detail: finding.path,
      fixHint: `Create the ${noun} or update ${field}.`,
      ...where,
    };
  });
}

function jobStructureIssues(graph: BundleGraph): InspectorIssue[] {
  return (graph.jobStructureFindings ?? []).map((finding) => {
    const jobId = `resources.jobs.${finding.jobKey}`;
    const { file, line, column } = finding.location ?? {};
    return {
      id: `job-structure:${finding.kind}:${jobId}:${finding.taskKey ?? ""}:${finding.subject}:${file ?? ""}:${line ?? ""}:${column ?? ""}`,
      // Deploy rejects these, or the run fails; duplicates deploy, merged into one.
      severity:
        finding.kind === "environments_not_checked" || finding.kind === "run_job_parameter_not_declared"
          ? "info"
          : finding.kind === "duplicate_task_key" ||
              // Both tasks deploy and run (#797).
              finding.kind === "task_key_case_mismatch" ||
              finding.kind === "duplicate_job_parameter" ||
              finding.kind === "excluded_from_sync" ||
              // Only for a path from ${workspace.file_path}: another one stops validate (#1520).
              finding.kind === "missing_file" ||
              // The job runs, on other compute than written (#752).
              finding.kind === "cluster_setting_dropped" ||
              // It deploys and the run succeeds, but the task never runs (#918).
              finding.kind === "depends_on_both_outcomes" ||
              finding.kind === "multiple_trigger_types" ||
              // The task runs with the reference's text instead of its value (#1124).
              finding.kind === "reference_needs_backticks" ||
              finding.kind === "date_arithmetic_passed_as_text" ||
              // A value passed when the job is run replaces the default (#919).
              finding.kind === "condition_default_not_number" ||
              // Deploys and runs, comparing against "" (#916).
              finding.kind === "condition_operand_missing"
            ? "warning"
            : "error",
      kind: finding.kind,
      title: finding.kind === "environments_not_checked" ? `${finding.title} ${PICK_TARGET_IN_GRAPH}` : finding.title,
      ...(finding.taskKey
        ? { taskId: `${jobId}.tasks.${finding.taskKey}`, taskName: finding.taskKey }
        : { resourceId: jobId }),
      fixHint: finding.fixHint,
      ...(finding.dependency ? { dependency: finding.dependency } : {}),
      ...issueLocation(file, line, column),
    };
  });
}

/** What the CLI does with `**` and `{a,b}` in `include`, which its documentation does not say. */
function includeCaveat(entry: string): string | undefined {
  if (entry.includes("**")) {
    return 'Use one entry per folder level. The CLI treats "**" like "*": it matches exactly one folder level, not every level.';
  }
  if (entry.includes("{")) {
    return 'Use one entry per pattern. The CLI does not support "{a,b}" in include.';
  }
  return undefined;
}

/** The include entry an entry matching nothing was most likely meant to be, if one matches files. */
function suggestInclude(bundleRoot: string, entry: string): string | undefined {
  const swapped = entry.replace(/\.(yml|yaml)$/, (_, extension: string) => (extension === "yml" ? ".yaml" : ".yml"));
  if (swapped !== entry && (globSync(bundleRoot, swapped)?.length ?? 0) > 0) return swapped;

  // A misspelled folder name, e.g. `resource/*.yml` for `resources/*.yml`.
  const segments = entry.split("/");
  let folder = "";
  for (const [index, segment] of segments.entries()) {
    if (hasGlobCharacters(segment)) return undefined;
    if (existsSync(path.join(bundleRoot, folder, segment))) {
      folder = path.posix.join(folder, segment);
      continue;
    }
    let folders: string[];
    try {
      folders = readdirSync(path.join(bundleRoot, folder), { withFileTypes: true })
        .filter((child) => child.isDirectory() && !child.name.startsWith("."))
        .map((child) => child.name);
    } catch {
      return undefined;
    }
    const closest = closestName(segment, folders);
    if (!closest) return undefined;
    const fixed = [...segments.slice(0, index), closest, ...segments.slice(index + 1)].join("/");
    return (globSync(bundleRoot, fixed)?.length ?? 0) > 0 ? fixed : undefined;
  }
  return undefined;
}

/**
 * Warns about two silent `include` mistakes. The CLI loads only `databricks.yml` and the
 * files `include` selects, and says nothing when a pattern selects nothing or when a
 * file that defines resources is left out, so the bundle just has fewer resources.
 *
 * "Left out" is judged from the CLI's own expanded `include` list, not by matching
 * patterns again. That list is the CLI's answer, so when it still holds patterns (not
 * the CLI's output) nothing is said.
 */
export function includeIssues(parsedBundle: ParsedBundleConfig, bundleRoot: string): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  const { file: bundleFile, text: bundleText, entries } = readIncludeEntries(bundleRoot);
  const bundleFilePath = path.join(bundleRoot, bundleFile ?? "databricks.yml");
  // Files a suggested include fix would load: that finding already covers them.
  const coveredBySuggestion = new Set<string>();

  for (const { entry, line } of entries) {
    // An entry without wildcards that matches nothing is already an error from the CLI.
    if (!hasGlobCharacters(entry) || path.isAbsolute(entry)) continue;
    const matches = globSync(bundleRoot, entry);
    if (matches === undefined || matches.length > 0) continue;

    // Without a likely fix this is usually a template default that matches nothing yet,
    // such as `resources/*.yml` in a bundle whose resources are written in Python.
    const suggestion = suggestInclude(bundleRoot, entry);
    if (!suggestion) continue;
    for (const file of globSync(bundleRoot, suggestion) ?? []) coveredBySuggestion.add(file);

    issues.push({
      id: `include:matches-nothing:${entry}`,
      severity: "warning",
      kind: "include_matches_nothing",
      title: `No files match the include pattern "${entry}", so nothing from it is loaded. Did you mean "${suggestion}"?`,
      fixHint:
        includeCaveat(entry) ??
        "Check the folder name and the file extension (.yml or .yaml) in the include entry in databricks.yml.",
      file: bundleFilePath,
      ...(line ? { line, ...includeEntryFix(bundleText, line, entry, suggestion) } : {}),
    });
  }

  // Without an include entry the CLI output has no include list at all. It has none either
  // when every entry matches nothing, such as `resources/*.yml` with the only resource file
  // in `resources/jobs/`: then nothing is loaded.
  const supplied = parsedBundle.include;
  const loaded = supplied?.some((entry) => !hasGlobCharacters(entry))
    ? rootIncludedFiles(bundleRoot, supplied)
    : supplied?.length === 0 || entries.every(({ entry }) => globSync(bundleRoot, entry)?.length === 0) ? [] : undefined;
  if (loaded && !loaded.some(hasGlobCharacters)) {
    const caveat = entries.map(({ entry }) => includeCaveat(entry)).find(Boolean);
    for (const { file, line } of findUnloadedResourceFiles(bundleRoot, loaded, bundleText)) {
      if (coveredBySuggestion.has(file)) continue;
      issues.push({
        id: `include:not-included:${file}`,
        severity: "warning",
        kind: "resource_not_included",
        title: `"${file}" defines resources, but no include entry loads it, so they won't be deployed.`,
        fixHint:
          "Add a pattern that covers this file to include in databricks.yml, or remove the file if it is unused." +
          (caveat ? ` ${caveat}` : ""),
        file: path.join(bundleRoot, file),
        line,
      });
    }
  }

  return issues;
}

const setText = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * Reports targets that `bundle deploy` rejects for having no bundle name (#340). The CLI
 * needs the name for a target's default deploy folder, `.bundle/<name>/<target>`, and stops
 * with "bundle name not defined" when neither is set. With `workspace.root_path` it only
 * warns and deploys. The structural preview shows neither, so the inspector says it here.
 * A target can set its own `bundle.name` and `workspace.root_path`. With no targets the CLI
 * adds one called `default`, so the bundle's own settings decide.
 */
export function missingBundleNameIssues(parsedBundle: ParsedBundleConfig, bundleRoot: string): InspectorIssue[] {
  const ownRootPath = (parsedBundle.workspace as { root_path?: unknown } | undefined)?.root_path;
  const targets = Object.entries(parsedBundle.targets ?? {});
  const candidates: ReadonlyArray<readonly [string, TargetConfig | null]> = targets.length ? targets : [["default", {}]];
  const failing = candidates
    .filter(([, target]) => {
      // The preview preserves an empty YAML target as null. An explicit empty
      // name overrides the base name; an omitted name inherits it.
      const bundle = target?.bundle as { name?: unknown } | undefined;
      const workspace = target?.workspace as { root_path?: unknown } | undefined;
      return !setText(bundle?.name ?? parsedBundle.bundle.name) && !setText(workspace?.root_path ?? ownRootPath);
    })
    .map(([name]) => name);
  if (failing.length === 0) return [];

  const { file: bundleFile, text } = readIncludeEntries(bundleRoot);
  const bundleLine = (text ?? "").split("\n").findIndex((line) => /^bundle\s*:/.test(line));
  const named = failing.map((name) => `"${name}"`).join(", ");
  const every = targets.length === 0 || failing.length === targets.length;
  return [
    {
      id: `bundle:missing-name:${failing.join(",")}`,
      severity: "error",
      kind: "missing_bundle_name",
      title: every
        ? 'The bundle has no name, so "databricks bundle deploy" fails. The Databricks CLI needs bundle: name: to make the deploy folder.'
        : `The bundle has no name, so "databricks bundle deploy" fails for ${failing.length === 1 ? "target" : "targets"} ${named}. The Databricks CLI needs bundle: name: to make the deploy folder.`,
      fixHint: "Add a name under bundle: in databricks.yml, for example bundle: name: my_bundle.",
      file: path.join(bundleRoot, bundleFile ?? "databricks.yml"),
      ...(bundleLine >= 0 ? { line: bundleLine + 1 } : {}),
    },
  ];
}

/**
 * Variable values that refer to each other in a loop (#228). The structural preview never
 * resolves variables, so without this the loop shows only once a target is picked. One
 * finding per variable in the loop, at the line its value comes from, as task loops have.
 * See variableLoops.ts for what the CLI does with each kind of loop.
 */
export function variableLoopIssues(
  parsedBundle: ParsedBundleConfig,
  sources: Record<string, VariableSources>,
): InspectorIssue[] {
  return findVariableLoops(parsedBundle).flatMap((loop) => {
    const chain = loop.path.join(" → ");
    const named = loop.targets.map((name) => `"${name}"`).join(", ");
    const where = loop.everyTarget
      ? "every target"
      : `${loop.targets.length === 1 ? "target" : "targets"} ${named}`;
    const title = loop.complex
      ? `Variables refer to each other in a loop through a complex value: ${chain}.`
      : `Variables refer to each other in a loop: ${chain}.`;
    const fixHint = loop.complex
      ? `Give one of them a value that doesn't refer back. The Databricks CLI stops resolving them after 11 rounds and warns "Variables references are too deep", so \${var...} text may stay in the deployed values, on ${where}.`
      : `Give one of them a value that doesn't refer back. The Databricks CLI can't resolve them, so validate and deploy fail on ${where} with "cycle detected in field resolution". A BUNDLE_VAR_ environment variable or --var could also set one, which the inspector doesn't see.`;
    return loop.variables.map((name) => {
      const override = loop.overrideTarget[name];
      const location = override ? own(own(sources, name)?.targets, override) : own(sources, name)?.definition;
      return {
        id: `variable-loop:${chain}:${JSON.stringify(loop.overrideTarget)}:${name}`,
        severity: loop.complex ? ("warning" as const) : ("error" as const),
        kind: "variable_reference_loop" as const,
        title,
        detail: name,
        yamlPath: override ? `targets.${override}.variables.${name}` : `variables.${name}`,
        fixHint,
        ...issueLocation(location?.file, location?.line, location?.column),
      };
    });
  });
}

/**
 * Warns where `workspace.root_path` uses `${bundle.name}` and the bundle has no name (#341).
 * The CLI makes that part empty, `.bundle//dev`, which the workspace stores as `.bundle/dev`,
 * so every nameless bundle with the same root_path deploys to one folder. A second deploy
 * there deleted the first bundle's job and exited 0. With `name: ""` the CLI prints nothing.
 *
 * @param parsedBundle The structural preview's output: names and paths as written.
 * @param pickedTarget Only this target, when one is picked.
 */
export function emptyBundleNameInRootPathIssues(
  parsedBundle: ParsedBundleConfig,
  bundleRoot: string,
  pickedTarget?: string,
): InspectorIssue[] {
  const ownRootPath = (parsedBundle.workspace as { root_path?: unknown } | undefined)?.root_path;
  const targets = Object.entries(parsedBundle.targets ?? {});
  const folders = new Map<string, string>();
  for (const [targetName, target] of targets.length ? targets : [["default", {}] as const]) {
    if (pickedTarget !== undefined && targetName !== pickedTarget) continue;
    const bundle = (target as { bundle?: { name?: unknown } } | null)?.bundle;
    const workspace = (target as { workspace?: { root_path?: unknown } } | null)?.workspace;
    const rootPath = workspace?.root_path ?? ownRootPath;
    if (setText(bundle?.name ?? parsedBundle.bundle.name) || typeof rootPath !== "string" || !rootPath.includes("${bundle.name}")) continue;
    const parts = rootPath.replaceAll("${bundle.name}", "").replaceAll("${bundle.target}", targetName).split("/");
    const empty = parts.findIndex((part, index) => index > 1 && part === "");
    const folder = empty > 0 ? parts.slice(empty - 1).join("/") : parts.join("/");
    folders.set(folder, targetName);
  }
  if (folders.size === 0) return [];

  const { file: bundleFile, text } = readIncludeEntries(bundleRoot);
  const rootPathLine = (text ?? "")
    .split("\n")
    .findIndex((line) => /^\s*root_path\s*:.*\$\{bundle\.name\}/.test(line));
  return [...folders].map(([folder, targetName]) => ({
    id: `bundle:empty-name-root-path:${targetName}`,
    severity: "warning" as const,
    kind: "empty_bundle_name_in_root_path" as const,
    title:
      `root_path uses \${bundle.name}, but the bundle has no name, so it deploys to "${folder}". ` +
      "Another bundle with no name and the same root_path deploys to the same folder and can delete this bundle's resources.",
    fixHint: "Add a name under bundle: in databricks.yml.",
    file: path.join(bundleRoot, bundleFile ?? "databricks.yml"),
    ...(rootPathLine >= 0 ? { line: rootPathLine + 1 } : {}),
  }));
}

/**
 * Warns where code or config names a secret scope by a bundle scope's resource key
 * instead of its `name`, e.g. `app_scope` for a scope named `app-secrets`. That
 * scope does not exist at runtime. Names matching nothing are left alone: they may
 * be scopes managed outside the bundle.
 */
function secretScopeNameIssues(graph: BundleGraph): InspectorIssue[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const issues = new Map<string, InspectorIssue>();

  for (const edge of graph.edges) {
    const scopeNode = nodeById.get(edge.target);
    const misuse = scopeNode?.data.resourceKeyMisuse as
      | { resourceId: string; scopeName: string }
      | undefined;
    if (!scopeNode || !misuse) continue;
    // An app's `resources` secret entry draws a line on the overview (#446); it is not checked here yet.
    if (edge.data?.appResource) continue;

    const source = nodeById.get(edge.source);
    if (!source) continue;
    // Who owns the warning: the task using the file or config, or the pipeline/cluster.
    const taskId =
      source.nodeType === "task"
        ? source.id
        : source.nodeType === "file"
          ? graph.edges.find(
              (other) => other.target === source.id && nodeById.get(other.source)?.nodeType === "task",
            )?.source
          : undefined;
    const file = typeof edge.data?.file === "string" ? edge.data.file : undefined;
    const firstLine = typeof edge.data?.line === "number" ? edge.data.line : undefined;
    const firstColumn = typeof edge.data?.column === "number" ? edge.data.column : undefined;
    // A file's link holds every line that names the scope: one finding each (#463).
    const lines = Array.isArray(edge.data?.lines)
      ? edge.data.lines.filter((value): value is number => typeof value === "number")
      : [];
    for (const line of lines.length ? lines : [firstLine]) {
      const column = line === firstLine ? firstColumn : undefined;
      const id = `secret-scope-name:${scopeNode.id}:${file ?? source.id}:${line ?? 0}`;
      if (issues.has(id)) continue;

      // As written at this place: one node holds every spelling of a scope name (#605).
      const byLine = edge.data?.scopeByLine as Record<string, unknown> | undefined;
      const written = (line !== undefined ? byLine?.[line] : undefined) ?? edge.data?.scope;
      const used = typeof written === "string" ? written : String(scopeNode.data.scope ?? scopeNode.displayName);
      issues.set(id, {
        id,
        severity: "warning",
        kind: "secret_scope_name_mismatch",
        title: `Secret scope "${used}" may not exist. Did you mean "${misuse.scopeName}"?`,
        ...(taskId ? { taskId, taskName: nodeById.get(taskId)?.displayName ?? taskId } : {}),
        ...(!taskId && source.nodeType !== "file" ? { resourceId: source.id } : {}),
        ...(typeof edge.data?.yamlPath === "string" ? { yamlPath: edge.data.yamlPath } : {}),
        fixHint: `Use "${misuse.scopeName}", unless a scope called "${used}" exists outside this bundle. "${used}" is the resource key of the bundle's secret scope named "${misuse.scopeName}".`,
        ...issueLocation(file, line, column),
      });
    }
  }

  // A scope the code reads from a parameter, by that parameter's value in the bundle (issue 535).
  const scopes = bundleSecretScopes(graph.nodes);
  for (const task of graph.nodes) {
    if (task.nodeType !== "task") continue;
    for (const read of taskRuntimeSecrets(graph, task.id, undefined, nodeById, activeIndex?.graph === graph ? activeIndex.referencesBySource : undefined)) {
      const targetScope = read.scope?.toLowerCase();
      if (!targetScope || scopes.some((scope) => scope.name?.toLowerCase() === targetScope)) continue;
      const byKey = scopes.find((scope) => scope.name !== undefined && scope.resourceKey.toLowerCase() === targetScope);
      if (!byKey) continue;
      const id = `secret-scope-name:parameter:${task.id}:${read.file ?? ""}:${read.line}`;
      issues.set(id, {
        id,
        severity: "warning",
        kind: "secret_scope_name_mismatch",
        title: `Secret scope "${read.scope}" may not exist. Did you mean "${byKey.name}"?`,
        taskId: task.id,
        taskName: task.displayName,
        fixHint: `Set the ${read.parameter} parameter to "${byKey.name}", unless a scope called "${read.scope}" exists outside this bundle. "${read.scope}" is the resource key of the bundle's secret scope named "${byKey.name}".`,
        ...issueLocation(read.file, read.line, undefined),
      });
    }
  }
  return [...issues.values()];
}

