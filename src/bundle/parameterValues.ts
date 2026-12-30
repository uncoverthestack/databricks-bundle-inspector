/**
 * The value each parameter of a notebook or SQL file task ends up with, decided in one place
 * (#816). It answers what the task receives; a widget default written in a notebook, and what
 * a `%run` notebook sees, come from reading the code and sit on top of this.
 *
 * It works from the bundle as the CLI resolved it: target merging is the CLI's, and a value
 * Databricks only fills during a run is never guessed.
 */
import type { JobParameterReference, TaskParameterReference, VariableReference } from "./resources/task.js";
import { variablePattern } from "./variablePattern.js";

export type ParameterValue =
  /** `""` is a known value. */
  | { state: "known"; value: string }
  /** Holds a `{{...}}` reference that Databricks fills during the run. */
  | { state: "runtime"; written: string }
  | { state: "unresolved"; written: string; reason: "variable"; variable: string }
  | { state: "unresolved"; written: string; reason: "unknown_job_parameter" };

export interface ParameterOrigin {
  kind: "job" | "task";
  /** The job parameter that wins, or that the task's value reads from. */
  jobParameter?: string;
  /** What the task wrote, when the job parameter of the same name replaces it. */
  replacedTaskValue?: string;
  /** Where the winning value is written. */
  file?: string;
  line?: number;
  yamlPath?: string;
}

export interface EffectiveParameter {
  value: ParameterValue;
  origin: ParameterOrigin;
  /** The task wrote it with a `${var.x}`, which `--var` or `BUNDLE_VAR_` can change. */
  fromVariable: boolean;
}

/** What a value written in the resolved bundle is: a variable left in it is the first thing unknown. */
export function classifyValue(text: string): ParameterValue {
  for (const match of text.matchAll(variablePattern())) {
    if (match.index > 0 && text[match.index - 1] === "$") continue;
    return { state: "unresolved", written: text, reason: "variable", variable: match[1]! };
  }
  if (/\{\{\s*[^{}]+?\s*\}\}/.test(text)) return { state: "runtime", written: text };
  return { state: "known", value: text };
}

/** The text of a value as far as the bundle gives it. */
export function valueText(value: ParameterValue): string {
  return value.state === "known" ? value.value : value.written;
}

/**
 * Every parameter the task receives, by name: its own, with each job parameter winning on a
 * shared name. A name that isn't in the map is absent: nothing passes it.
 */
export function effectiveParameters(data: {
  taskParameterReferences: TaskParameterReference[];
  jobParameterReferences: JobParameterReference[];
  variableReferences: VariableReference[];
}): Map<string, EffectiveParameter> {
  const fromVariable = new Set(
    data.variableReferences
      .map((ref) => /(?:^|\.)parameters\.([^.[\]]+)$/.exec(ref.yamlPath)?.[1])
      .filter((name): name is string => name !== undefined),
  );
  const result = new Map<string, EffectiveParameter>();
  const add = (name: string, value: ParameterValue, origin: ParameterOrigin) =>
    result.set(name, { value, origin, fromVariable: fromVariable.has(name) });
  const place = (file: string | undefined, line: number) => ({ ...(file ? { file } : {}), ...(line ? { line } : {}) });

  for (const task of data.taskParameterReferences) {
    if (task.ignoredByJob) continue;
    const written = task.value ?? "";
    const value = classifyValue(task.effectiveValue ?? written);
    // No effective value: it names a job parameter the job doesn't have.
    add(
      task.name,
      task.effectiveValue === undefined && value.state !== "unresolved"
        ? { state: "unresolved", written, reason: "unknown_job_parameter" }
        : value,
      {
        kind: "task",
        ...(task.jobParameterName ? { jobParameter: task.jobParameterName } : {}),
        ...place(task.sourceFile, task.sourceLine),
        yamlPath: task.yamlPath,
      },
    );
  }
  for (const job of data.jobParameterReferences) {
    const task = data.taskParameterReferences.find((p) => p.name === job.name);
    // Without a default, deploy stores `""` and a task value of the same name is not used (#820).
    const text = job.default ?? "";
    // A task value that only points at this parameter is the same value, not one it replaces.
    const pointsHere = task?.value?.replace(/^\{\{\s*job\.parameters\.(`?)(.*?)\1\s*\}\}$/, "$2") === job.name;
    add(job.name, classifyValue(text), {
      kind: "job",
      jobParameter: job.name,
      ...(task?.value !== undefined && task.value !== text && !pointsHere ? { replacedTaskValue: task.value } : {}),
      ...place(job.sourceFile, job.sourceLine),
    });
  }
  return result;
}
