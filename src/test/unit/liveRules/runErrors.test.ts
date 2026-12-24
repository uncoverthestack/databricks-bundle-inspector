import { describe, expect, test } from "@jest/globals";
import { judge } from "../../liveRules/probes.js";
import { noCapacity, runErrors } from "../../liveRules/runErrors.js";

/** What Databricks answered on 2026-12-24, CLI v1.33.0, cut to the parts that are read. */
const EXHAUSTED = "Failed to create a cluster because you've exceeded resource limits: RESOURCE_EXHAUSTED: You've hit the limit for severless compute.";
const UNSUPPORTED = "[UNSUPPORTED_LIBRARY_FILE_TYPE] The file at dlt/.gitkeep does not have .py or .sql suffix.";
const event = (level: string, ...messages: string[]) => ({ level, message: "Update d8ed60 is FAILED.", error: { exceptions: messages.map((message) => ({ message })) } });
const failedTask = { run_id: 2, state: { result_state: "FAILED", state_message: "Workload failed, see run output for details" } };

const reader = (answers: Record<string, unknown>) => (args: string[]) => answers[args.join(" ")];

describe("the errors behind a failed run", () => {
  test("a pipeline's come from its event log", () => {
    const errors = runErrors("1", reader({
      "jobs get-run 1": { tasks: [{ task_key: "refresh", ...failedTask, pipeline_task: { pipeline_id: "p" } }] },
      "jobs get-run-output 2": { error: "Please refer to the logs for this pipeline in the pipelines page." },
      "pipelines list-pipeline-events p": [event("INFO", "not an error"), event("ERROR", UNSUPPORTED)],
    }));
    expect(errors).toContain(UNSUPPORTED);
    expect(errors).not.toContain("not an error");
  });

  test("a Run Job task's come from the job it ran", () => {
    expect(runErrors("1", reader({
      "jobs get-run 1": { tasks: [{ task_key: "ok", run_id: 9, state: { result_state: "SUCCESS" } }, { task_key: "report", ...failedTask }] },
      "jobs get-run-output 2": { run_job_output: { run_id: 3 } },
      "jobs get-run 3": { tasks: [{ task_key: "show", run_id: 4, state: { result_state: "FAILED" } }] },
      "jobs get-run-output 4": { error: "ValueError: PASSED_ON_AS_TEXT" },
    }))).toContain("ValueError: PASSED_ON_AS_TEXT");
  });

  test("answers that can't be read give no errors", () => {
    expect(runErrors("1", () => undefined)).toEqual([]);
  });
});

describe("a run that got no compute", () => {
  const passes = { validate: "pass", deploy: "pass", run: "pass" } as const;
  const fails = { ...passes, run: "fail", failsWith: "UNSUPPORTED_LIBRARY_FILE_TYPE" } as const;
  const ran = (...errors: string[]) => [
    { step: "validate" as const, outcome: "pass" as const, output: "" },
    { step: "deploy" as const, outcome: "pass" as const, output: "" },
    { step: "run" as const, outcome: "fail" as const, output: "Workload failed", errors },
  ];

  test("is not known, for the working bundle and for the broken one", () => {
    for (const expected of [passes, fails]) {
      const verdict = judge(expected, ran(EXHAUSTED));
      expect(verdict.matches).toBe(false);
      expect(verdict.notKnown).toContain("no compute left");
    }
  });

  test("counts once a retry fails for the expected reason", () => {
    const verdict = judge(fails, ran(EXHAUSTED, EXHAUSTED, UNSUPPORTED));
    expect(verdict.matches).toBe(true);
    expect(verdict.notKnown).toBeUndefined();
  });

  test("a failure for another reason still differs", () => {
    const verdict = judge(fails, ran("ModuleNotFoundError"));
    expect(verdict.matches).toBe(false);
    expect(verdict.notKnown).toBeUndefined();
  });

  test("timing out before the code starts isn't known, timing out while it runs may be", () => {
    const timedOut = (execution_duration: number) => runErrors("1", reader({
      "jobs get-run 1": { tasks: [{ task_key: "check", run_id: 2, setup_duration: 128000, execution_duration, state: { result_state: "TIMEDOUT", state_message: "Run timed out" } }] },
    })).join("\n");
    expect(noCapacity(timedOut(0))).toContain("still starting");
    expect(noCapacity(timedOut(5000))).toBeUndefined();
  });
});
