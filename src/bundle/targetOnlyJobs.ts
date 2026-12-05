import type { YamlLocation, YamlLocationMap } from "./sourceLocations.js";

/**
 * A job written only under a target. With no target picked, the structural preview leaves it
 * out of `resources`, so it isn't in the graph and none of the job checks run on it. Picking
 * the target checks it. The panel's Issues list says so; nothing else does.
 */
export interface TargetOnlyJob {
  jobKey: string;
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

/** A picked target's output has no `targets`, so this finds nothing then. */
export function findTargetOnlyJobs(cliOutput: unknown, keyLines: ReadonlyMap<string, YamlLocationMap>): TargetOnlyJob[] {
  const bundle = record(cliOutput);
  const ownJobs = record(record(bundle.resources).jobs);
  const byJob = new Map<string, string[]>();
  for (const [target, settings] of Object.entries(record(bundle.targets))) {
    for (const jobKey of Object.keys(record(record(record(settings).resources).jobs))) {
      if (Object.hasOwn(ownJobs, jobKey)) continue;
      byJob.set(jobKey, [...(byJob.get(jobKey) ?? []), target]);
    }
  }
  const written = (path: string) => [...keyLines.values()].map((file) => file.get(path)).find((location) => location !== undefined);
  return [...byJob].map(([jobKey, targets]) => {
    const location =
      targets.map((target) => written(`targets.${target}.resources.jobs.${jobKey}`)).find((found) => found !== undefined) ??
      written(`targets.${targets[0]}`);
    return { jobKey, targets, ...(location ? { location } : {}) };
  });
}
