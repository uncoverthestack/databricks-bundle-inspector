import type { TargetOnlyJob } from "./targetOnlyJobs.js";

/** The note for each job, in the panel and the copied summary: `Job "nightly" is only in target "prod": pick prod to check it.` */
export function targetOnlyJobNotes(jobs: readonly TargetOnlyJob[] | undefined): { id: string; kind: string; severity: string; title: string; file?: string; line?: number; column?: number }[] {
  return (jobs ?? []).map(({ jobKey, targets, location, taskKeys }) => {
    const named = targets.map((target) => `"${target}"`);
    const listed = named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
    const title =
      taskKeys?.length
        ? `Tasks ${taskKeys.map((key) => `"${key}"`).join(", ")} in job "${jobKey}" are only in targets ${listed}: pick a target to check them.`
        : targets.length === 1
        ? `Job "${jobKey}" is only in target ${listed}: pick ${targets[0]} to check it.`
        : `Job "${jobKey}" is only in targets ${listed}: pick one to check it.`;
    return {
      id: `target-only-job:${jobKey}`,
      kind: "job_only_in_target",
      severity: "info",
      title,
      ...(location ? { file: location.file, line: location.line, column: location.column } : {}),
    };
  });
}
