/**
 * Task value checks (#648): extracted from `issues.ts` preserving exact finding IDs,
 * ordering, severity, and locations.
 */
import type { InspectorIssue } from "./analysis/findings.js";
import { suggestName } from "./nameSuggestion.js";
import type { BundleGraph, BundleGraphNode } from "./graph/bundleGraph.js";
import { issueLocation, sourceFileForTask } from "./issueParts.js";
import { isReferenceFieldPath } from "./jobSettings.js";

function parentJobHasGitSource(graph: BundleGraph, task: BundleGraphNode): boolean {
  const parentId = task.parentId ?? task.taskData?.parentJobId;
  if (!parentId) return false;
  const parent = graph.nodes.find((n) => n.id === parentId);
  const gitSource = parent?.data.git_source;
  return Boolean(gitSource && typeof gitSource === "object");
}

/** A for-each task's inner task_key, as written in its settings. */
function innerTaskKey(task: BundleGraphNode): string | undefined {
  const raw = task.data as { for_each_task?: { task?: { task_key?: unknown } } } | undefined;
  const key = raw?.for_each_task?.task?.task_key;
  return typeof key === "string" && key ? key : undefined;
}

// `{{tasks.<task_key>.values.<key>}}` in task settings.
const TASK_VALUE_REFERENCE = /\{\{\s*tasks\.(`[\w-]+`|[\w-]+)\.values\.(`[\w-]+`|[\w-]+)\s*\}\}/g;

/**
 * Checks task values (https://docs.databricks.com/aws/en/jobs/task-values), read with
 * `dbutils.jobs.taskValues.get(taskKey=..., key=...)` or `{{tasks.<task>.values.<key>}}`:
 * the task must exist in the job, run before the reader (be upstream through
 * `depends_on`), and set the key. Databricks reports a missing key or a wrongly named
 * task as an error when the job runs.
 */
/** The if/else outcomes a task waits on directly: condition task key to "true" or "false". */
function directOutcomes(task: BundleGraphNode | undefined): Map<string, string> {
  const result = new Map<string, string>();
  const dependsOn = (task?.data as { depends_on?: unknown } | undefined)?.depends_on;
  for (const entry of Array.isArray(dependsOn) ? dependsOn : []) {
    const { task_key: key, outcome } = (entry ?? {}) as { task_key?: unknown; outcome?: unknown };
    if (typeof key === "string" && (outcome === "true" || outcome === "false")) {
      // Waiting on both outcomes of one condition is depends_on_both_outcomes' finding (#918).
      result.set(key, result.has(key) && result.get(key) !== outcome ? "both" : outcome);
    }
  }
  return result;
}
/**
 * The side of an if/else condition that is exactly this read, `left` or `right` (#922). Text
 * around the reference isn't followed: what it turns into wasn't tested.
 */
function conditionSide(reader: BundleGraphNode, yamlPath: string | undefined): "left" | "right" | undefined {
  const side = /\.condition_task\.(left|right)$/.exec(yamlPath ?? "")?.[1] as "left" | "right" | undefined;
  const written = side && (reader.data as { condition_task?: Record<string, unknown> } | undefined)?.condition_task?.[side];
  return typeof written === "string" && /^\{\{[^{}]*\}\}$/.test(written.trim()) ? side : undefined;
}
const isMapValue = (value: unknown): boolean => typeof value === "object" && value !== null && !Array.isArray(value);

export function taskValueIssues(graph: BundleGraph): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const tasksByJob = new Map<string, Map<string, BundleGraphNode>>();
  for (const node of graph.nodes) {
    if (node.nodeType !== "task" || !node.taskData || !node.parentId) continue;
    const tasks = tasksByJob.get(node.parentId) ?? new Map<string, BundleGraphNode>();
    tasks.set(node.taskData.taskKey, node);
    tasksByJob.set(node.parentId, tasks);
  }

  /**
   * The keys a task sets, in its own code or a file it imports (#1263), or `undefined` when the
   * inspector can't know them all. With `innerOnly`, only a for-each task's inner task, which is
   * what sets its values. `mayBeMore`: code it imports may set others.
   */
  const keysSetBy = (task: BundleGraphNode, innerOnly = false): { keys: Set<string>; mayBeMore: boolean } | undefined => {
    const data = task.taskData;
    // Code in a job with git_source comes from Git, not the local files (#926).
    if (parentJobHasGitSource(graph, task)) return undefined;
    const parts = !data ? [] : innerOnly ? (data.nestedTask ? [data.nestedTask] : []) : [data, ...(data.nestedTask ? [data.nestedTask] : [])];
    const refs = parts.flatMap((d) => d.fileReferences);
    const scanned = refs.filter((ref) => ref.referenceType === "notebook" || ref.referenceType === "python_script");
    const usages = refs.flatMap((ref) => {
      const usage = nodeById.get(`file:${ref.resolvedPath ?? ref.path}`)?.codeFacts?.taskValueUsage;
      return usage ? [usage] : [];
    });
    // Only tasks whose code was all read, with no %run and no key known only at runtime.
    if (scanned.length === 0 || usages.length !== scanned.length) return undefined;
    if (usages.some((usage) => usage.runsOtherNotebooks || usage.dynamicSets || usage.sets.some((set) => set.key === null))) {
      return undefined;
    }
    return {
      keys: new Set(usages.flatMap((usage) => [...usage.sets.map((set) => set.key!), ...(usage.importedKeys ?? [])])),
      mayBeMore: usages.some((usage) => usage.importsMaySetMore === true),
    };
  };

  /** What to say about a key that isn't among the ones a task is known to set. */
  const keyNotSet = (set: { keys: ReadonlySet<string>; mayBeMore: boolean }, task: string, key: string, title: string): Pick<InspectorIssue, "kind" | "severity" | "title" | "fixHint"> => {
    if (set.mayBeMore) {
      return {
        kind: "check_incomplete",
        severity: "info",
        title: `Not checked: task "${task}" may set value "${key}" in code it imports.`,
        fixHint: `Make sure that code sets it with dbutils.jobs.taskValues.set(key="${key}", ...). Databricks reports a missing key as an error when the job runs.`,
      };
    }
    const suggestion = suggestName(key, [...set.keys]);
    return {
      kind: "task_value_key_not_set",
      severity: "warning",
      title: `${title}${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
      fixHint: `Set it in the task's code with dbutils.jobs.taskValues.set(key="${key}", ...), or read a key the task sets. Databricks reports a missing key as an error when the job runs.`,
    };
  };

  /** What every `taskValues.set` of this key in the task's code writes as its value, when each is a dictionary or list. */
  const collectionSetBy = (task: BundleGraphNode, key: string): "dictionary" | "list" | undefined => {
    if (!keysSetBy(task)?.keys.has(key)) return undefined;
    const usages = (task.taskData?.fileReferences ?? []).map((ref) => nodeById.get(`file:${ref.resolvedPath ?? ref.path}`)?.codeFacts?.taskValueUsage);
    // An imported file sets it too, and what it writes isn't read.
    if (usages.some((usage) => usage?.importedKeys?.includes(key))) return undefined;
    const sets = usages.flatMap((usage) => usage?.sets.filter((set) => set.key === key) ?? []);
    return sets.every((set) => set.collection) ? sets[0]?.collection : undefined;
  };

  for (const [, tasks] of tasksByJob) {
    // A for-each task's values are set by its inner task and read by the inner task's
    // key, as a list in iteration order (https://docs.databricks.com/aws/en/jobs/tasks/for-each).
    // The loop's own key has none (#601, CLI v1.28.0, serverless, 2 runs each).
    const loopOfInner = new Map<string, BundleGraphNode>();
    for (const task of tasks.values()) {
      const inner = innerTaskKey(task);
      if (inner && !tasks.has(inner)) loopOfInner.set(inner, task);
    }
    const upstreamCache = new Map<string, Set<string>>();
    const upstreamOf = (taskKey: string): Set<string> => {
      const cached = upstreamCache.get(taskKey);
      if (cached) return cached;
      const result = new Set<string>();
      upstreamCache.set(taskKey, result);
      for (const dependency of tasks.get(taskKey)?.taskData?.dependsOn ?? []) {
        result.add(dependency);
        for (const further of upstreamOf(dependency)) result.add(further);
      }
      return result;
    };

    for (const [readerKey, reader] of tasks) {
      // A job with git_source runs code from Git, so only the YAML's references are read (#926).
      const fromGit = parentJobHasGitSource(graph, reader);
      const reads: Array<{
        taskKey: string;
        key: string | null;
        /** A missing key may not fail the run: the read has a default, or is in a `try` that has an `except`. */
        hasFallback?: boolean;
        /** An `except` may also catch a task that isn't in the job; a default isn't known to (#1372). */
        guarded?: true;
        file?: string;
        line?: number;
        yamlPath?: string;
        /** The task key is in backticks in the YAML. */
        quotedTask?: true;
        /** Where a read written in the YAML is, in the task's own file. */
        yamlLine?: number;
        /** The file `yamlLine` is in, when not the job's own (#777). */
        yamlFile?: string;
        yamlColumn?: number;
      }> = [];
      const readerRefs = reader.taskData && !fromGit
        ? [reader.taskData, ...(reader.taskData.nestedTask ? [reader.taskData.nestedTask] : [])].flatMap((d) => d.fileReferences)
        : [];
      for (const ref of readerRefs) {
        const usage = nodeById.get(`file:${ref.resolvedPath ?? ref.path}`)?.codeFacts?.taskValueUsage;
        for (const get of usage?.gets ?? []) {
          if (!get.taskKey) continue;
          reads.push({
            taskKey: get.taskKey,
            key: get.key,
            line: get.line,
            hasFallback: get.hasDefault || get.guarded === true,
            ...(get.guarded ? { guarded: true as const } : {}),
            ...(ref.resolvedPath ? { file: ref.resolvedPath } : {}),
          });
        }
      }
      // Each {{tasks.<task>.values.<key>}} where it is written in the YAML (#17 of the
      // 2026-11-25 bug hunt). Without file locations, the settings' text as before.
      const written = reader.taskData?.taskValueReferences;
      if (written) {
        for (const ref of written) {
          reads.push({
            taskKey: ref.taskKey,
            key: ref.key,
            yamlPath: ref.yamlPath,
            ...(ref.quotedTask ? { quotedTask: true as const } : {}),
            ...(ref.sourceLine ? { yamlLine: ref.sourceLine } : {}),
            ...(ref.sourceFile ? { yamlFile: ref.sourceFile } : {}),
            ...(ref.sourceColumn ? { yamlColumn: ref.sourceColumn } : {}),
          });
        }
      } else {
        const settings = JSON.stringify(reader.data ?? {});
        for (const match of settings.matchAll(TASK_VALUE_REFERENCE)) {
          reads.push({ taskKey: match[1]!.replace(/^`|`$/g, ""), key: match[2]!.replace(/^`|`$/g, ""), yamlPath: `tasks.${readerKey}` });
        }
      }

      // Each key is reported once: check reads without a fallback first, so a later
      // read that can fail still gets its warning (#586). A read is used up only when it
      // gets a finding: a code read that some checks skip leaves the YAML read its own (#1069).
      reads.sort((a, b) => Number(Boolean(a.hasFallback)) - Number(Boolean(b.hasFallback)));
      const reportedIds = new Set<string>();
      let seen = issues.length;
      const reported = (id: string) => {
        for (; seen < issues.length; seen++) reportedIds.add(issues[seen]!.id);
        return reportedIds.has(id);
      };
      for (const read of reads) {
        const id = `task-value:${reader.id}:${read.taskKey}:${read.key ?? ""}`;
        if (reported(id)) continue;
        // A loop's code reading by its own loop or inner key: not confirmed live, left alone.
        if (reader.taskData?.nestedTask && (read.taskKey === readerKey || read.taskKey === innerTaskKey(reader))) continue;
        const location = read.file
          ? issueLocation(read.file, read.line)
          : read.yamlLine
            ? issueLocation(read.yamlFile ?? sourceFileForTask(reader), read.yamlLine, read.yamlColumn)
            : issueLocation(sourceFileForTask(reader), reader.taskData?.sourceLine || undefined);
        const base = {
          id,
          severity: "warning" as const,
          taskId: reader.id,
          taskName: reader.displayName,
          yamlPath: read.yamlPath ?? `tasks.${readerKey}`,
          ...location,
        };
        const valueName = read.key ? `"${read.key}"` : "a value";
        // A task reading a value it sets itself: no wait needed, but the key must be set (#601).
        if (read.taskKey === readerKey) {
          const own = read.key ? keysSetBy(reader) : undefined;
          if (own && read.key && !read.hasFallback && !own.keys.has(read.key)) {
            issues.push({ ...base, ...keyNotSet(own, read.taskKey, read.key, `This task reads its own value "${read.key}", which it may not set.`) });
          }
          continue;
        }
        const loopForInner = loopOfInner.get(read.taskKey);
        if (loopForInner) {
          const loopKey = loopForInner.taskData!.taskKey;
          if (!upstreamOf(readerKey).has(loopKey)) {
            issues.push({
              ...base,
              kind: "task_value_not_upstream",
              title: `Add "${loopKey}" to this task's depends_on: reading values of its inner task "${read.taskKey}" doesn't make this task wait, so they may not be set yet.`,
              fixHint: `Add the for-each task "${loopKey}" to this task's depends_on, directly or through another dependency, so it runs first.`,
            });
            continue;
          }
          // A disabled loop runs no iterations. Live (CLI v1.31.0, #1069), a reader written in
          // the YAML still runs, with the default run_if or ALL_DONE, and gets an empty list.
          if (read.yamlPath && !read.file && loopForInner.data?.disabled === true) {
            issues.push({
              ...base,
              kind: "task_value_from_disabled_task",
              title: `Task value ${valueName} is read from task "${read.taskKey}", inside for-each task "${loopKey}", which is disabled, so it may never be set.`,
              fixHint: `Enable "${loopKey}", or stop reading the value. A disabled for-each task runs no iterations and sets no values. This task still runs, and gets an empty list [] instead of the value.`,
            });
            continue;
          }
          const set = read.key ? keysSetBy(loopForInner, true) : undefined;
          if (set && read.key && !read.hasFallback && !set.keys.has(read.key)) {
            issues.push({ ...base, ...keyNotSet(set, read.taskKey, read.key, `Task "${read.taskKey}" may not set value "${read.key}".`) });
            continue;
          }
          // A loop's values are collected into a list, which a condition can't compare (#922).
          const side = conditionSide(reader, read.yamlPath);
          if (side) {
            issues.push({
              ...base,
              kind: "task_value_not_primitive",
              title: `This condition may fail: task value ${valueName} from "${read.taskKey}", inside for-each task "${loopKey}", is a list.`,
              fixHint: `Add a task after "${loopKey}" that reads the list and sets a single value, and compare that. A loop's values are collected into a list, one item per iteration. The run fails with "The "${side}" operand of the if/else condition is a task value that is not primitive".`,
            });
          }
          continue;
        }
        const loopTask = tasks.get(read.taskKey);
        const inner = loopTask ? innerTaskKey(loopTask) : undefined;
        if (inner && !read.hasFallback) {
          issues.push({
            ...base,
            kind: "task_value_key_not_set",
            title: `Task value ${valueName} is read from for-each task "${read.taskKey}", which may not set values. Did you mean its inner task "${inner}"?`,
            fixHint: `Read them by the inner task's key: taskKey="${inner}". Values set inside a for-each loop come as a list with one item per iteration. Databricks reports a missing key as an error when the job runs.`,
          });
          continue;
        }
        if (!tasks.has(read.taskKey)) {
          if (read.guarded) continue;
          // Written in a field deploy checks, deploy fails: unknown_task_reference reports it
          // (#926), except an unquoted key with a hyphen, which that check leaves alone.
          if (!read.file && read.yamlPath && (read.quotedTask || !read.taskKey.includes("-")) && isReferenceFieldPath(read.yamlPath.replace(/^tasks\.[^.]+\./, ""))) continue;
          const suggestion = suggestName(read.taskKey, [...tasks.keys()]);
          issues.push({
            ...base,
            kind: "task_value_unknown_task",
            title: `Task value ${valueName} is read from task "${read.taskKey}", which may not exist.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
            fixHint: "Use the task_key of a task in the same job as taskKey. Databricks reports an incorrectly named task as an error when the job runs.",
          });
          continue;
        }
        // A disabled task is skipped and sets no values. Only reads written in the YAML were
        // confirmed live (CLI v1.30.0, #920): with the default run_if the reader is disabled
        // too; with ALL_DONE it fails with "Task value ... was not found".
        if (read.yamlPath && !read.file && tasks.get(read.taskKey)?.data?.disabled === true) {
          issues.push({
            ...base,
            kind: "task_value_from_disabled_task",
            title: `Task value ${valueName} is read from task "${read.taskKey}", which is disabled, so it may never be set.`,
            fixHint: `Enable "${read.taskKey}", or stop reading its value. A disabled task is skipped and sets no values. With the default run_if, Databricks disables this task too; with ALL_DONE, it fails with "Task value referenced by tasks.${read.taskKey}.values.${read.key ?? "<key>"} was not found".`,
          });
          continue;
        }
        // An if/else condition task runs no code, so it sets no values. Reads written in the
        // YAML were confirmed live (CLI v1.30.0, #923): the reader fails with "was not found".
        if (read.yamlPath && !read.file && isMapValue(tasks.get(read.taskKey)?.data?.condition_task)) {
          issues.push({
            ...base,
            kind: "task_value_from_condition_task",
            title: `Task value ${valueName} is read from if/else task "${read.taskKey}", which sets no values.`,
            fixHint: `Read the value from the task that sets it. An if/else condition task runs no code, so it never sets task values. The job fails when it runs with "Task value referenced by tasks.${read.taskKey}.values.${read.key ?? "<key>"} was not found".`,
          });
          continue;
        }
        // Nor does a Run Job task: values its job sets stay in that job (#1404). A read in the YAML
        // fails with "was not found"; one in code raises a ValueError, unless it has a default or an
        // `except` (live, CLI v1.34.0, serverless, 2026-12-30, two runs each).
        if (isMapValue(tasks.get(read.taskKey)?.data?.run_job_task) && !read.hasFallback) {
          issues.push({
            ...base,
            kind: "task_value_from_run_job_task",
            title: `Task value ${valueName} is read from Run Job task "${read.taskKey}", which sets no values.`,
            fixHint: `Save the value to a table or file in the job that "${read.taskKey}" runs, and read it from there. Values set inside that job stay in it, so this task fails when the job runs.`,
          });
          continue;
        }
        // The producer runs only on one outcome of a condition, and this task only on the other
        // (#924, live CLI v1.30.0): when this task runs, the value was never set.
        if (read.yamlPath && !read.file) {
          const readerOutcomes = directOutcomes(reader);
          const opposite = [...directOutcomes(tasks.get(read.taskKey))].find(
            ([condition, outcome]) => outcome !== "both" && readerOutcomes.has(condition) && readerOutcomes.get(condition) !== "both" && readerOutcomes.get(condition) !== outcome,
          );
          if (opposite) {
            const [condition, outcome] = opposite;
            issues.push({
              ...base,
              kind: "task_value_from_other_branch",
              title: `Task value ${valueName} is read from task "${read.taskKey}", on the other branch of "${condition}", so it may never be set.`,
              fixHint: `Read the value from a task that runs on this branch, or before "${condition}". "${read.taskKey}" runs only when "${condition}" is ${outcome}, and this task only when it is ${readerOutcomes.get(condition)}. With run_if ALL_DONE the task fails with "Task value referenced by tasks.${read.taskKey}.values.${read.key ?? "<key>"} was not found".`,
            });
            continue;
          }
        }
        if (!upstreamOf(readerKey).has(read.taskKey)) {
          issues.push({
            ...base,
            kind: "task_value_not_upstream",
            // "Upstream" is graph jargon; the surprise is that reading a value doesn't wait (#516).
            title: read.key
              ? `Add "${read.taskKey}" to this task's depends_on: reading its value "${read.key}" doesn't make this task wait, so the value may not be set yet.`
              : `Add "${read.taskKey}" to this task's depends_on: reading its values doesn't make this task wait, so they may not be set yet.`,
            fixHint: `Add "${read.taskKey}" to this task's depends_on, directly or through another dependency, so it runs first.`,
          });
          continue;
        }
        const set = read.key ? keysSetBy(tasks.get(read.taskKey)!) : undefined;
        // A read with a default gets that default when the key isn't set, and the run goes on (#586).
        // So does one in a try whose except catches it (#1372).
        if (set && read.key && !read.hasFallback && !set.keys.has(read.key)) {
          issues.push({ ...base, ...keyNotSet(set, read.taskKey, read.key, `Task "${read.taskKey}" may not set value "${read.key}".`) });
          continue;
        }
        const side = conditionSide(reader, read.yamlPath);
        const collection = side && read.key ? collectionSetBy(tasks.get(read.taskKey)!, read.key) : undefined;
        if (collection) {
          issues.push({
            ...base,
            kind: "task_value_not_primitive",
            title: `This condition may fail: task "${read.taskKey}" sets value ${valueName} to a ${collection}.`,
            fixHint: `Set the one value to compare under its own key in "${read.taskKey}", and read that. An if/else condition compares only a number, text or true/false. The run fails with "The "${side}" operand of the if/else condition is a task value that is not primitive".`,
          });
        }
      }
    }
  }
  return issues;
}
