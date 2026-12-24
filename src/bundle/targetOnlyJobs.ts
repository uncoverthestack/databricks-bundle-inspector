import type { YamlLocation, YamlLocationMap } from "./sourceLocations.js";

/**
 * A job written only under a target. With no target picked, the structural preview leaves it
 * out of `resources`, so it isn't in the graph and none of the job checks run on it. Picking
 * the target checks it. The panel's Issues list says so; nothing else does.
 */
export interface TargetOnlyJob {
  jobKey: string;
  /** Tasks added only by targets to a job that also exists in the preview. */
  taskKeys?: string[];
  /** Every target that writes the job, in the order the bundle lists them. */
  targets: string[];
  /**
   * Where the job's key is written, for the first of those targets that writes it there, directly
   * or through a `<<` merge. Else where the first target starts, as when its `resources` is an alias.
   */
  location?: YamlLocation;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Resources of any type that only targets write, for the status bar's count (#1192). */
export interface TargetOnlyResources {
  /** Each resource once, also when several targets write it. */
  count: number;
  /** Of those, the jobs. */
  jobs: number;
  /** Every target that writes one of them, in the order the bundle lists them. */
  targets: string[];
}

/**
 * Counts what `resources` leaves out with no target picked. A target that only changes a
 * resource the bundle already has adds nothing. Undefined when there are none.
 */
export function findTargetOnlyResources(cliOutput: unknown): TargetOnlyResources | undefined {
  const bundle = record(cliOutput);
  const own = record(bundle.resources);
  const found = new Set<string>();
  const jobs = new Set<string>();
  const targets = new Set<string>();
  for (const [target, settings] of Object.entries(record(bundle.targets))) {
    for (const [group, resources] of Object.entries(record(record(settings).resources))) {
      const ownKeys = record(own[group]);
      for (const key of Object.keys(record(resources))) {
        if (Object.hasOwn(ownKeys, key)) continue;
        found.add(`${group}.${key}`);
        if (group === "jobs") jobs.add(key);
        targets.add(target);
      }
    }
  }
  return found.size > 0 ? { count: found.size, jobs: jobs.size, targets: [...targets] } : undefined;
}

/** A picked target's output has no `targets`, so this finds nothing then. */
export function findTargetOnlyJobs(cliOutput: unknown, keyLines: ReadonlyMap<string, YamlLocationMap>): TargetOnlyJob[] {
  const bundle = record(cliOutput);
  const ownJobs = record(record(bundle.resources).jobs);
  const byJob = new Map<string, string[]>();
  const addedTasks = new Map<string, Set<string>>();
  for (const [target, settings] of Object.entries(record(bundle.targets))) {
    for (const jobKey of Object.keys(record(record(record(settings).resources).jobs))) {
      if (Object.hasOwn(ownJobs, jobKey)) {
        const baseTasks = record(ownJobs[jobKey]).tasks;
        // A variable task list may already contain every target task. Do not call
        // an override an addition when the preview cannot enumerate that list.
        if (typeof baseTasks === "string") continue;
        const known = new Set((Array.isArray(baseTasks) ? baseTasks : []).map((task) => record(task).task_key));
        const targetTasks = record(record(record(record(settings).resources).jobs)[jobKey]).tasks;
        const added = (Array.isArray(targetTasks) ? targetTasks : []).map((task) => record(task).task_key)
          .filter((key): key is string => typeof key === "string" && !known.has(key));
        if (added.length === 0) continue;
        const keys = addedTasks.get(jobKey) ?? new Set<string>();
        for (const key of added) keys.add(key);
        addedTasks.set(jobKey, keys);
      }
      byJob.set(jobKey, [...(byJob.get(jobKey) ?? []), target]);
    }
  }
  const written = (path: string) => [...keyLines.values()].map((file) => file.get(path)).find((location) => location !== undefined);
  return [...byJob].map(([jobKey, targets]) => {
    const location =
      targets.map((target) => written(`targets.${target}.resources.jobs.${jobKey}`)).find((found) => found !== undefined) ??
      written(`targets.${targets[0]}`);
    return { jobKey, targets, ...(addedTasks.has(jobKey) ? { taskKeys: [...addedTasks.get(jobKey)!] } : {}), ...(location ? { location } : {}) };
  });
}
