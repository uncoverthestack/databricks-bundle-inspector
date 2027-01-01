/**
 * Pipeline refresh selection and alert column checks (#648): extracted from `issues.ts`
 * preserving exact finding IDs, ordering, severity, and locations.
 */
import type { InspectorIssue } from "./analysis/findings.js";
import { closestName } from "./closestName.js";
import type { BundleGraph, BundleGraphNode, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import { own } from "./ownKeys.js";
import { splitName } from "./pipelineDataFlow.js";
import { queryOutputColumns } from "./sqlColumns.js";
import { resolveExpressionForTarget } from "./targetResolution.js";

const SELECTION_PIPELINE = /^\$\{resources\.pipelines\.([^.}]+)\.id\}$/;

/** Whether every target has libraries of its own for this pipeline. With a target picked, the CLI's output lists no targets. */
function everyTargetAddsSources(bundle: ParsedBundleConfig, key: string): boolean {
  const targets = Object.values(bundle.targets ?? {}) as WrittenTarget[];
  return targets.length > 0 && targets.every((target) => {
    const libraries = own(target?.resources?.pipelines ?? {}, key)?.libraries;
    return Array.isArray(libraries) && libraries.length > 0;
  });
}

/**
 * Warns where a pipeline task selects a table or flow its pipeline doesn't create (issue 539).
 * `bundle validate` and `bundle deploy` accept any name; the run fails with
 * INVALID_REFRESH_SELECTION, and letter case counts (live, CLI v1.27.0, 2026-11-24). Only
 * checked when the pipeline's data flow lists every name: all its sources are local SQL the
 * inspector read, and no name was left unread. Never with Python sources, whose data flow is
 * only the best the code shows (#437). Nor where every target adds sources of its own: the CLI
 * joins them to the bundle's, and a check with the target reads them all.
 */
export function pipelineSelectionIssues(graph: BundleGraph, bundle?: ParsedBundleConfig): InspectorIssue[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const issues: InspectorIssue[] = [];
  const text = (value: unknown) => (typeof value === "string" && value && !value.includes("${") ? value : undefined);

  for (const task of graph.nodes) {
    if (task.nodeType !== "task" || !task.taskData) continue;
    const raw = task.data as Record<string, unknown>;
    const inner = (raw.for_each_task as { task?: Record<string, unknown> } | undefined)?.task;
    for (const [data, pipelineTask] of [
      [task.taskData, raw.pipeline_task],
      [task.taskData.nestedTask, inner?.pipeline_task],
    ] as const) {
      const selections = data?.pipelineSelections;
      const pipelineId = (pipelineTask as { pipeline_id?: unknown } | undefined)?.pipeline_id;
      const key = typeof pipelineId === "string" ? SELECTION_PIPELINE.exec(pipelineId.trim())?.[1] : undefined;
      if (!selections?.length || !key) continue;
      const pipeline = nodeById.get(`resources.pipelines.${key}`);
      const flow = pipeline?.pipelineDataFlow;
      const complete =
        flow &&
        flow.sqlFiles > 0 &&
        !flow.pythonFiles &&
        flow.notRead.length === 0 &&
        flow.unread.length === 0 &&
        !flow.incomplete &&
        (pipeline.pipelineLibraries ?? []).every((library) => library.checked && library.exists);
      if (!pipeline || !complete || (bundle && everyTargetAddsSources(bundle, key))) continue;

      const datasets = flow.nodes.filter((node) => node.kind !== "outside" && node.kind !== "files").map((node) => node.name);
      // A table's own flow has its name; CREATE FLOW and AUTO CDC name theirs.
      const flows = [...new Set([...datasets, ...(flow.flows?.map((item) => item.name) ??
        flow.edges.flatMap((edge) => (edge.flow ? [edge.flow] : [])))])];
      const catalog = text(pipeline.data.catalog);
      const schema = text(pipeline.data.schema ?? pipeline.data.target);
      const full = (name: string): string[] | undefined => {
        const parts = splitName(name);
        if (parts.length === 3) return parts;
        if (parts.length === 2) return catalog ? [catalog, ...parts] : undefined;
        return catalog && schema ? [catalog, schema, ...parts] : undefined;
      };

      for (const selection of selections) {
        if (selection.name.includes("${") || selection.name.includes("{{")) continue;
        const isFlow = selection.field === "refresh_flow_selection";
        const candidates = isFlow ? flows : datasets;
        const parts = splitName(selection.name);
        // Unlike table selections, a flow selection must name catalog.schema.flow,
        // even for a table's implicit flow (live, CLI v1.28.0, #607).
        const shortFlow = isFlow && parts.length !== 3;
        // Compared as written, or as Unity Catalog stores it (lower case); a qualified name
        // needs the pipeline's catalog and schema to compare.
        const forms = (name: string) => {
          if (!isFlow && parts.length === 1) return [splitName(name).at(-1)!];
          const whole = full(name);
          return whole ? [whole.join(".")] : [];
        };
        // After a USE, a table may live in another schema than the pipeline's, which the
        // data flow doesn't keep: a full name can't be compared then.
        const afterUse = flow.nodes.some((node) => node.afterUse) || flow.flows?.some((item) => item.namespace);
        const wanted = !isFlow && parts.length === 1 ? selection.name : afterUse ? undefined : full(selection.name)?.join(".");
        if (wanted === undefined && !shortFlow) continue;
        const known = isFlow && afterUse ? [] : candidates.flatMap(forms);
        if (!shortFlow && known.some((name) => name === wanted || name.toLowerCase() === wanted)) continue;
        if (known.length === 0 && !shortFlow) continue;
        const suggestion = wanted === undefined ? undefined :
          (shortFlow ? known.find((name) => name === wanted || name.toLowerCase() === wanted) : undefined) ??
          closestName(wanted, known.map((name) => name.toLowerCase()));
        const what = isFlow ? "flow" : "table";
        issues.push({
          id: `pipeline-selection:${task.id}:${selection.yamlPath}`,
          severity: "warning",
          kind: "pipeline_selection_not_found",
          title: shortFlow && !suggestion
            ? `Use the full catalog.schema.flow name instead of "${selection.name}" in refresh_flow_selection: the run may fail.`
            : suggestion
            ? `Rename "${selection.name}" in ${selection.field}: pipeline "${key}" may not have this ${what}, so the run may fail. Did you mean "${suggestion}"?`
            : `Remove "${selection.name}" from ${selection.field}: pipeline "${key}" may not have this ${what}, so the run may fail.`,
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: selection.yamlPath,
          fixHint:
            what === "flow"
              ? `Use the full catalog.schema.flow name of a flow pipeline "${key}" defines, including for a table's own flow.`
              : `Use the name of a table or view pipeline "${key}" creates, written as in its SQL.`,
          ...issueLocation(selection.sourceFile || task.taskData.sourceFile || undefined, selection.sourceLine || undefined, selection.sourceColumn),
        });
      }
    }
  }
  return issues;
}

type WrittenTarget = {
  mode?: unknown;
  presets?: { trigger_pause_status?: unknown } | null;
  resources?: { pipelines?: Record<string, { continuous?: unknown; libraries?: unknown } | null> | null } | null;
} | null;

/**
 * The targets that deploy this pipeline as continuous, and those that don't, by name; `undefined`
 * stands for a bundle with no targets. A target the files don't settle is in neither. A target's
 * own `continuous` replaces the pipeline's. The CLI sets it to false wherever
 * `trigger_pause_status` is PAUSED, which development mode makes the default
 * (apply_presets.go, apply_target_mode.go, v1.33.0).
 */
function targetsRunningContinuously(bundle: ParsedBundleConfig, key: string, own: unknown): { on: Array<string | undefined>; off: Array<string | undefined> } {
  const root = bundle as unknown as { bundle?: { mode?: unknown }; presets?: { trigger_pause_status?: unknown } | null; targets?: Record<string, WrittenTarget> | null };
  const targets = Object.entries(root.targets ?? {});
  const on: Array<string | undefined> = [];
  const off: Array<string | undefined> = [];
  for (const [name, target] of targets.length > 0 ? targets : [[undefined, null] as [undefined, WrittenTarget]]) {
    const pause = target?.presets?.trigger_pause_status ?? root.presets?.trigger_pause_status ??
      ((target?.mode ?? root.bundle?.mode) === "development" ? "PAUSED" : undefined);
    // A value the files don't settle, such as a variable with no default, is not judged.
    const paused = typeof pause === "string" ? resolveExpressionForTarget(pause, bundle, name).value : undefined;
    if (paused?.includes("${")) continue;
    const written = target?.resources?.pipelines?.[key]?.continuous ?? own;
    const continuous = typeof written === "string" ? resolveExpressionForTarget(written, bundle, name).value : String(written === true);
    if (paused === "PAUSED" || continuous === "false") off.push(name);
    else if (continuous === "true") on.push(name);
  }
  return { on, off };
}

/** Where a finding holds, the shorter way round, to end its sentence; nothing when it is every target. */
function affectedTargets(on: Array<string | undefined>, off: Array<string | undefined>, total: number): string {
  if (on.length >= total) return "";
  const list = (names: Array<string | undefined>) => names.map((name) => `"${name}"`).join(", ");
  // A target that wasn't judged may be affected too, so "except" can't be used.
  if (on.length + off.length === total && off.length < on.length) return `, except in ${list(off)}`;
  return ` in ${list(on)}`;
}

/**
 * Warns where a job task runs a pipeline of the bundle that is `continuous: true` (#540). Deploy
 * starts a continuous pipeline, and it keeps one update running, so the task can't start another:
 * validate and deploy pass, and the run fails with "Pipeline update already in progress" (live,
 * CLI v1.33.0, 2026-12-23). A continuous job starts again after each failure and keeps failing.
 * The same job on a triggered pipeline succeeds, and so does a continuous job on one.
 */
export function continuousPipelineTaskIssues(graph: BundleGraph, parsedBundle: ParsedBundleConfig, targetName?: string | null): InspectorIssue[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const issues: InspectorIssue[] = [];
  for (const task of graph.nodes) {
    if (task.nodeType !== "task" || !task.taskData) continue;
    const raw = task.data as Record<string, unknown>;
    const inner = (raw.for_each_task as { task?: Record<string, unknown> } | undefined)?.task;
    for (const [data, pipelineTask] of [
      [task.taskData, raw.pipeline_task],
      [task.taskData.nestedTask, inner?.pipeline_task],
    ] as const) {
      const pipelineId = (pipelineTask as { pipeline_id?: unknown } | undefined)?.pipeline_id;
      const key = typeof pipelineId === "string" ? SELECTION_PIPELINE.exec(pipelineId.trim())?.[1] : undefined;
      const pipeline = key ? nodeById.get(`resources.pipelines.${key}`) : undefined;
      if (!data || !key || !pipeline) continue;
      // With a target the CLI has already applied its settings and mode.
      const { on, off } = targetName
        ? { on: pipeline.data.continuous === true ? [targetName] : [], off: [] }
        : targetsRunningContinuously(parsedBundle, key, pipeline.data.continuous);
      if (on.length === 0) continue;
      const total = targetName ? 1 : Math.max(1, Object.keys(parsedBundle.targets ?? {}).length);
      const written = data.resourceReferences.find((ref) => ref.resourceType === "pipelines" && ref.resourceName === key && ref.yamlPath.endsWith("pipeline_task.pipeline_id"));
      issues.push({
        id: `continuous-pipeline-task:${task.id}:${key}`,
        severity: "warning",
        kind: "continuous_pipeline_in_job",
        title: `This task may fail: pipeline "${key}" is already running${affectedTargets(on, off, total)}.`,
        taskId: task.id,
        taskName: task.displayName,
        ...(written ? { yamlPath: written.yamlPath } : {}),
        fixHint: "Remove continuous: true from the pipeline, or remove this task.",
        ...issueLocation(written?.sourceFile || task.taskData.sourceFile || undefined, written?.sourceLine || undefined, written?.sourceColumn),
      });
    }
  }
  return issues;
}

/** The columns an alert's query returns and the ones its condition names, when both can be read. */
function alertColumns(alert: BundleGraphNode): { columns: string[]; named: Array<[field: string, name: string]> } | undefined {
  if (alert.resourceGroup !== "alerts") return undefined;
  const data = alert.data as {
    query_text?: unknown;
    evaluation?: { source?: { name?: unknown }; threshold?: { column?: { name?: unknown } } };
  };
  const columns = typeof data.query_text === "string" ? queryOutputColumns(data.query_text) : undefined;
  if (!columns?.length) return undefined;
  const fields: Array<[string, unknown]> = [
    ["evaluation.source.name", data.evaluation?.source?.name],
    ["evaluation.threshold.column.name", data.evaluation?.threshold?.column?.name],
  ];
  const named = fields.filter((field): field is [string, string] => typeof field[1] === "string" && field[1] !== "" && !field[1].includes("${"));
  return named.length > 0 ? { columns, named } : undefined;
}

/** Whether {@link alertColumnIssues} could judge this resource. */
export const checksAlertColumns = (node: BundleGraphNode): boolean => alertColumns(node) !== undefined;

/**
 * An alert's condition names a column its query doesn't return (#572). `bundle validate` and
 * `bundle deploy` pass; the alert fails when it runs, with "Incompatible type in alert
 * evaluation" and no column name (live, CLI v1.28.0, 2026-11-29). Names match case
 * sensitively. Judged only when every column the query returns has a name the inspector can
 * read (see sqlColumns.ts); alerts set by `file_path` aren't read yet.
 */
export function alertColumnIssues(graph: BundleGraph): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  for (const alert of graph.nodes) {
    const judged = alertColumns(alert);
    if (!judged) continue;
    const { columns } = judged;
    for (const [field, name] of judged.named) {
      if (columns.includes(name)) continue;
      const suggestion = columns.length === 1 ? columns[0] : closestName(name, columns);
      issues.push({
        id: `alert-column:${alert.id}:${field}`,
        severity: "warning",
        kind: "alert_column_not_found",
        title: `The alert's query may not return a column named "${name}", so the alert may fail when it runs.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
        detail: `Columns: ${columns.join(", ")}`,
        resourceId: alert.id,
        yamlPath: `${alert.id}.${field}`,
        fixHint: "Use the name of a column the query returns, with the same letter case.",
        ...issueLocation(alert.fieldLines?.[field] ? alert.fieldFiles?.[field] ?? alert.sourceFile : alert.sourceFile, alert.fieldLines?.[field] ?? alert.sourceLine),
      });
    }
  }
  return issues;
}
