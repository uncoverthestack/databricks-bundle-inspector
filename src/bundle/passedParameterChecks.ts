/**
 * A key a Run Job task passes that the job it calls neither declares nor reads (#640). The run
 * succeeds and the value goes nowhere: `colour: red` leaves the child's `color` at its default,
 * and so does `Color` (live, CLI v1.33.0, 2026-12-24). A child can read a key it doesn't
 * declare, so this only speaks up when every name the child reads is known.
 */

import type { InspectorIssue } from "./analysis/findings.js";
import type { BundleGraph, BundleGraphNode, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation, sourceFileForTask } from "./issueParts.js";
import { suggestName } from "./nameSuggestion.js";
import { own } from "./ownKeys.js";
import { containsTemplate } from "./resources/task.js";

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {};

// A reference to a job parameter in the child's settings: deploy refuses one it doesn't declare,
// which unknown_job_parameter says.
const JOB_PARAMETER = /job\.parameters\.(?:`([^`]+)`|([\w-]+))/g;

/** Settings only a target adds can declare or read more names than the preview shows. */
function changedByTarget(parsedBundle: ParsedBundleConfig, jobKey: string): boolean {
  return Object.values(record((parsedBundle as { targets?: unknown }).targets)).some((target) => {
    const job = record(own(record(record(record(target).resources).jobs), jobKey));
    return ["parameters", "tasks", "git_source"].some((field) => field in job);
  });
}

/**
 * Every name a job declares, reads or gives a default, or undefined when that can't be known:
 * a task that isn't a notebook in the bundle, or a notebook with reads by names set at run time.
 */
function namesUsedBy(jobKey: string, job: Fields, tasks: BundleGraphNode[], fileNode: (id: string) => BundleGraphNode | undefined): Set<string> | undefined {
  if (job.git_source || !Array.isArray(job.tasks) || job.tasks.length === 0 || tasks.length !== job.tasks.length) return undefined;
  if (job.parameters !== undefined && job.parameters !== null && !Array.isArray(job.parameters)) return undefined;
  const names = new Set<string>();
  for (const parameter of (job.parameters as unknown[] | null | undefined) ?? []) {
    const name = record(parameter).name;
    if (typeof name !== "string" || containsTemplate(name)) return undefined;
    names.add(name);
  }
  for (const match of JSON.stringify(job).matchAll(JOB_PARAMETER)) names.add((match[1] ?? match[2])!);
  for (const task of tasks) {
    const data = task.taskData;
    if (data?.taskType !== "notebook" || data.fileReferences.length !== 1) return undefined;
    const file = data.fileReferences[0]!;
    if (file.source === "GIT" || !file.exists || !file.resolvedPath || /\.(?:r|scala)$/i.test(file.resolvedPath)) return undefined;
    const usage = fileNode(`file:${file.resolvedPath}`)?.codeFacts?.widgetUsage;
    if (!usage || usage.hasDynamicReads || usage.unreadableRead || usage.hasUnresolvedRuns || usage.hasDynamicCreates || usage.lostDynamicCreates) {
      return undefined;
    }
    for (const name of [...usage.reads.map((read) => read.name), ...usage.runReadNames, ...usage.importedReadNames, ...usage.defaults]) names.add(name);
  }
  return names;
}

export function passedParameterIssues(graph: BundleGraph, parsedBundle: ParsedBundleConfig): InspectorIssue[] {
  const callers = graph.nodes.filter((node) => node.taskData?.runJobPasses || node.taskData?.nestedTask?.runJobPasses);
  if (callers.length === 0) return [];
  const jobs = record(parsedBundle.resources?.jobs);
  const files = new Map(graph.nodes.filter((node) => node.id.startsWith("file:")).map((node) => [node.id, node]));
  const used = new Map<string, Set<string> | undefined>();
  const usedBy = (jobKey: string) => {
    if (!used.has(jobKey)) {
      const tasks = graph.nodes.filter((node) => node.nodeType === "task" && node.parentId === `resources.jobs.${jobKey}`);
      used.set(jobKey, own(jobs, jobKey) && !changedByTarget(parsedBundle, jobKey)
        ? namesUsedBy(jobKey, record(own(jobs, jobKey)), tasks, (id) => files.get(id)) : undefined);
    }
    return used.get(jobKey);
  };

  const issues: InspectorIssue[] = [];
  for (const task of callers) {
    for (const data of [task.taskData, task.taskData?.nestedTask]) {
      const passes = data?.runJobPasses;
      const names = passes && usedBy(passes.jobKey);
      if (!names) continue;
      const passed = new Set(passes.parameters.map((parameter) => parameter.name));
      for (const parameter of passes.parameters) {
        if (names.has(parameter.name) || containsTemplate(parameter.name)) continue;
        const suggestion = suggestName(parameter.name, [...names].filter((name) => !passed.has(name)));
        issues.push({
          id: `passed-parameter-not-used:${task.id}:${parameter.yamlPath}`,
          severity: "info",
          kind: "unused_parameter",
          title: `Parameter "${parameter.name}" may not be used: job "${passes.jobKey}" doesn't declare or read it.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: parameter.yamlPath,
          fixHint: `Check the name, or remove it from job_parameters. To use it, read it in a notebook of job "${passes.jobKey}".`,
          ...issueLocation(parameter.sourceFile || sourceFileForTask(task), parameter.sourceLine || undefined, parameter.sourceColumn),
        });
      }
    }
  }
  return issues;
}
