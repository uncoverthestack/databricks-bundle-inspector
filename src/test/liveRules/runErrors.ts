/**
 * Why a job run failed (#1239). `bundle run` often says only "Workload failed": the error itself is
 * in the task's output, in the run a Run Job task started, or in the pipeline's event log.
 */

export interface TaskRun {
  task_key: string;
  run_id: number;
  pipeline_task?: { pipeline_id?: string };
  /** Milliseconds: a run that timed out before `execution_duration` began never ran. */
  setup_duration?: number;
  execution_duration?: number;
  state?: { result_state?: string; state_message?: string };
}

export interface PipelineEvent {
  level?: string;
  message?: string;
  error?: { exceptions?: { message?: string }[] };
}

/** Reads one CLI command's JSON, or undefined when it can't. */
export type ReadJson = (args: string[]) => unknown;

/** The errors behind a failed run, most specific last. Follows Run Job tasks into the job they ran. */
export function runErrors(runId: string, read: ReadJson, depth = 0): string[] {
  const run = read(["jobs", "get-run", runId]) as { tasks?: TaskRun[] } | undefined;
  return (run?.tasks ?? []).filter((task) => task.state?.result_state !== "SUCCESS").flatMap((task) => {
    const errors: string[] = [];
    if (neverStarted(task)) errors.push(`${NEVER_STARTED} ${task.task_key}`);
    if (task.state?.state_message) errors.push(task.state.state_message);
    const output = read(["jobs", "get-run-output", String(task.run_id)]) as { error?: string; run_job_output?: { run_id?: number } } | undefined;
    if (output?.error) errors.push(output.error);
    const child = output?.run_job_output?.run_id;
    if (child !== undefined && depth < 3) errors.push(...runErrors(String(child), read, depth + 1));
    const pipeline = task.pipeline_task?.pipeline_id;
    if (pipeline) errors.push(...pipelineErrors((read(["pipelines", "list-pipeline-events", pipeline]) ?? []) as PipelineEvent[]));
    return errors;
  });
}

export function pipelineErrors(events: readonly PipelineEvent[]): string[] {
  return events.filter((event) => event.level === "ERROR")
    .flatMap((event) => [event.message, ...(event.error?.exceptions ?? []).map((exception) => exception.message)])
    .filter((message) => message !== undefined);
}

const NEVER_STARTED = "Timed out before it started:";

function neverStarted(task: TaskRun): boolean {
  return task.state?.result_state === "TIMEDOUT" && (task.setup_duration ?? 0) > 0 && !task.execution_duration;
}

/** Why a failure says nothing about the bundle, or undefined when it may: the workspace had no compute to give it. */
export function noCapacity(output: string): string | undefined {
  if (output.includes("RESOURCE_EXHAUSTED")) return "the workspace had no compute left (RESOURCE_EXHAUSTED)";
  if (output.includes(NEVER_STARTED)) return "it timed out while its compute was still starting";
  return undefined;
}
