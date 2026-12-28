/**
 * `:name` parameters a pipeline's SQL reads and nothing gives a value (#1341). `bundle validate`
 * and `bundle deploy` pass, and the run fails with "Found the unbound parameter" (live,
 * serverless, CLI v1.33.0, 2026-12-28, two runs per case). A value can come from `parameters` on
 * the pipeline, on the job's pipeline task or on the job. One under the pipeline's
 * `configuration` only fills `${name}`, and on the pipeline letter case counts.
 *
 * Whoever starts a pipeline can pass a value too. So it is a warning only where a job of the
 * bundle runs the pipeline, as the files then show what that job passes, and else a note.
 */
import path from "node:path";
import type { InspectorIssue } from "./analysis/findings.js";
import type { BundleGraph, BundleGraphNode, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import { suggestName } from "./nameSuggestion.js";
import { own } from "./ownKeys.js";
import { record, settingKeys } from "./pipelineSettings.js";
import { detectSqlParameterMarkersInFile } from "./taskFileDetections.js";

export interface PipelineParameterRead {
  name: string;
  file: string;
  line: number;
}

/**
 * Every `:name` in a pipeline's `.sql` files and SQL notebooks, in source order. Jupyter
 * notebooks weren't tested, so they aren't read.
 *
 * @param failed Told of each file that couldn't be read.
 */
export async function pipelineParameterReads(files: readonly string[], failed: (file: string) => void = () => undefined): Promise<PipelineParameterRead[]> {
  const sql = files.filter((file) => path.extname(file).toLowerCase() === ".sql");
  const found = await Promise.all(sql.map(async (file) =>
    (await detectSqlParameterMarkersInFile(file).catch(() => { failed(file); return []; })).map((marker) => ({ ...marker, file }))));
  return found.flat();
}

/** The names of a job's `parameters`; `undefined` when the files don't settle them. */
function jobParameterNames(parameters: unknown): string[] | undefined {
  if (parameters === undefined || parameters === null) return [];
  if (!Array.isArray(parameters)) return undefined;
  const names = parameters.map((parameter) => record(parameter)?.name);
  return names.every((name): name is string => typeof name === "string" && !name.includes("${")) ? names : undefined;
}

/** A task's own `pipeline_task` and that of the task in its loop. */
function pipelineSteps(task: unknown): Record<string, unknown>[] {
  const outer = record(task);
  const inner = record(record(outer?.for_each_task)?.task);
  return [record(outer?.pipeline_task), record(inner?.pipeline_task)].filter((step) => step !== undefined);
}

const tasksOf = (job: Record<string, unknown> | undefined): unknown[] => (Array.isArray(job?.tasks) ? job.tasks : []);

/** Every list of names in one, `undefined` as soon as one isn't settled. */
function together(lists: Array<string[] | undefined>): string[] | undefined {
  return lists.every((list) => list !== undefined) ? lists.flat() : undefined;
}

/** What each target writes for one resource. With a target picked, the CLI has already applied it. */
function overrides(bundle: ParsedBundleConfig, group: "jobs" | "pipelines", key: string): Array<Record<string, unknown> | undefined> {
  return Object.values(record(bundle.targets) ?? {}).flatMap((target) => {
    const resources = record(record(target)?.resources)?.[group];
    if (resources === undefined || resources === null) return [];
    const written = record(resources);
    const override = written ? own(written, key) : resources;
    return override === undefined || override === null ? [] : [record(override)];
  });
}

/** The names a pipeline gives itself. A name that any target gives counts, as it may only be deployed there. */
function pipelineNames(pipeline: BundleGraphNode, key: string, bundle: ParsedBundleConfig): string[] | undefined {
  return together([
    settingKeys(pipeline.data.parameters),
    ...overrides(bundle, "pipelines", key).map((override) => override && settingKeys(override.parameters)),
  ]);
}

interface PipelineRun {
  job: string;
  /** What the job and its task pass; `undefined` when the files don't settle it. */
  passes: string[] | undefined;
}

/** Each task of the bundle's jobs that runs the pipeline. */
function runsOf(key: string, bundle: ParsedBundleConfig): PipelineRun[] {
  return Object.entries(record(bundle.resources?.jobs) ?? {}).flatMap(([name, value]) => {
    const job = record(value);
    const steps = tasksOf(job).flatMap(pipelineSteps)
      .filter(({ pipeline_id: id }) => typeof id === "string" && id.trim() === `\${resources.pipelines.${key}.id}`);
    if (steps.length === 0) return [];
    const byTargets = overrides(bundle, "jobs", name).flatMap((override) => (override
      ? [jobParameterNames(override.parameters), ...tasksOf(override).flatMap(pipelineSteps).map((step) => settingKeys(step.parameters))]
      : [undefined]));
    return steps.map((step) => ({ job: name, passes: together([jobParameterNames(job?.parameters), settingKeys(step.parameters), ...byTargets]) }));
  });
}

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(" and ");

/**
 * One warning per pipeline and name, at the first place that reads it, and one note per pipeline
 * for the names nothing in the bundle settles.
 */
export function pipelineParameterIssues(graph: BundleGraph, bundle: ParsedBundleConfig, bundleRoot: string): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  for (const pipeline of graph.nodes) {
    const key = pipeline.resourceKey;
    if (!pipeline.pipelineParameterReads?.length || !key) continue;
    const given = pipelineNames(pipeline, key, bundle);
    if (!given) continue;
    const read = new Set(pipeline.pipelineParameterReads.map(({ name }) => name));
    const byName = new Map<string, PipelineParameterRead[]>();
    for (const at of pipeline.pipelineParameterReads) {
      if (!given.includes(at.name)) byName.set(at.name, [...(byName.get(at.name) ?? []), at]);
    }
    if (byName.size === 0) continue;

    const runs = runsOf(key, bundle);
    if (runs.length === 0) {
      // A job that only a target has isn't read here, and may pass them.
      if (JSON.stringify(bundle.targets ?? {}).includes(`\${resources.pipelines.${key}.id}`)) continue;
      const names = [...byName.keys()];
      const first = byName.get(names[0]!)![0]!;
      issues.push({
        id: `pipeline-parameters-not-checked:${pipeline.id}`,
        severity: "info",
        kind: "parameters_not_checked",
        title: `Not checked whether ${names.map((name) => `":${name}"`).join(", ")} ${names.length === 1 ? "gets" : "get"} a value: the bundle doesn't show what starts pipeline "${key}".`,
        resourceId: pipeline.id,
        fixHint: `Add ${names.join(", ")} under parameters in pipeline "${key}" to give ${names.length === 1 ? "it" : "each"} a value on every run.`,
        ...issueLocation(first.file, first.line),
      });
      continue;
    }

    for (const [name, reads] of byName) {
      // Letter case was only tested on the pipeline's own parameters.
      const without = runs.filter(({ passes }) => passes && !passes.some((passed) => passed.toLowerCase() === name.toLowerCase()));
      const jobs = [...new Set(without.map((run) => run.job))];
      if (jobs.length === 0) continue;
      const first = reads[0]!;
      const otherCase = given.find((passed) => passed.toLowerCase() === name.toLowerCase());
      const inConfiguration = settingKeys(pipeline.data.configuration)?.includes(name) === true;
      const close = suggestName(name, [...given, ...without.flatMap((run) => run.passes ?? [])].filter((passed) => !read.has(passed)));
      const who = jobs.length > 2 ? `${jobs.length} jobs run` : jobs.length === 2 ? `Jobs ${quoted(jobs)} run` : `Job ${quoted(jobs)} runs`;
      const others = [...new Set(reads.slice(1).map((read) => `${path.relative(bundleRoot, read.file).split(path.sep).join("/")}:${read.line}`))]
        .filter((place) => place !== `${path.relative(bundleRoot, first.file).split(path.sep).join("/")}:${first.line}`);
      issues.push({
        id: `pipeline-parameter:${pipeline.id}:${name}`,
        severity: "warning",
        kind: "sql_parameter_not_set",
        title: otherCase
          ? `":${name}" may have no value. Pipeline "${key}" has "${otherCase}" under parameters, and letter case counts, so the run may fail.`
          : `":${name}" may have no value. ${who} pipeline "${key}" without it, so the run may fail.`,
        ...(others.length > 0 ? { detail: `Also read at ${others.join(", ")}` } : {}),
        resourceId: pipeline.id,
        fixHint: otherCase
          ? `Write the name the same way in both places: ":${name}" here, "${otherCase}" in pipeline "${key}".`
          : `Add ${name} under parameters in pipeline "${key}"${jobs.length === 1 ? ` or in job "${jobs[0]}"` : ""}.` +
            (inConfiguration ? ` The one under configuration only fills \${${name}}.` : "") +
            (close ? ` There is a "${close}": if you meant that one, use the same name here.` : ""),
        ...issueLocation(first.file, first.line),
      });
    }
  }
  return issues;
}
