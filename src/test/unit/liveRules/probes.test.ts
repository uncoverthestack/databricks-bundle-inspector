import { describe, expect, test } from "@jest/globals";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { INSPECTOR_ISSUE_KINDS } from "../../../bundle/issues.js";
import { forEachIterationProblems, jobSettingsProblems, judge, taskResultProblems, loadProbes, probeProblems, writeVariant, type StepResult } from "../../liveRules/probes.js";

const probes = loadProbes(path.resolve(__dirname, "../../liveRules/probes"));
const result = (step: StepResult["step"], outcome: StepResult["outcome"], output = ""): StepResult => ({ step, outcome, output });

describe("live rule probes (#650)", () => {
  test("every probe's files are well formed", () => {
    expect(probes.length).toBeGreaterThan(0);
    expect(probes.flatMap(probeProblems)).toEqual([]);
  });

  test("every probe backs a finding code", () => {
    const codes = new Set<string>(INSPECTOR_ISSUE_KINDS);
    expect(probes.filter((probe) => !codes.has(probe.check)).map((probe) => probe.id)).toEqual([]);
  });

  test("every working variant deploys and runs, as the control", () => {
    expect(probes.filter((probe) => [probe.variants.working?.validate, probe.variants.working?.deploy, probe.variants.working?.run].some(step => step !== "pass")).map((p) => p.id)).toEqual([]);
  });
});

describe("judging a run", () => {
  test("a broken deploy as expected", () => {
    const verdict = judge({ validate: "pass", deploy: "fail" }, [result("validate", "pass"), result("deploy", "fail")]);
    expect(verdict).toMatchObject({ matches: true, firstFailure: "deploy" });
  });

  test("a deploy that now passes differs", () => {
    const verdict = judge({ validate: "pass", deploy: "fail" }, [result("validate", "pass"), result("deploy", "pass")]);
    expect(verdict.matches).toBe(false);
    expect(verdict.lines).toContain("deploy: expected fail, got pass  <-- differs");
  });

  test("a step never reached counts as skipped", () => {
    const verdict = judge({ validate: "pass", deploy: "pass", run: "fail" }, [result("validate", "fail")]);
    expect(verdict.lines).toEqual(["validate: expected pass, got fail  <-- differs", "deploy: expected pass, got skipped  <-- differs", "run: expected fail, got skipped  <-- differs"]);
  });

  test("unknown steps never differ, and the first failure is reported", () => {
    const verdict = judge({ validate: "unknown", deploy: "unknown", run: "unknown" }, [result("validate", "pass"), result("deploy", "fail")]);
    expect(verdict).toMatchObject({ matches: true, firstFailure: "deploy" });
  });

  test("a failure for another reason differs when failsWith is set", () => {
    const expected = { validate: "pass", deploy: "fail", failsWith: "Invalid trigger settings" } as const;
    expect(judge(expected, [result("validate", "pass"), result("deploy", "fail", "Error: Invalid trigger settings. One of")]).matches).toBe(true);
    expect(judge(expected, [result("validate", "pass"), result("deploy", "fail", "Error: 403 Forbidden")]).matches).toBe(false);
  });

  test("a warning validate no longer prints differs when validateSays is set", () => {
    const expected = { validate: "pass", deploy: "pass", validateSays: "Please do not use" } as const;
    expect(judge(expected, [result("validate", "pass", "Warning: Please do not use variable"), result("deploy", "pass")]).matches).toBe(true);
    const silent = judge(expected, [result("validate", "pass", "Validation OK!"), result("deploy", "pass", "Warning: Please do not use variable")]);
    expect(silent).toMatchObject({ matches: false, firstFailure: "none" });
    expect(silent.lines).toContain('validate didn\'t say "Please do not use"  <-- differs');
  });
});

describe("probe file rules", () => {
  test("a variable's value is passed as someone deploying does, and only in the variant that names it", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "probe-values-"));
    try {
      const steps = { validate: "pass" } as const;
      const probe = { ...probes[0]!, folder, variants: { broken: steps, working: { ...steps, variables: { api_key: "abc" } } } };
      for (const variant of ["broken", "working"]) {
        mkdirSync(path.join(folder, variant));
        writeFileSync(path.join(folder, variant, "databricks.yml"), "bundle:\n  name: __NAME__\n");
        writeVariant(probe, variant, path.join(folder, "copy", variant), { name: "x", id: "y" });
      }
      const values = (variant: string) => path.join(folder, "copy", variant, ".databricks/bundle/probe/variable-overrides.json");
      expect(JSON.parse(readFileSync(values("working"), "utf8"))).toEqual({ api_key: "abc" });
      expect(existsSync(values("broken"))).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("a step after a failing one is refused", () => {
    const probe = { ...probes[0]!, variants: { broken: { validate: "fail" as const, deploy: "pass" as const }, working: probes[0]!.variants.working! } };
    expect(probeProblems(probe)).toContain(`${probe.id}/broken: a step follows a failing one`);
  });

  test("a job named probe doesn't stand in for the target the runner passes", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "probe-files-"));
    try {
      const write = (variant: string, target: string) => {
        mkdirSync(path.join(folder, variant));
        writeFileSync(path.join(folder, variant, "databricks.yml"), `bundle:\n  name: __NAME__\nresources:\n  jobs:\n    probe:\n      name: __NAME__\ntargets:\n  ${target}: {}\n`);
      };
      write("broken", "dev");
      write("working", "probe");
      const steps = { validate: "pass" } as const;
      expect(probeProblems({ ...probes[0]!, id: "x", folder, variants: { broken: steps, working: steps } })).toEqual(["x/broken: no target named probe"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});


describe("silent changes read back from jobs", () => {
  const expected = { validate: "pass", jobSettingsPresent: ["trigger.periodic"], jobSettingsAbsent: ["trigger.file_arrival"] } as const;
  const rule = { ...expected, jobSettingsPresent: [...expected.jobSettingsPresent], jobSettingsAbsent: [...expected.jobSettingsAbsent] };
  test("confirms the kept and dropped trigger types", () => {
    expect(jobSettingsProblems(rule, { settings: { trigger: { periodic: {} } } })).toEqual([]);
  });
  test("a changed service response or unavailable readback differs", () => {
    expect(jobSettingsProblems(rule, { settings: { trigger: { file_arrival: {} } } })).toHaveLength(2);
    expect(jobSettingsProblems(rule, undefined)).toEqual(["Could not read back the deployed job settings."]);
  });
});

describe("task results a silent probe names (#918)", () => {
  const rule = { validate: "pass" as const, tasksSkipped: ["down"], tasksRan: ["up"] };
  test("matches when the tasks were skipped and ran as named", () => {
    expect(taskResultProblems(rule, new Map([["down", "SKIPPED"], ["up", "SUCCESS"]]))).toEqual([]);
  });
  test("a task that ran, failed or is missing differs", () => {
    expect(taskResultProblems(rule, new Map([["down", "SUCCESS"], ["up", "RUN_EXECUTION_ERROR"]]))).toEqual([
      "Task down should be skipped, but was SUCCESS.",
      "Task up should run, but was RUN_EXECUTION_ERROR.",
    ]);
    expect(taskResultProblems(rule, new Map())).toHaveLength(2);
  });
});

describe("missing input keys in loop iterations", () => {
  const rule = probes.find((probe) => probe.id === "input_key_not_in_loop_items")!.variants.mixed!.forEachFailure!;
  const passed = { status: { termination_details: { code: "SUCCESS" } } };
  const failed = { run_id: 123, status: { termination_details: { message: rule.message } } };

  test("requires the specific failure and checks that the other iteration succeeded", () => {
    expect(forEachIterationProblems(rule, [passed, failed], () => undefined)).toEqual([]);
    expect(forEachIterationProblems(rule, [passed, { run_id: 123 }], () => rule.message)).toEqual([]);
    expect(forEachIterationProblems(rule, [failed], () => undefined)).toContain("Expected 1 successful iterations of loop, got 0.");
  });

  test("rejects a generic loop failure or an unrelated iteration failure", () => {
    const unrelated = { run_id: 456, state: { state_message: "Some iterations failed" } };
    expect(forEachIterationProblems(rule, [passed, unrelated], () => undefined)).toContain(`Iteration 456 did not report "${rule.message}".`);
    expect(forEachIterationProblems(rule, [passed, failed, unrelated], () => undefined)).toHaveLength(1);
  });
});
