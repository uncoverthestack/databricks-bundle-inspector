import type { InspectorIssue, InspectorIssueKind } from "./analysis/findings.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";

/**
 * Whether the bundle's own Python can change its resources before deploy (`python: mutators:`).
 * The Databricks CLI runs it only for a target, and the inspector never does.
 */
export function hasMutators(bundle: ParsedBundleConfig): boolean {
  const { python, experimental } = bundle as { python?: { mutators?: unknown }; experimental?: { python?: { mutators?: unknown } } };
  return [python?.mutators, experimental?.python?.mutators].some((mutators) => Array.isArray(mutators) && mutators.length > 0);
}

/** The findings that say a job's YAML lacks a name a task uses, which a mutator can add. */
const ADDED_BY_MUTATORS: ReadonlySet<InspectorIssueKind> = new Set<InspectorIssueKind>([
  "sql_parameter_not_set",
  "task_reference_not_upstream",
  "task_value_not_upstream",
  "task_value_unknown_task",
  "unknown_environment_key",
  "unknown_environment_variables_key",
  "unknown_job_parameter",
  "unknown_task_dependency",
  "unknown_task_reference",
  "widget_not_set",
]);

/**
 * With mutators, one "Not checked" note per job in place of each finding about a name its YAML
 * lacks: with a mutator that added the task, the job parameter and the environment, the job
 * deployed and ran, and without it deploy was refused (CLI v1.34.0, serverless, 2026-12-30, two
 * runs each, #1385). A picked target makes no difference, as the inspector never runs the Python.
 */
export function withoutMutatorAdded(issues: InspectorIssue[], bundle: ParsedBundleConfig, shownPath: (file: string) => string): InspectorIssue[] {
  if (!hasMutators(bundle)) return issues;
  const byJob = new Map<string, InspectorIssue[]>();
  for (const issue of issues) {
    const job = ADDED_BY_MUTATORS.has(issue.kind) ? /^resources\.jobs\.([^.]+)\.tasks\./.exec(issue.taskId ?? "")?.[1] : undefined;
    if (job !== undefined) byJob.set(job, [...(byJob.get(job) ?? []), issue]);
  }
  const inDoubt = new Set([...byJob.values()].flat());
  const notes = [...byJob].map(([job, found]): InspectorIssue => {
    const places = [...new Set(found.flatMap(({ file, line }) => (file && line ? [`${shownPath(file)}:${line}`] : [])))];
    const { file, line } = found.find((issue) => issue.file) ?? {};
    return {
      id: `check-incomplete:python-mutators:resources.jobs.${job}`,
      severity: "info",
      kind: "check_incomplete",
      title: `Not checked: some names in job "${job}" may come from this bundle's Python mutators, which the inspector doesn't run.`,
      fixHint: `Make sure a mutator adds what the YAML doesn't have${places.length > 0 ? `, used in ${places.join(", ")}` : ""}.`,
      resourceId: `resources.jobs.${job}`,
      ...(file ? { file } : {}),
      ...(line !== undefined ? { line } : {}),
    };
  });
  return [...issues.filter((issue) => !inDoubt.has(issue)), ...notes];
}
