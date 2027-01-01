import { describe, expect, test } from "@jest/globals";
import { parse } from "yaml";
import { findJobSettingProblems, forEachInputsProblem, isReferenceFieldPath, jobParameterReferences } from "../../../bundle/jobSettings.js";
import { parseYamlLocations } from "../../../bundle/sourceLocations.js";
import type { JobStructureOptions } from "../../../bundle/jobStructure.js";

// Cases from the live tests in #237 (Databricks CLI v1.28.0, 2026-11-25): each passes
// `bundle validate`; the original error findings fail `bundle deploy`. Run Job information
// uses the separately recorded CLI v1.30.0 runtime matrix (2026-12-04).

const sourceFile = (text: string, file = "/b/databricks.yml") => ({
  file,
  doc: parse(text, { merge: true }),
  text,
  locations: parseYamlLocations(file, text),
});
/** Checks `jobs` (as the CLI resolved them) against the YAML as written. */
const check = (text: string, options: JobStructureOptions = {}, jobs?: Record<string, unknown>) => {
  const file = sourceFile(text);
  return findJobSettingProblems(jobs ?? (file.doc as any).resources.jobs, [file], options);
};
const summary = (findings: { kind: string; title: string; location?: { line: number } }[]) =>
  findings.map((f) => `${f.kind} @${f.location?.line ?? "-"}: ${f.title}`);
const kinds = (findings: { kind: string }[]) => findings.map((f) => f.kind);

const NB = "notebook_task: { notebook_path: ./nb.py }";
const SCHEDULE = 'schedule: { quartz_cron_expression: "0 0 1 * * ?", timezone_id: UTC }';
const TRIGGER = "trigger: { periodic: { interval: 1, unit: DAYS } }";
const CONTINUOUS = "continuous: { pause_status: PAUSED }";

describe("multiple_job_triggers", () => {
  test.each([
    ["schedule and trigger", [SCHEDULE, TRIGGER], "schedule and trigger"],
    ["schedule and continuous", [SCHEDULE, CONTINUOUS], "schedule and continuous"],
    ["trigger and continuous", [TRIGGER, CONTINUOUS], "trigger and continuous"],
    ["all three", [SCHEDULE, TRIGGER, CONTINUOUS], "schedule, trigger and continuous"],
    ["an empty schedule beside a trigger", ["schedule: {}", TRIGGER], "schedule and trigger"],
  ])("%s fails deploy", (_case, fields, named) => {
    const findings = check(`resources:\n  jobs:\n    j:\n${fields.map((f) => `      ${f}\n`).join("")}`);
    expect(summary(findings)).toEqual([
      `multiple_job_triggers @${3 + fields.length}: Keep only one of ${named} on job "j": a job can have one, so deploy may fail.`,
    ]);
    expect(findings[0]!.fixHint).toContain("Invalid trigger settings. One of 'schedule', 'trigger' or 'continuous' can be set.");
  });

  test.each([
    ["one alone", [SCHEDULE]],
    ["an empty `schedule:` beside a trigger (deploys)", ["schedule:", TRIGGER]],
    ["a schedule from a variable the preview leaves unresolved", ["schedule: ${var.schedule}", TRIGGER]],
  ])("near miss (multiple_job_triggers): %s is not reported", (_case, fields) => {
    expect(check(`resources:\n  jobs:\n    j:\n${fields.map((f) => `      ${f}\n`).join("")}`)).toEqual([]);
  });

  test("points at the key of the one written last", () => {
    const findings = check(`resources:\n  jobs:\n    j:\n      trigger:\n        periodic: { interval: 1, unit: DAYS }\n      schedule:\n        quartz_cron_expression: "0 0 1 * * ?"\n`);
    expect(findings[0]!.location?.line).toBe(6);
  });

  test("a trigger the picked target adds points at the target's", () => {
    const text = `
resources:
  jobs:
    j:
      ${SCHEDULE}
targets:
  prod:
    resources:
      jobs:
        j:
          ${TRIGGER}
`;
    const resolved = { j: { schedule: {}, trigger: {} } };
    expect(summary(check(text, { activeTarget: "prod" }, resolved))).toEqual([
      'multiple_job_triggers @11: Keep only one of schedule and trigger on job "j": a job can have one, so deploy may fail.',
    ]);
  });
});

describe("invalid_job_parameter_name", () => {
  const job = (name: string) => `resources:\n  jobs:\n    j:\n      parameters:\n        - name: ${name}\n          default: x\n`;

  test.each([["a space", "'bad name'"], ["a dollar", "'a$b'"], ["an accented letter", "café"]])("%s fails deploy", (_case, name) => {
    const findings = check(job(name));
    expect(kinds(findings)).toEqual(["invalid_job_parameter_name"]);
    expect(findings[0]!.location?.line).toBe(5);
    expect(findings[0]!.fixHint).toContain("only alphanumeric, -, _ and . characters are permitted");
  });

  test.each([["letters, digits, - _ .", "a_b-c.d"], ["a leading dot", "'.a'"], ["a number", "1"], ["a variable", "${var.name}"]])(
    "near miss (invalid_job_parameter_name): %s deploys",
    (_case, name) => expect(check(job(name))).toEqual([]),
  );

  test("a name from a variable is checked as it resolves", () => {
    const findings = check(job("${var.name}"), { resolve: (value) => (value === "${var.name}" ? "bad name" : undefined) });
    expect(summary(findings)).toEqual([
      'invalid_job_parameter_name @5: Rename job parameter "bad name": names can only use letters, digits, "-", "_" and ".", so deploy may fail.',
    ]);
  });

  test("a name the picked target declares points at the target's list", () => {
    const text = `
resources:
  jobs:
    j:
      parameters: [{ name: ok, default: x }]
targets:
  prod:
    resources:
      jobs:
        j:
          parameters:
            - name: bad name
`;
    const resolved = { j: { parameters: [{ name: "ok" }, { name: "bad name" }] } };
    expect(check(text, { activeTarget: "prod" }, resolved)[0]!.location?.line).toBe(12);
  });
});

describe("invalid_task_key", () => {
  const job = (key: string) => `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: ${key}\n          ${NB}\n`;

  test.each([["a trailing space", "'load '"], ["a dot", "lo.ad"], ["an accented letter", "café"]])("%s fails deploy", (_case, key) => {
    const findings = check(job(key));
    expect(kinds(findings)).toEqual(["invalid_task_key"]);
    expect(findings[0]!.location?.line).toBe(5);
    expect(findings[0]!.fixHint).toContain("Only alphanumeric, - and _ characters are permitted.");
  });

  test.each([
    ["letters, digits, - and _", "lo-ad_1"],
    ["only a dash", "'-'"],
    ["a number", "1"],
    ["a variable", "${var.key}"],
    ["100 characters", "k".repeat(100)],
  ])(
    "near miss (invalid_task_key): %s deploys",
    (_case, key) => expect(check(job(key))).toEqual([]),
  );

  test("an empty key fails deploy", () => {
    const findings = check(job('""'));
    expect(summary(findings)).toEqual(['invalid_task_key @5: Give the task in job "j" a task key: deploy may fail when it is empty.']);
    expect(findings[0]!.fixHint).toContain("Missing required field: settings.tasks.task_key.");
  });

  test("a key over 100 characters fails deploy", () => {
    const findings = check(job("k".repeat(101)));
    expect(summary(findings)).toEqual([
      `invalid_task_key @5: Shorten task key "${"k".repeat(24)}…": it has 101 characters and the limit is 100, so deploy may fail.`,
    ]);
    expect(findings[0]!.fixHint).toContain("exceeds the maximum allowed length of 100 characters.");
  });

  test("a key from a variable keeps the graph's name for the task", () => {
    // The graph names the task `${var.key}`, as the structural preview prints it; the check uses the value.
    const findings = check(job("${var.key}"), { resolve: (value) => (value === "${var.key}" ? "bad key" : undefined) });
    expect(findings.map((f) => [f.kind, f.taskKey, f.title])).toEqual([
      ["invalid_task_key", "${var.key}", 'Rename task "bad key": task keys can only use letters, digits, "-" and "_", so deploy may fail.'],
    ]);
  });

  test("a for-each task's inner task is checked, and belongs to the outer task", () => {
    const findings = check(`
resources:
  jobs:
    j:
      tasks:
        - task_key: loop
          for_each_task:
            inputs: "[1]"
            task:
              task_key: in ner
              ${NB}
`);
    expect(findings.map((f) => [f.kind, f.taskKey, f.location?.line])).toEqual([["invalid_task_key", "loop", 10]]);
    expect(findings[0]!.title).toContain('Rename task "in ner"');
  });

  test("a task whose key the preview leaves as a variable still has its other settings checked", () => {
    // The structural preview prints `task_key: ${var.key}` as written; the graph names the task by that text.
    const findings = check(`
resources:
  jobs:
    j:
      tasks:
        - task_key: \${var.key}
          for_each_task:
            inputs: 'not json'
            task:
              task_key: bad key
              ${NB}
`);
    expect(findings.map((f) => [f.kind, f.taskKey, f.location?.line])).toEqual([
      ["invalid_task_key", "${var.key}", 10],
      ["for_each_inputs_not_array", "${var.key}", 8],
    ]);
  });
});

describe("depends_on_both_outcomes (#918)", () => {
  const job = (dependsOn: string, extra = "") => `
resources:
  jobs:
    j:
      tasks:
        - task_key: gate
          condition_task: { op: EQUAL_TO, left: x, right: x }
        - task_key: other_gate
          condition_task: { op: EQUAL_TO, left: x, right: y }
        - task_key: on_true
          depends_on: [{ task_key: gate, outcome: "true" }]
          ${NB}
        - task_key: on_false
          depends_on: [{ task_key: gate, outcome: "false" }]
          ${NB}
        - task_key: down
          depends_on:
${dependsOn}
          ${extra}
          ${NB}
`;

  test("a task waiting on both outcomes of one condition is flagged, at the second outcome", () => {
    const findings = check(job('            - { task_key: gate, outcome: "true" }\n            - { task_key: gate, outcome: "false" }'));
    expect(summary(findings)).toEqual([
      'depends_on_both_outcomes @19: Depend on one outcome of "gate" in task "down": waiting on both, it may never run.',
    ]);
    expect(findings[0]!.fixHint).toContain("Excluded because its conditional dependency on gate was not met");
    expect(findings[0]!.fixHint).toContain("AT_LEAST_ONE_SUCCESS");
  });

  test("run_if does not help: it is still flagged with ALL_DONE", () => {
    const findings = check(job('            - { task_key: gate, outcome: "false" }\n            - { task_key: gate, outcome: "true" }', "run_if: ALL_DONE"));
    expect(kinds(findings)).toEqual(["depends_on_both_outcomes"]);
  });

  test.each([
    ["one outcome twice", '            - { task_key: gate, outcome: "true" }\n            - { task_key: gate, outcome: "true" }'],
    ["one outcome each of two conditions", '            - { task_key: gate, outcome: "true" }\n            - { task_key: other_gate, outcome: "false" }'],
    ["a task from each branch (the fix)", "            - { task_key: on_true }\n            - { task_key: on_false }"],
  ])("near miss (depends_on_both_outcomes): %s", (_case, dependsOn) => {
    expect(kinds(check(job(dependsOn, "run_if: AT_LEAST_ONE_SUCCESS"))).filter((kind) => kind === "depends_on_both_outcomes")).toEqual([]);
  });

  test("a misspelled second outcome is invalid_outcome only", () => {
    expect(kinds(check(job('            - { task_key: gate, outcome: "true" }\n            - { task_key: gate, outcome: "False" }')))).toEqual(["invalid_outcome"]);
  });
});

describe("outcome_missing (#945)", () => {
  const job = (dependency: string, upstream = "condition_task: { op: EQUAL_TO, left: x, right: x }") => `
resources:
  jobs:
    j:
      tasks:
        - task_key: up
          ${upstream}
        - task_key: down
          depends_on:
            - ${dependency}
          ${NB}
`;

  test("a dependency on a condition with no outcome fails deploy, at its task_key", () => {
    const findings = check(job("task_key: up"));
    expect(summary(findings)).toEqual([
      'outcome_missing @10: Add outcome "true" or "false" to the dependency on "up": it is an if/else task, so deploy may fail without one.',
    ]);
    expect(findings[0]!.fixHint).toContain("does not specify an outcome");
  });

  test.each([
    ["a dependency on a task that is not a condition", "task_key: up", NB],
    ["a dependency on a condition with an outcome", 'task_key: up\n              outcome: "false"', undefined],
  ])("near miss (outcome_missing): %s", (_case, dependency, upstream) => {
    expect(kinds(check(upstream ? job(dependency, upstream) : job(dependency)))).toEqual([]);
  });
});

describe("outcome_without_condition and invalid_outcome", () => {
  const job = (outcome: string, upstream = "condition_task: { op: EQUAL_TO, left: x, right: x }") => `
resources:
  jobs:
    j:
      tasks:
        - task_key: up
          ${upstream}
        - task_key: down
          depends_on:
            - task_key: up
              outcome: ${outcome}
          ${NB}
`;

  test("an outcome on a task that is not a condition fails deploy", () => {
    const findings = check(job('"true"', NB));
    expect(summary(findings)).toEqual([
      'outcome_without_condition @11: Remove outcome "true" from the dependency on "up": only an if/else condition task has an outcome, so deploy may fail.',
    ]);
    expect(findings[0]!.fixHint).toContain("Outcomes can only be specified for if/else condition dependencies.");
  });

  test.each([["maybe", '"maybe"'], ["a capital letter", '"True"']])("%s on a condition task fails deploy", (_case, outcome) => {
    const findings = check(job(outcome));
    expect(kinds(findings)).toEqual(["invalid_outcome"]);
    expect(findings[0]!.fixHint).toContain('Valid values are "true" and "false"');
  });

  test.each([
    ['"true"', '"true"'],
    ['"false"', '"false"'],
    ["unquoted true (the CLI reads it as \"true\")", "true"],
    ["a variable", "${var.outcome}"],
  ])("near miss (invalid_outcome): %s on a condition task deploys", (_case, outcome) => expect(check(job(outcome))).toEqual([]));

  test("near miss (outcome_without_condition): a dependency on a task that is not a condition, with no outcome, deploys", () => {
    const text = `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: up\n          ${NB}\n        - task_key: down\n          depends_on: [{ task_key: up }]\n          ${NB}\n`;
    expect(check(text)).toEqual([]);
  });

  test("an outcome the picked target writes again points at the target's, not the job's valid one", () => {
    const text = `
resources:
  jobs:
    j:
      tasks:
        - task_key: up
          condition_task: { op: EQUAL_TO, left: x, right: x }
        - task_key: down
          depends_on: [{ task_key: up, outcome: "true" }]
          ${NB}
targets:
  prod:
    resources:
      jobs:
        j:
          tasks:
            - task_key: down
              depends_on: [{ task_key: up, outcome: "True" }]
`;
    // As `bundle validate -t prod` printed it on CLI v1.28.0: the target's entry is added after the job's.
    const resolved = {
      j: {
        tasks: [
          { task_key: "up", condition_task: {} },
          { task_key: "down", depends_on: [{ task_key: "up", outcome: "true" }, { task_key: "up", outcome: "True" }], notebook_task: { notebook_path: "./nb.py" } },
        ],
      },
    };
    const findings = check(text, { activeTarget: "prod" }, resolved);
    expect(findings.map((f) => [f.kind, f.location?.line])).toEqual([["invalid_outcome", 18]]);
  });

  const twice = (first: string, second: string) => `
resources:
  jobs:
    j:
      tasks:
        - task_key: up
          condition_task: { op: EQUAL_TO, left: x, right: x }
        - task_key: down
          depends_on:
            - { task_key: up, outcome: ${first} }
            - { task_key: up, outcome: ${second} }
          ${NB}
`;

  test("a second dependency on the same task points at its own line", () => {
    expect(check(twice('"true"', '"True"')).map((f) => [f.kind, f.location?.line])).toEqual([["invalid_outcome", 11]]);
  });

  test("two wrong outcomes on the same task are two findings, told apart", () => {
    const findings = check(twice('"TRUE"', '"True"'));
    expect(findings.map((f) => [f.kind, f.location?.line])).toEqual([
      ["invalid_outcome", 10],
      ["invalid_outcome", 11],
    ]);
    expect(new Set(findings.map((f) => f.subject)).size).toBe(2);
  });

  test("a variable or an unknown upstream task is not judged", () => {
    expect(check(job("${var.outcome}", NB))).toEqual([]);
    expect(check(job('"true"').replace("task_key: up\n          condition", "task_key: other\n          condition"))).toEqual([]);
  });
});

describe("tasks that share a key", () => {
  // The CLI merges them into one task, the later settings winning (CLI v1.28.0: deploy fails
  // with the later inputs "not json", and deploys with the later inputs "[1]").
  const tasks = (first: string, second: string) => `
resources:
  jobs:
    j:
      tasks:
        - task_key: loop
          for_each_task: { inputs: '${first}', task: { task_key: i, ${NB} } }
        - task_key: loop
          for_each_task: { inputs: '${second}', task: { task_key: i, ${NB} } }
`;

  test("the later task's inputs are the ones checked, at its line", () => {
    expect(check(tasks("[1]", "not json")).map((f) => [f.kind, f.location?.line])).toEqual([["for_each_inputs_not_array", 9]]);
  });

  test("a later task that fixes the inputs leaves no error", () => {
    expect(check(tasks("not json", "[1]"))).toEqual([]);
  });

  test("their dependencies are joined", () => {
    const findings = check(`
resources:
  jobs:
    j:
      tasks:
        - task_key: up
          condition_task: { op: EQUAL_TO, left: x, right: x }
        - task_key: down
          depends_on: [{ task_key: up, outcome: "true" }]
        - task_key: down
          depends_on: [{ task_key: up, outcome: "True" }]
          ${NB}
`);
    expect(findings.map((f) => [f.kind, f.location?.line])).toEqual([["invalid_outcome", 11]]);
  });
});

describe("for_each_inputs_too_long", () => {
  const job = (inputs: string) =>
    `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: loop\n          for_each_task:\n            inputs: '${inputs}'\n            task: { task_key: i, ${NB} }\n`;
  // ["xxx…"]: 4 characters around the text.
  const list = (length: number) => JSON.stringify(["x".repeat(length - 4)]);

  test("over 5000 characters fails deploy", () => {
    const findings = check(job(list(5001)));
    expect(summary(findings)).toEqual([
      'for_each_inputs_too_long @7: Shorten the inputs of task "loop": they have 5001 characters and the limit is 5000, so deploy may fail.',
    ]);
    expect(findings[0]!.fixHint).toContain("Invalid inputs: cannot exceed 5000 characters");
  });

  test("near miss (for_each_inputs_too_long): 5000 characters deploys", () => expect(check(job(list(5000)))).toEqual([]));

  test("text that is long and not an array is reported once, as not an array", () => {
    expect(kinds(check(job("x".repeat(5001))))).toEqual(["for_each_inputs_not_array"]);
  });
});

describe("for_each_run_job_concurrency", () => {
  const bundle = (concurrency: string | undefined, childExtra: string, inputs = '["a", "b"]') =>
    [
      "resources:",
      "  jobs:",
      "    child:",
      childExtra,
      "      tasks:",
      `        - task_key: work`,
      `          ${NB}`,
      "    parent:",
      "      tasks:",
      "        - task_key: loop",
      "          for_each_task:",
      `            inputs: '${inputs}'`,
      concurrency === undefined ? "" : `            concurrency: ${concurrency}`,
      "            task:",
      "              task_key: call_child",
      "              run_job_task:",
      "                job_id: ${resources.jobs.child.id}",
      "",
    ]
      .filter((line) => line !== "")
      .join("\n") + "\n";

  test("flags concurrency above child max_concurrent_runs when queueing is off", () => {
    const findings = check(bundle("2", "      max_concurrent_runs: 1\n      queue:\n        enabled: false"));
    expect(summary(findings)).toEqual([
      'for_each_run_job_concurrency @15: Lower concurrency on task "loop" (2) or turn queueing on for job "child": iterations past 1 may be skipped and fail the loop.',
    ]);
    expect(findings[0]!.fixHint).toContain("MAXIMUM_CONCURRENT_RUNS_REACHED");
  });

  test("defaults child max_concurrent_runs to 1 when omitted", () => {
    expect(kinds(check(bundle("2", "      queue:\n        enabled: false")))).toEqual(["for_each_run_job_concurrency"]);
  });

  test("near miss (for_each_run_job_concurrency): queueing on (default) waits and succeeds", () => {
    expect(check(bundle("2", "      max_concurrent_runs: 1"))).toEqual([]);
    expect(check(bundle("2", "      max_concurrent_runs: 1\n      queue:\n        enabled: true"))).toEqual([]);
  });

  test("near miss (for_each_run_job_concurrency): concurrency equal to max_concurrent_runs succeeds", () => {
    expect(check(bundle("2", "      max_concurrent_runs: 2\n      queue:\n        enabled: false"))).toEqual([]);
  });

  test.each(["[]", '["a"]', '["a", "b"]'])("near miss (for_each_run_job_concurrency): input count fits the child limit: %s", (inputs) => {
    expect(check(bundle("10", "      max_concurrent_runs: 2\n      queue:\n        enabled: false", inputs))).toEqual([]);
  });

  test("still flags enough inputs to exceed the child limit", () => {
    expect(kinds(check(bundle("10", "      max_concurrent_runs: 2\n      queue:\n        enabled: false", '["a", "b", "c"]')))).toEqual(["for_each_run_job_concurrency"]);
  });

  test.each(["0", '"0"'])("zero child limit %s reports parallel, serial and default concurrency", (maxRuns) => {
    for (const concurrency of ["2", "1", undefined]) {
      const findings = check(bundle(concurrency, `      max_concurrent_runs: ${maxRuns}\n      queue:\n        enabled: false`));
      expect(kinds(findings)).toEqual(["for_each_run_job_concurrency"]);
      expect(findings[0]!.title).toContain("its limit is 0");
      expect(findings[0]!.fixHint).toContain("Raise max_concurrent_runs");
      expect(findings[0]!.fixHint).not.toContain("Set concurrency to 0");
      expect(findings[0]!.location?.line).toBe(concurrency === undefined ? 14 : 15);
    }
  });

  test("near miss (for_each_run_job_concurrency): an empty loop makes no calls even with a zero child limit", () => {
    expect(check(bundle("2", "      max_concurrent_runs: 0\n      queue:\n        enabled: false", "[]"))).toEqual([]);
  });

  test.each(["{{tasks.up.values.items}}", "${var.items}"])("unknown input count retains the concurrency check: %s", (inputs) => {
    // There is no task "up" in this job, which is unknown_task_reference's finding (#926).
    const found = kinds(check(bundle("2", "      max_concurrent_runs: 1\n      queue:\n        enabled: false", inputs)));
    expect(found.filter((kind) => kind !== "unknown_task_reference")).toEqual(["for_each_run_job_concurrency"]);
  });

  // The structural preview doesn't apply targets: a target that changes the child or the
  // parent may give the child enough room, so the preview leaves it to the target check (#1068).
  test.each([
    ["the child", "  targets:\n    dev:\n      resources:\n        jobs:\n          child:\n            max_concurrent_runs: 2\n"],
    ["the parent", "  targets:\n    dev:\n      resources:\n        jobs:\n          parent:\n            name: p\n"],
  ])("near miss (for_each_run_job_concurrency): structural preview, a target changes %s (#1068)", (_case, targetYaml) => {
    const targets = (parse(targetYaml) as { targets: Record<string, unknown> }).targets;
    expect(kinds(check(bundle("2", "      max_concurrent_runs: 1\n      queue:\n        enabled: false"), { targets }))).toEqual([]);
  });

  test("a target that changes another job keeps the preview finding (#1068)", () => {
    const targets = { dev: { resources: { jobs: { other: { name: "o" } } } } };
    expect(kinds(check(bundle("2", "      max_concurrent_runs: 1\n      queue:\n        enabled: false"), { targets }))).toEqual(["for_each_run_job_concurrency"]);
  });

  // Development mode makes a job's limit 4, and presets.jobs_max_concurrent_runs its value,
  // for a job that sets none (CLI v1.31.0). The preview applies neither (#1068).
  const NO_LIMIT = "      queue:\n        enabled: false";
  test.each([
    ["a development target", { targets: { dev: { mode: "development" } } }],
    ["a target preset", { targets: { dev: { presets: { jobs_max_concurrent_runs: 2 } } } }],
    ["a top-level preset", { presets: { jobs_max_concurrent_runs: 2 } }],
    ["a top-level bundle.mode", { bundleMode: "development" }],
    ["a target's bundle.mode", { targets: { dev: { bundle: { mode: "development" } } } }],
  ])("near miss (for_each_run_job_concurrency): structural preview, %s may set the child's limit (#1068)", (_case, options) => {
    expect(check(bundle("2", NO_LIMIT), options)).toEqual([]);
  });

  test("a child's own limit beats a preset, so the preview still judges it (#1068)", () => {
    const options = { targets: { dev: { mode: "development" } }, presets: { jobs_max_concurrent_runs: 4 } };
    expect(kinds(check(bundle("2", "      max_concurrent_runs: 1\n" + NO_LIMIT), options))).toEqual(["for_each_run_job_concurrency"]);
  });

  test("a production target with no preset keeps the preview finding (#1068)", () => {
    expect(kinds(check(bundle("2", NO_LIMIT), { targets: { prod: { mode: "production" } } }))).toEqual(["for_each_run_job_concurrency"]);
  });

  test("checking a target judges its merged settings (#1068)", () => {
    const targets = { dev: { resources: { jobs: { child: { max_concurrent_runs: 2 } } } } };
    const text = bundle("2", "      max_concurrent_runs: 1\n      queue:\n        enabled: false");
    const jobs = (parse(text) as { resources: { jobs: Record<string, any> } }).resources.jobs;
    expect(kinds(check(text, { targets, activeTarget: "dev" }, jobs))).toEqual(["for_each_run_job_concurrency"]);
    jobs.child.max_concurrent_runs = 2;
    expect(check(text, { targets, activeTarget: "dev" }, jobs)).toEqual([]);
  });

  test("skips unresolved variable in concurrency or max_concurrent_runs", () => {
    expect(check(bundle("${var.c}", "      max_concurrent_runs: 1\n      queue:\n        enabled: false"))).toEqual([]);
    expect(check(bundle("2", "      max_concurrent_runs: ${var.m}\n      queue:\n        enabled: false"))).toEqual([]);
  });
});

describe("for_each_inputs_not_array", () => {
  test.each([
    ["not json", "is not valid JSON"],
    ['{"a": 1}', "is not a JSON array"],
    ['"a"', "is not a JSON array"],
    ["[[1, 2]]", "has a list inside the list"],
    ['[[1, 2], {"a": 1}]', "has a list inside the list"],
    ["[null]", "has null in the list"],
    ["[null, 1]", "has null in the list"],
    ['["a", {"k": "v"}]', "mixes objects with plain values"],
    ['["a", 1, 2.5, {"k": "v"}]', "mixes objects with plain values"],
  ])("%s fails deploy", (inputs, problem) => expect(forEachInputsProblem(inputs)).toBe(problem));

  test.each([
    "[1, 2]",
    "[]",
    "  [1, 2]  ",
    "[true, false]",
    '["a", 1]',
    "[1, 2.5]",
    '["a", true]',
    '[{"a": 1}, {"b": [1, 2]}]',
    '[{"a": null}]',
  ])("near miss (for_each_inputs_not_array): %s deploys", (inputs) => expect(forEachInputsProblem(inputs)).toBeUndefined());

  const job = (inputs: string) =>
    `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: loop\n          for_each_task:\n            inputs: '${inputs}'\n            task: { task_key: i, ${NB} }\n`;

  test("is reported at the inputs line", () => {
    expect(summary(check(job("not json")))).toEqual([
      'for_each_inputs_not_array @7: Make the inputs of task "loop" a JSON array, like ["a", "b"]: it is not valid JSON, so deploy may fail.',
    ]);
  });

  test.each(["{{job.parameters.items}}", "{{tasks.up.values.items}}", "${var.items}"])("%s is filled in later, not judged", (inputs) =>
    expect(kinds(check(job(inputs))).filter((kind) => kind === "for_each_inputs_not_array")).toEqual([]),
  );
});

describe("job parameter references", () => {
  test.each([
    ["{{job.parameters.env}}", ["env"]],
    ["{{ job.parameters.env }}", ["env"]],
    ["{{job.parameters.[env]}}", ["env"]],
    ["{{job.parameters.a-b}}", []],
    ["{{job.parameters.`a-b`}}", ["a-b"]],
    ["{{job.parameters.a.b}}", ["a.b"]],
    ["{{job.parameters.[a.b]}}", ["a.b"]],
    ["pre-{{job.parameters.a}}-{{job.parameters.b}}-post", ["a", "b"]],
    ["{{job.id}} {{tasks.up.values.x}}", []],
    ["${job.parameters.env}", []],
  ])("%s refers to %j", (text, names) => expect(jobParameterReferences(text)).toEqual(names));

  const job = (task: string, parameters = "[{ name: env, default: dev }]") =>
    `resources:\n  jobs:\n    j:\n      parameters: ${parameters}\n      tasks:\n        - task_key: a\n${task}`;
  const REF = '"{{job.parameters.nope}}"';

  test.each([
    ["notebook base_parameters", `          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF} } }\n`],
    ["condition left", `          condition_task: { op: EQUAL_TO, left: ${REF}, right: x }\n`],
    ["condition right", `          condition_task: { op: EQUAL_TO, left: x, right: ${REF} }\n`],
    ["Python script parameters", `          spark_python_task: { python_file: ./main.py, parameters: [${REF}] }\n`],
    ["wheel parameters", `          python_wheel_task: { package_name: p, entry_point: e, parameters: [${REF}] }\n`],
    ["wheel named_parameters", `          python_wheel_task: { package_name: p, entry_point: e, named_parameters: { p: ${REF} } }\n`],
    ["SQL parameters", `          sql_task: { warehouse_id: w, file: { path: ./q.sql }, parameters: { p: ${REF} } }\n`],
    ["dbt commands", `          dbt_task: { commands: ["dbt run --vars {{job.parameters.nope}}"] }\n`],
    ["for-each inputs", `          for_each_task: { inputs: ${REF}, task: { task_key: i, ${NB} } }\n`],
    ["the for-each inner task", `          for_each_task: { inputs: "[1]", task: { task_key: i, notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF} } } } }\n`],
  ])("an unknown name in %s fails deploy", (_case, task) => {
    const findings = check(job(task));
    expect(summary(findings)).toEqual(['unknown_job_parameter @7: Job parameter "nope" may not exist.']);
    expect(findings[0]!.fixHint).toContain("refers to an undefined job parameter 'nope'");
    expect(findings[0]!.taskKey).toBe("a");
  });

  test("the fix hint names the inner task, as deploy does", () => {
    const findings = check(job(`          for_each_task: { inputs: "[1]", task: { task_key: inner, notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF} } } } }\n`));
    expect(findings[0]!.fixHint).toContain("in task 'inner'");
  });

  test.each([
    ["a description (deploys)", `          description: ${REF}\n          ${NB}\n`],
    ["a field not tested live", `          spark_jar_task: { main_class_name: M, parameters: [${REF}] }\n`],
  ])("%s is not reported", (_case, task) => expect(check(job(task))).toEqual([]));

  test.each([
    ["a defined name", "{{job.parameters.env}}"],
    ["spaces inside the braces", "{{ job.parameters.env }}"],
    ["brackets", "{{job.parameters.[env]}}"],
    ["another kind of reference", "{{job.id}}"],
  ])("%s deploys", (_case, ref) =>
    expect(check(job(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "${ref}" } }\n`))).toEqual([]),
  );

  test("letter case counts, and a close name is suggested", () => {
    expect(summary(check(job(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "{{job.parameters.Env}}" } }\n`)))).toEqual([
      'unknown_job_parameter @7: Job parameter "Env" may not exist. Did you mean "env"?',
    ]);
  });

  test("a job with no parameters fails too", () => {
    expect(kinds(check(job(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF} } }\n`, "[]")))).toEqual([
      "unknown_job_parameter",
    ]);
  });

  test("a name used twice in a task is reported once", () => {
    const task = `          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF}, q: ${REF} } }\n`;
    expect(kinds(check(job(task)))).toEqual(["unknown_job_parameter"]);
  });

  test("a parameter name the preview can't resolve stops the check", () => {
    const task = `          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF} } }\n`;
    expect(check(job(task, "[{ name: '${var.p}', default: x }]"))).toEqual([]);
    expect(kinds(check(job(task, "[{ name: '${var.p}', default: x }]"), { resolve: () => "other" }))).toEqual(["unknown_job_parameter"]);
    expect(check(job(task, "[{ name: '${var.p}', default: x }]"), { resolve: () => "nope" })).toEqual([]);
  });

  test("a task whose key is a variable keeps the graph's name for it", () => {
    // The graph names the task `${var.key}`, as the structural preview prints it.
    const text = `resources:\n  jobs:\n    j:\n      parameters: [{ name: env, default: dev }]\n      tasks:\n        - task_key: \${var.key}\n          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF} } }\n`;
    const findings = check(text, { resolve: (value) => (value === "${var.key}" ? "load" : undefined) });
    expect(findings.map((f) => [f.kind, f.taskKey])).toEqual([["unknown_job_parameter", "${var.key}"]]);
  });

  test("a parameter a target adds counts", () => {
    const text = job(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: ${REF} } }\n`);
    const resolved = { j: { parameters: [{ name: "env" }, { name: "nope" }], tasks: [{ task_key: "a", notebook_task: { base_parameters: { p: "{{job.parameters.nope}}" } } }] } };
    expect(check(text, { activeTarget: "prod" }, resolved)).toEqual([]);
  });

  test("Run Job references wait when a declared parameter name cannot be resolved", () => {
    const task = `          run_job_task: { job_id: 1, job_parameters: { x: ${REF} } }\n`;
    expect(check(job(task, "[{ name: '${var.p}', default: x }]"))).toEqual([]);
    expect(kinds(check(job(task, "[{ name: '${var.p}', default: x }]"), { resolve: () => "env" }))).toEqual(["run_job_parameter_not_declared"]);
    expect(check(job(task, "[{ name: '${var.p}', default: x }]"), { resolve: () => "nope" })).toEqual([]);
  });

  test("near miss (unknown_job_parameter): a parameter the job defines deploys", () => {
    expect(check(job(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "{{job.parameters.env}}" } }\n`))).toEqual([]);
  });

  // Live, CLI v1.31.0, 2 runs each (#926): an unknown name in backticks fails deploy with
  // "refers to an undefined job parameter"; a defined one deploys and runs.
  test("a name in backticks is checked too", () => {
    expect(summary(check(job("          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: \"{{job.parameters.`evn`}}\" } }\n")))).toEqual([
      'unknown_job_parameter @7: Job parameter "evn" may not exist. Did you mean "env"?',
    ]);
    expect(jobParameterReferences("{{ job.parameters.`a` }} and {{job.parameters.[b]}} and {{job.parameters.c}}")).toEqual(["a", "b", "c"]);
  });

  test("near miss (unknown_job_parameter): a defined name in backticks deploys", () => {
    expect(check(job("          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: \"{{job.parameters.`env`}}\" } }\n"))).toEqual([]);
  });

  test("a dotted name in backticks, not tested live, gets no finding", () => {
    expect(check(job("          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: \"{{job.parameters.`a.b`}}\" } }\n"))).toEqual([]);
  });

  describe("job_parameter_reference_with_dot", () => {
    test("near miss (job_parameter_reference_with_dot): a name with no dot deploys", () => {
      const findings = check(
        job(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "{{job.parameters.a_b}}" } }\n`, "[{ name: a_b, default: x }]"),
      );
      expect(findings).toEqual([]);
    });

    test.each([
      ["a defined dotted name", "{{job.parameters.a.b}}"],
      ["a dotted name in brackets", "{{job.parameters.[a.b]}}"],
      ["a key under a parameter", "{{job.parameters.env.x}}"],
    ])("%s fails deploy", (_case, ref) => {
      const findings = check(
        job(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "${ref}" } }\n`, "[{ name: env, default: x }, { name: a.b, default: x }]"),
      );
      expect(kinds(findings)).toEqual(["job_parameter_reference_with_dot"]);
      expect(findings[0]!.fixHint).toContain("'parameters' is unknown");
    });
  });

  describe("job_parameter_in_default", () => {
    test("a default that uses another job parameter fails deploy, even a defined one", () => {
      const findings = check(job(`          ${NB}\n`, '\n        - { name: env, default: dev }\n        - { name: copy, default: "{{job.parameters.env}}" }'));
      expect(summary(findings)).toEqual([
        'job_parameter_in_default @6: Remove {{job.parameters.env}} from the default of job parameter "copy": a default can\'t use another job parameter, so deploy may fail.',
      ]);
      expect(findings[0]!.fixHint).toContain("is not allowed");
    });

    test("near miss (job_parameter_in_default): another reference in a default deploys", () => {
      expect(check(job(`          ${NB}\n`, '[{ name: id, default: "{{job.id}}" }]'))).toEqual([]);
    });
  });
});

describe("multiple_task_types", () => {
  // With a target picked, the CLI joins the target's task with the base task by task_key, so a
  // different type sits beside the old one (`bundle validate -t t -o json`, CLI v1.28.0,
  // 2026-11-27, #646). Deploy passes and Databricks keeps one of them.
  const PY = "spark_python_task: { python_file: ./s.py }";
  const swap = (base: string, target: string) => `resources:
  jobs:
    j:
      tasks:
        - task_key: a
          ${base}
targets:
  prod:
    resources:
      jobs:
        j:
          tasks:
            - task_key: a
              ${target}
`;
  const merged = (...types: Record<string, unknown>[]) => ({ j: { tasks: [Object.assign({ task_key: "a" }, ...types)] } });

  test.each([
    ["a Python file to a notebook", PY, NB, 14],
    ["a notebook to a Python file", NB, PY, 14],
  ])("a target that swaps %s is reported on the target's line", (_case, base, target, line) => {
    const resolved = merged({ spark_python_task: { python_file: "./s.py" } }, { notebook_task: { notebook_path: "./nb.py" } });
    expect(summary(check(swap(base, target), { activeTarget: "prod" }, resolved))).toEqual([
      `multiple_task_types @${line}: Keep one task type on task "a": it has notebook_task and spark_python_task, and Databricks may run only one.`,
    ]);
  });

  test("near miss (multiple_task_types): a target that changes only the notebook path is not reported", () => {
    const resolved = merged({ notebook_task: { notebook_path: "./nb2.py" } });
    expect(kinds(check(swap(NB, "notebook_task: { notebook_path: ./nb2.py }"), { activeTarget: "prod" }, resolved))).toEqual([]);
  });
});

describe("task_without_type", () => {
  // Live on CLI v1.31.0, Free Edition, 2026-12-10, two runs each (#988): validate passes and
  // deploy stops with "No task defined for load", for both shapes below. The control deploys and runs.
  const JOB = (task: string, targets = "") => `resources:
  jobs:
    j:
      tasks:
        - task_key: load
${task}${targets}`;
  const TARGET = (task: string) => `targets:
  prod:
    resources:
      jobs:
        j:
          tasks:
            - task_key: load
              ${task}
`;

  test.each([
    ["only a task key", ""],
    ["notebook_path beside an empty notebook_task", "          notebook_task:\n          notebook_path: ./nb.py\n"],
    ["settings but no type", "          timeout_seconds: 60\n"],
  ])("a task with %s is reported on its own line", (_case, task) => {
    const findings = check(JOB(task));
    expect(summary(findings)).toEqual(['task_without_type @5: Task "load" has no task type, so deploy may fail.']);
    expect(findings[0]!.fixHint).toContain('Deploy fails with "No task defined for load".');
  });

  test.each([
    ["a notebook task", `          ${NB}\n`],
    ["a task type this list does not have yet", "          brand_new_task: { thing: 1 }\n"],
    ["a task type the preview leaves as a variable", "          notebook_task: ${var.notebook}\n"],
  ])("near miss (task_without_type): %s is not reported", (_case, task) => {
    expect(kinds(check(JOB(task)))).toEqual([]);
  });

  test("near miss (task_without_type): a type written empty, which the CLI leaves out of its output, is not reported", () => {
    // As in the Databricks CLI's own test bundle for required fields: `run_job_task: {}`.
    const resolved = { j: { tasks: [{ task_key: "load" }] } };
    expect(kinds(check(JOB("          run_job_task: {}\n"), {}, resolved))).toEqual([]);
    // The same resolved task with nothing written is reported.
    expect(kinds(check(JOB(""), {}, resolved))).toEqual(["task_without_type"]);
  });

  test("near miss (task_without_type): in the preview, a task a target gives a type is not reported", () => {
    const text = JOB("", TARGET(NB));
    const targets = (sourceFile(text).doc as any).targets;
    expect(kinds(check(text, { targets }))).toEqual([]);
  });

  test("with that target picked, the CLI has merged the type in, so nothing is reported; with another target it is", () => {
    const text = JOB("", TARGET(NB));
    const targets = (sourceFile(text).doc as any).targets;
    const merged = { j: { tasks: [{ task_key: "load", notebook_task: { notebook_path: "./nb.py" } }] } };
    expect(kinds(check(text, { activeTarget: "prod", targets }, merged))).toEqual([]);
    const unmerged = { j: { tasks: [{ task_key: "load" }] } };
    expect(kinds(check(text, { activeTarget: "dev", targets }, unmerged))).toEqual(["task_without_type"]);
  });
});

describe("dollar_job_parameter_reference", () => {
  // Live on CLI v1.28.0 (direct), v1.19.0 and v0.299.0 (Terraform), 2026-11-29, two runs
  // each: deploy fails in any text of a job, even when the parameter exists (#580).
  const JOB = (task: string, jobField = "") => `resources:
  jobs:
    j:
${jobField}      parameters: [{ name: env, default: dev }]
      tasks:
        - task_key: t
${task}`;

  test("in a task parameter, at the value's line", () => {
    const findings = check(JOB(`          notebook_task:\n            notebook_path: ./nb.py\n            base_parameters:\n              p: "\${job.parameters.env}"\n`));
    expect(summary(findings)).toEqual([
      "dollar_job_parameter_reference @10: Write {{job.parameters.env}} instead of ${job.parameters.env}: deploy may fail on the ${...} form.",
    ]);
    expect(findings[0]).toMatchObject({ jobKey: "j", taskKey: "t" });
    expect(findings[0]!.fixHint).toContain("invalid dependency");
  });

  test("in a task description and the job description", () => {
    const findings = check(JOB(`          description: "run \${job.parameters.env}"\n          ${NB}\n`, '      description: "\${job.parameters.env}"\n'));
    expect(summary(findings).map((s) => s.split(":")[0])).toEqual([
      "dollar_job_parameter_reference @4",
      "dollar_job_parameter_reference @8",
    ]);
  });

  // Live on CLI v1.34.0, 2027-01-01, two runs each (#1497).
  test.each(["job.run_id", "job.start_time.iso_date", "tasks.load.values.rows", "tasks.load-all.output.rows[0].id", "task.name", "input", "input.k"])(
    "${%s} is a value of the run, so it needs {{...}}",
    (reference) => {
      const findings = check(JOB(`          notebook_task:\n            notebook_path: ./nb.py\n            base_parameters:\n              p: "a-\${${reference}}"\n`));
      expect(summary(findings)).toEqual([
        `dollar_job_parameter_reference @10: Write {{${reference}}} instead of \${${reference}}: deploy may fail on the \${...} form.`,
      ]);
      expect(findings[0]!.fixHint).not.toContain("has that parameter");
    },
  );

  test("in a condition and in a for-each task's inputs and inner task", () => {
    const findings = check(JOB(`          condition_task: { op: EQUAL_TO, left: "\${tasks.a.values.x}", right: "1" }
        - task_key: each
          for_each_task:
            inputs: "\${tasks.a.values.list}"
            task:
              task_key: one
              notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "\${input}" } }
`));
    expect(findings.filter((f) => f.kind === "dollar_job_parameter_reference").map((f) => [f.subject, f.location?.line])).toEqual([
      ["t#tasks.a.values.x", 7],
      ["each#tasks.a.values.list", 10],
      ["each#input", 13],
    ]);
  });

  test("one finding per name in a task", () => {
    const findings = check(JOB(`          notebook_task:\n            notebook_path: ./nb.py\n            base_parameters: { a: "\${job.parameters.env}", b: "\${job.parameters.env}" }\n`));
    expect(kinds(findings)).toEqual(["dollar_job_parameter_reference"]);
  });

  test.each([
    ["{{job.parameters.env}}", "{{job.parameters.env}}"],
    ["a bundle variable", "${var.env}"],
    ["a resource reference", "${resources.jobs.j.id}"],
    ["a run-time value", "{{job.run_id}} {{tasks.a.values.x}} {{input}}"],
    ["text on purpose", "$${job.run_id}"],
    ["workspace, which is a bundle setting too", "${workspace.file_path}"],
    ["a word that only starts the same", "${jobs.x} ${tasks_dir} ${input_path} ${job-name}"],
    ["what the CLI doesn't take for a reference", "${job.} ${input:-x} ${ job.run_id }"],
    ["the shell's own", "${PATH}"],
  ])("near miss (dollar_job_parameter_reference): %s is not reported", (_case, value) => {
    // The made-up task and the input outside a loop are other findings.
    expect(kinds(check(JOB(`          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "${value}" } }\n`)))).not.toContain("dollar_job_parameter_reference");
  });
});

describe("cluster_setting_dropped on for_each_task inner task", () => {
  test("reports job_cluster_key beside new_cluster on a for_each_task inner task", () => {
    const yaml = `resources:
  jobs:
    j:
      job_clusters:
        - job_cluster_key: shared
          new_cluster: { spark_version: 15.4.x-scala2.12, num_workers: 2 }
      tasks:
        - task_key: loop
          for_each_task:
            inputs: '["a"]'
            task:
              task_key: inner_task
              job_cluster_key: shared
              new_cluster: { spark_version: 15.4.x-scala2.12, num_workers: 1 }
              ${NB}
`;
    const findings = check(yaml);
    expect(summary(findings)).toEqual([
      'cluster_setting_dropped @14: Remove new_cluster or job_cluster_key from task "inner_task": Databricks may keep only job_cluster_key.',
    ]);
  });

  test("reports num_workers beside autoscale on a for_each_task inner task", () => {
    const yaml = `resources:
  jobs:
    j:
      tasks:
        - task_key: loop
          for_each_task:
            inputs: '["a"]'
            task:
              task_key: inner_task
              new_cluster:
                spark_version: 15.4.x-scala2.12
                num_workers: 1
                autoscale: { min_workers: 1, max_workers: 3 }
              ${NB}
`;
    const findings = check(yaml);
    expect(summary(findings)).toEqual([
      'cluster_setting_dropped @12: Remove num_workers or autoscale from task "inner_task"\'s cluster: Databricks may keep only autoscale.',
    ]);
  });
});

// Live, CLI v1.31.0, 2 runs each (#926): a task that doesn't exist in `run_id`, in a notebook's
// parameters and in a condition, fails deploy with "Task 'injest' does not exist"; the same
// reference to a real task deploys and runs.
describe("unknown_task_reference beyond result_state and error_code (#926)", () => {
  const tasks = (ref: string, where: "notebook" | "condition" = "notebook") => `resources:
  jobs:
    j:
      tasks:
        - task_key: ingest
          ${NB}
        - task_key: load
          depends_on: [{ task_key: ingest }]
${where === "notebook"
    ? `          notebook_task: { notebook_path: ./nb.py, base_parameters: { p: "${ref}" } }`
    : `          condition_task: { op: NOT_EQUAL, left: "${ref}", right: "0" }`}
`;

  test.each([
    ["run_id in a notebook's parameters", "{{tasks.injest.run_id}}", "notebook"],
    ["run_id in a condition", "{{tasks.injest.run_id}}", "condition"],
    ["another task field", "{{tasks.injest.execution_count}}", "notebook"],
    ["an output field", "{{tasks.injest.output.first_row.total}}", "notebook"],
    ["a task key in backticks", "{{tasks.`injest`.notebook_path}}", "notebook"],
  ] as const)("%s fails deploy", (_case, ref, where) => {
    const findings = check(tasks(ref, where));
    expect(summary(findings)).toEqual([
      'unknown_task_reference @9: Task reference names "injest", which is not in this job, so deploy may fail. Did you mean "ingest"?',
    ]);
    expect(findings[0]!.fixHint).toContain("Task 'injest' does not exist");
  });

  test("near miss (unknown_task_reference): the same fields on a real task deploy", () => {
    for (const ref of ["{{tasks.ingest.run_id}}", "{{tasks.ingest.output.first_row.total}}", "{{tasks.`ingest`.run_id}}"]) {
      expect(check(tasks(ref))).toEqual([]);
      expect(check(tasks(ref, "condition"))).toEqual([]);
    }
  });

  // Live, CLI v1.31.0, 2 runs each: a task value of a task that doesn't exist fails deploy too,
  // plain and with the key in backticks.
  test.each([
    ["a task value", "{{tasks.injest.values.ready}}"],
    ["a task value with its key in backticks", "{{tasks.injest.values.`ready`}}"],
  ])("%s fails deploy", (_case, ref) => {
    expect(kinds(check(tasks(ref)))).toEqual(["unknown_task_reference"]);
    expect(check(tasks(ref))[0]!.fixHint).toContain(`'tasks.injest.values.`);
  });

  test("a job with git_source is checked the same way", () => {
    const text = tasks("{{tasks.injest.values.ready}}").replace("    j:\n", "    j:\n      git_source: { git_url: https://example.com/r.git, git_provider: gitHub, git_branch: main }\n");
    expect(kinds(check(text))).toEqual(["unknown_task_reference"]);
  });

  test("near miss (unknown_task_reference): a task value of a real task deploys", () => {
    expect(check(tasks("{{tasks.ingest.values.ready}}"))).toEqual([]);
    expect(check(tasks("{{tasks.ingest.values.`ready`}}"))).toEqual([]);
  });

  test("a task's description is not read", () => {
    const text = tasks("{{tasks.ingest.run_id}}").replace("        - task_key: load\n", "        - task_key: load\n          description: \"{{tasks.nope.run_id}}\"\n");
    expect(check(text)).toEqual([]);
  });
});

// Live, CLI v1.33.0, 2026-12-24, two deploys each: deploy reads references in these three settings
// of an AI Function task, with the same messages as elsewhere. The correct job deploys and runs.
describe("references in an AI Function task (#1214)", () => {
  const ai = (table: string, more = "") =>
    `{ ai_classify: { version: "2.1", inline_labels: { labels: [{ name: urgent }, { name: normal }] } }, delta_table: { input_column: response${table} }, output: { catalog: main, schema: ai${more} } }`;
  const job = (task: string, { first = "first", dependsOn, parameters = "[]" }: { first?: string; dependsOn?: string; parameters?: string } = {}) => `resources:
  jobs:
    j:
      parameters: ${parameters}
      tasks:
        - task_key: ${first}
          ai_function_task: ${ai(", table_name: main.ai.tickets")}
        - task_key: second
          depends_on: ${dependsOn ?? `[{ task_key: ${first} }]`}
          ${task}
`;
  const second = (table: string, more?: string) => `ai_function_task: ${ai(table, more)}`;

  test.each([
    ["the table", second(', table_name: "{{tasks.frist.output.table_name}}"')],
    ["the column", second(', table_name: a.b.c').replace("input_column: response", 'input_column: "{{tasks.frist.output.table_name}}"')],
    ["an ID column", second(', table_name: a.b.c, merge_key_columns: ["{{tasks.frist.output.table_name}}"]')],
    ["a task value", second(', table_name: "{{tasks.frist.values.x}}"')],
    ["inside a loop", `for_each_task: { inputs: "[1]", task: { task_key: inner, ${second(', table_name: "{{tasks.frist.output.table_name}}"')} } }`],
  ])("a misspelled task in %s fails deploy", (_where, task) => {
    const findings = check(job(task));
    expect(summary(findings)).toEqual(['unknown_task_reference @10: Task reference names "frist", which is not in this job, so deploy may fail. Did you mean "first"?']);
    expect(findings[0]!.fixHint).toContain("Task 'frist' does not exist.");
  });

  test("an output table of a task it doesn't run after fails deploy, also in a notebook's parameters", () => {
    for (const task of [second(', table_name: "{{tasks.first.output.table_name}}"'), 'notebook_task: { notebook_path: ./nb.py, base_parameters: { t: "{{tasks.first.output.table_name}}" } }']) {
      const findings = check(job(task, { dependsOn: "[]" }));
      expect(summary(findings)).toEqual([
        'task_reference_not_upstream @10: Add "first" to depends_on: task "second" reads its output.table_name without running after it, so deploy may fail.',
      ]);
      expect(findings[0]!.fixHint).toContain("Task 'first' must be a dependency of task 'second'.");
    }
  });

  test("its own output table fails deploy", () => {
    expect(summary(check(job(second(', table_name: "{{tasks.second.output.table_name}}"'))))).toEqual([
      'task_reference_not_upstream @10: Task "second" reads its own output.table_name, so deploy may fail.',
    ]);
  });

  test("a job parameter that isn't declared, or has a dot, fails deploy", () => {
    expect(kinds(check(job(second(', table_name: "{{job.parameters.nope}}"'))))).toEqual(["unknown_job_parameter"]);
    expect(kinds(check(job(second(', table_name: "{{job.parameters.a.b}}"'), { parameters: "[{ name: a.b, default: x }]" })))).toEqual(["job_parameter_reference_with_dot"]);
    expect(kinds(check(job(second(', table_name: "{{input}}"'))))).toEqual(["input_outside_for_each"]);
  });

  test("a hyphen without backticks is passed on as text, also when a job parameter is called table_name", () => {
    const task = second(', table_name: "{{tasks.fir-st.output.table_name}}"');
    expect(kinds(check(job(task, { first: "fir-st" })))).toEqual(["reference_needs_backticks"]);
    expect(kinds(check(job(task, { first: "fir-st", parameters: "[{ name: table_name, default: x }]" })))).toEqual(["reference_needs_backticks"]);
    expect(check(job(second(', table_name: "{{tasks.`fir-st`.output.table_name}}"'), { first: "fir-st" }))).toEqual([]);
  });

  test("near miss (unknown_task_reference, task_reference_not_upstream): a correct chain, direct, indirect and in a loop", () => {
    const table = ', table_name: "{{tasks.first.output.table_name}}"';
    expect(check(job(second(table)))).toEqual([]);
    expect(check(job(`for_each_task: { inputs: "[1]", task: { task_key: inner, ${second(table)} } }`))).toEqual([]);
    expect(check(job(second(', table_name: "{{job.parameters.t}}"'), { parameters: "[{ name: t, default: a.b.c }]" }))).toEqual([]);
    const indirect = job(second(table), { dependsOn: "[{ task_key: mid }]" }) + `        - task_key: mid\n          depends_on: [{ task_key: first }]\n          ${NB}\n`;
    expect(check(indirect)).toEqual([]);
  });

  test("near miss: where deploy doesn't read references, nothing is said", () => {
    const table = ", table_name: a.b.c";
    expect(check(job(second(table, ', table: "{{tasks.frist.output.table_name}}"')))).toEqual([]);
    expect(check(job(second(table).replace("inline_labels", 'instructions: "Use {{tasks.frist.output.table_name}}", inline_labels')))).toEqual([]);
  });
});

describe("isReferenceFieldPath (#926)", () => {
  // Must name the fields referenceFields reads, so a task value of a missing task there is
  // reported once, by unknown_task_reference, and elsewhere by task_value_unknown_task.
  test.each([
    "notebook_task.base_parameters.p",
    "condition_task.left",
    "condition_task.right",
    "spark_python_task.parameters[0]",
    "python_wheel_task.parameters[1]",
    "python_wheel_task.named_parameters.p",
    "sql_task.parameters.p",
    "dbt_task.commands[0]",
    "for_each_task.inputs",
    "ai_function_task.delta_table.table_name",
    "ai_function_task.delta_table.input_column",
    "ai_function_task.delta_table.merge_key_columns[0]",
    "for_each_task.task.ai_function_task.delta_table.table_name",
    "for_each_task.task.notebook_task.base_parameters.p",
  ])("%s is read", (path) => expect(isReferenceFieldPath(path)).toBe(true));

  test.each(["description", "ai_function_task.output.table", "ai_function_task.ai_classify.instructions", "notebook_task.notebook_path", "run_job_task.job_parameters.p", "for_each_task.task.for_each_task.inputs"])(
    "%s is not",
    (path) => expect(isReferenceFieldPath(path)).toBe(false),
  );

  test("each field it names gets unknown_task_reference for a missing task's value", () => {
    const fields = [
      "notebook_task: { notebook_path: ./nb.py, base_parameters: { p: R } }",
      "condition_task: { op: EQUAL_TO, left: R, right: x }",
      "spark_python_task: { python_file: ./a.py, parameters: [R] }",
      "python_wheel_task: { package_name: p, entry_point: e, parameters: [R] }",
      "python_wheel_task: { package_name: p, entry_point: e, named_parameters: { p: R } }",
      "sql_task: { warehouse_id: w, file: { path: ./a.sql }, parameters: { p: R } }",
      "dbt_task: { commands: [R] }",
    ];
    for (const field of fields) {
      const text = `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: a\n          ${field.replace("R", '"{{tasks.nope.values.x}}"')}\n`;
      expect([field, kinds(check(text))]).toEqual([field, ["unknown_task_reference"]]);
    }
  });
});

// Live, CLI v1.31.0, 2026-12-11, two deploys each (#927, #928).
describe("task_reference_not_upstream, input_outside_for_each and condition_task_in_for_each", () => {
  const job = (...tasks: string[]) => `resources:\n  jobs:\n    j:\n      tasks:\n${tasks.join("")}`;
  const task = (key: string, value = "x", deps?: string) =>
    `        - task_key: ${key}\n${deps ? `          depends_on: [{ task_key: ${deps} }]\n` : ""}          notebook_task: { notebook_path: ./nb.py, base_parameters: { v: "${value}" } }\n`;
  const loop = (body: string, deps?: string, inputs = "a") =>
    `        - task_key: loop\n${deps ? `          depends_on: [{ task_key: ${deps} }]\n` : ""}          for_each_task:\n            inputs: '["${inputs}"]'\n            task:\n              task_key: inner\n              ${body}\n`;
  const inner = (value: string) => `notebook_task: { notebook_path: ./nb.py, base_parameters: { v: "${value}" } }`;
  const STATE = "{{tasks.up.result_state}}";

  test.each(["result_state", "error_code", "run_id"])("%s of a task it doesn't run after", (field) => {
    expect(summary(check(job(task("up"), task("r", `{{tasks.up.${field}}}`))))).toEqual([
      `task_reference_not_upstream @8: Add "up" to depends_on: task "r" reads its ${field} without running after it, so deploy may fail.`,
    ]);
  });

  test("a task's own state, loop inputs and an inner task", () => {
    expect(check(job(task("up", STATE)))[0]!.title).toBe('Task "up" reads its own result_state, so deploy may fail.');
    // A reference inside the list also fails for its shape, which is for_each_inputs_not_array's.
    expect(kinds(check(job(task("up"), loop(inner("x"), undefined, STATE))))).toContain("task_reference_not_upstream");
    expect(kinds(check(job(task("up"), loop(inner(STATE)))))).toEqual(["task_reference_not_upstream"]);
  });

  test.each([
    ["a direct dependency", job(task("up"), task("r", STATE, "up"))],
    ["an indirect dependency", job(task("up"), task("mid", "x", "up"), task("r", STATE, "mid"))],
    ["an inner task whose loop runs after it", job(task("up"), loop(inner(STATE), "up"))],
    ["a field that wasn't tested", job(task("up"), task("r", "{{tasks.up.start_time}}"))],
    ["a dependency from a variable", job(task("up"), task("r", STATE, '"${var.first}"'))],
  ])("near miss (task_reference_not_upstream): %s is not reported", (_case, text) => {
    expect(kinds(check(text)).filter((kind) => kind === "task_reference_not_upstream")).toEqual([]);
  });

  test("near miss (task_reference_not_upstream): the preview leaves a job whose target adds depends_on alone", () => {
    const targets = { dev: { resources: { jobs: { j: { tasks: [{ task_key: "r", depends_on: [{ task_key: "up" }] }] } } } } };
    expect(check(job(task("up"), task("r", STATE)), { targets })).toEqual([]);
  });

  test.each(["{{input}}", "{{input.day}}", "{{ input }}"])("%s outside a loop", (ref) => {
    expect(summary(check(job(task("r", ref))))).toEqual([
      `input_outside_for_each @6: Use ${ref} only inside a for-each task: deploy may fail on task "r".`,
    ]);
  });

  test("{{input}} in the loop's own inputs", () => {
    expect(kinds(check(job(loop(inner("x"), undefined, "{{input}}"))))).toContain("input_outside_for_each");
  });

  test.each([
    ["an inner task", job(loop(inner("{{input.day}}")))],
    ["a Run Job value, which deploys", job("        - task_key: r\n          run_job_task: { job_id: 1, job_parameters: { v: \"{{input}}\" } }\n")],
    ["a job parameter named input", job(task("r", "{{job.parameters.input}}"))],
  ])("near miss (input_outside_for_each): %s is not reported", (_case, text) => {
    expect(kinds(check(text)).filter((kind) => kind === "input_outside_for_each")).toEqual([]);
  });

  // Live, CLI v1.31.0, 2026-12-17, twice each (#928): a key missing from an item fails its iteration.
  describe("input_key_not_in_loop_items", () => {
    const items = (list: string, body: string) =>
      `        - task_key: loop\n          for_each_task:\n            inputs: '${list}'\n            task:\n              task_key: inner\n              ${body}\n`;
    const read = (key: string) => inner(`{{input.${key}}}`);
    const A = '[{"a": "1"}]';

    test.each([
      ["a key no item has", items(A, read("b")), "b"],
      ["a key whose letter case differs", items(A, read("A")), "A"],
      ["a key missing from the last item only", items('[{"a": "1", "b": "2"}, {"a": "3"}]', read("b")), "b"],
      ["a key missing from the first item only", items('[{"a": "1"}, {"a": "3", "b": "2"}]', read("b")), "b"],
      ["a Spark Python parameter", items(A, 'spark_python_task: { python_file: ./a.py, parameters: ["{{input.b}}"] }'), "b"],
    ])("%s", (_case, loopTask, key) => {
      const found = check(job(loopTask)).filter((finding) => finding.kind === "input_key_not_in_loop_items");
      expect(found.map((finding) => finding.subject)).toEqual([`${key}#inner`]);
    });

    test("it hints at a one-mistake key, and reports each key once", () => {
      const found = check(job(items('[{"name": "x"}]', inner("{{input.nmae}} {{input.nmae}} {{input.other}}"))));
      const messages = found.filter((finding) => finding.kind === "input_key_not_in_loop_items").map((finding) => finding.title);
      expect(messages).toEqual([
        'Input key "nmae" may not be in every item of the loop. Did you mean "name"?',
        'Input key "other" may not be in every item of the loop.',
      ]);
    });

    test("it suggests only a key every item has", () => {
      const title = (list: string) =>
        check(job(items(list, read("nmae")))).find((finding) => finding.kind === "input_key_not_in_loop_items")!.title;
      expect(title('[{"name": 1}, {"id": 2}]')).toBe('Input key "nmae" may not be in every item of the loop.');
      expect(title('[{"name": 1, "id": 2}, {"name": 3, "id": 4}]')).toBe('Input key "nmae" may not be in every item of the loop. Did you mean "name"?');
      expect(title('[{"nmae.": 1}]')).toBe('Input key "nmae" may not be in every item of the loop.');
    });

    const withTarget = (override: string) =>
      `${job(items(A, read("b")))}targets:\n  dev:\n    resources:\n      jobs:\n        j:\n${override}\n`;
    const targetsOf = (text: string) => (parse(text) as { targets: Record<string, unknown> }).targets;

    test("the preview leaves loop inputs a target replaces alone", () => {
      const text = withTarget('          tasks: [{ task_key: loop, for_each_task: { inputs: \'[{"b": 1}]\' } }]');
      expect(kinds(check(text, { targets: targetsOf(text) }))).not.toContain("input_key_not_in_loop_items");
      expect(kinds(check(text))).toContain("input_key_not_in_loop_items");
    });

    test.each([
      ["a job limit", "          max_concurrent_runs: 2"],
      ["a different loop", "          tasks: [{ task_key: other, for_each_task: { inputs: '[]' } }]"],
      ["the notebook path", "          tasks: [{ task_key: loop, for_each_task: { task: { notebook_task: { notebook_path: ./other.py } } } }]"],
      ["an unrelated notebook parameter", "          tasks: [{ task_key: loop, for_each_task: { task: { notebook_task: { base_parameters: { other: value } } } } }]"],
    ])("the preview still checks the loop when the target overrides %s", (_case, override) => {
      const text = withTarget(override);
      expect(kinds(check(text, { targets: targetsOf(text) }))).toContain("input_key_not_in_loop_items");
    });

    test("the preview skips a notebook parameter a target overrides", () => {
      const text = withTarget("          tasks: [{ task_key: loop, for_each_task: { task: { notebook_task: { base_parameters: { v: fixed } } } } }]");
      expect(kinds(check(text, { targets: targetsOf(text) }))).not.toContain("input_key_not_in_loop_items");
    });

    test("a target can override a loop whose key resolves only in that target", () => {
      const text = withTarget('          tasks: [{ task_key: loop, for_each_task: { inputs: \'[{"b": 1}]\' } }]')
        .replace("- task_key: loop", "- task_key: ${var.loop_key}");
      const resolve = (value: string, target: string | undefined) => value === "${var.loop_key}" && target === "dev" ? "loop" : undefined;
      expect(kinds(check(text, { targets: targetsOf(text), resolve }))).not.toContain("input_key_not_in_loop_items");
    });

    test("oversized inputs get a deploy finding without a run finding", () => {
      const text = job(items(JSON.stringify([{ a: "x".repeat(5_000) }]), read("b")));
      expect(kinds(check(text))).toEqual(["for_each_inputs_too_long"]);
    });

    test("an inner task with conflicting types gets only the task type finding", () => {
      const text = job(items(A, `${read("b")}\n              spark_python_task: { python_file: ./a.py }`));
      expect(kinds(check(text))).toEqual(["multiple_task_types"]);
    });

    test("a Spark Python parameter merged from two definitions points at the failing one", () => {
      const text = [
        "resources:", "  jobs:", "    j:", "      tasks:", "        - task_key: loop", "          for_each_task:",
        "            inputs: '[{\"a\": \"1\"}]'", "            task:", "              task_key: inner", "              spark_python_task:",
        "                python_file: ./a.py", '                parameters: ["{{input.b}}"]',
        "targets:", "  dev:", "    resources:", "      jobs:", "        j:", "          tasks:", "            - task_key: loop",
        "              for_each_task:", "                task:", "                  task_key: inner", "                  spark_python_task:",
        '                    parameters: ["plain", "other"]', "",
      ].join("\n");
      const merged = { j: { tasks: [{ task_key: "loop", for_each_task: { inputs: '[{"a": "1"}]', task: { task_key: "inner", spark_python_task: { python_file: "./a.py", parameters: ["{{input.b}}", "plain", "other"] } } } }] } };
      const found = check(text, { activeTarget: "dev", targets: targetsOf(text) }, merged).filter((finding) => finding.kind === "input_key_not_in_loop_items");
      expect(found.map((finding) => finding.location?.line)).toEqual([12]);

      const variable = text.replace("{{input.b}}", "${var.p}");
      const options = { activeTarget: "dev", targets: targetsOf(variable) };
      const resolved = check(variable, { ...options, resolve: (value) => value === "${var.p}" ? "{{input.b}}" : undefined }, merged);
      expect(resolved.find((finding) => finding.kind === "input_key_not_in_loop_items")?.location?.line).toBe(12);
      const unresolved = check(variable, options, merged);
      expect(unresolved.find((finding) => finding.kind === "input_key_not_in_loop_items")?.location?.line).toBe(7);
    });

    test("a parameter whose source cannot be resolved points at the loop inputs", () => {
      const text = "resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: loop\n          for_each_task:\n            inputs: '[{\"a\": \"1\"}]'\n            task:\n              task_key: inner\n              spark_python_task:\n                python_file: ./a.py\n                parameters: [\"${var.p}\"]\n";
      const merged = { j: { tasks: [{ task_key: "loop", for_each_task: { inputs: '[{"a": "1"}]', task: { task_key: "inner", spark_python_task: { python_file: "./a.py", parameters: ["{{input.b}}"] } } } }] } };
      const found = check(text, {}, merged).filter((finding) => finding.kind === "input_key_not_in_loop_items");
      expect(found.map((finding) => finding.location?.line)).toEqual([7]);
    });

    test.each([
      ["a key every item has", items('[{"a": "1", "b": "2"}, {"b": "3"}]', read("b"))],
      ["a key nested in an item", items('[{"a": {"b": 1}}]', read("a.b"))],
      ["a list of plain values", items('["a"]', read("b"))],
      ["a list with no items", items("[]", read("b"))],
      ["items from a variable", items("${var.items}", read("b"))],
      ["items from another task", items("{{tasks.up.values.items}}", read("b"))],
      ["items with a variable inside", items('[{"a": "${var.x}"}]', read("b"))],
      ["the whole item", items(A, inner("{{input}}"))],
      ["spaces inside the braces, which weren't tested", items(A, inner("{{ input.b }}"))],
      ["a Run Job value, which wasn't tested", items(A, 'run_job_task: { job_id: 1, job_parameters: { v: "{{input.b}}" } }')],
      ["a task outside the loop", job(task("r", "{{input.b}}"))],
    ])("near miss (input_key_not_in_loop_items): %s is not reported", (_case, text) => {
      const body = text.startsWith("resources:") ? text : job(text);
      expect(kinds(check(body)).filter((kind) => kind === "input_key_not_in_loop_items")).toEqual([]);
    });
  });

  test("an if/else task inside a loop", () => {
    expect(summary(check(job(loop("condition_task: { op: EQUAL_TO, left: a, right: a }"))))).toEqual([
      'condition_task_in_for_each @10: Move the if/else task "inner" out of the for-each task: deploy may fail.',
    ]);
  });

  test("near miss (condition_task_in_for_each): an if/else task beside a loop is fine", () => {
    expect(check(job("        - task_key: gate\n          condition_task: { op: EQUAL_TO, left: a, right: a }\n", loop(inner("x"))))).toEqual([]);
  });
});

// Live, CLI v1.34.0, 2026-12-30: src/test/liveRules/probes/for_each_task_in_for_each (#1401).
describe("for_each_task_in_for_each", () => {
  const NOTEBOOK = "notebook_task: { notebook_path: ./nb.py }";
  const INNER = `for_each_task: { inputs: "[1]", task: { task_key: load, ${NOTEBOOK} } }`;
  const job = (key: string, inner: string, inputs = "[1]") =>
    `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: ${key}\n          for_each_task:\n            inputs: '${inputs}'\n            task:\n              task_key: each_day\n              ${inner}\n`;

  test("a loop whose inner task is a loop, at the inner loop", () => {
    const findings = check(job("each_country", INNER));
    expect(summary(findings)).toEqual([
      'for_each_task_in_for_each @10: Move the for-each task "each_day" out of the for-each task: deploy may fail.',
    ]);
    expect(findings[0]).toMatchObject({ taskKey: "each_country" });
    expect(findings[0]!.fixHint).toContain("A task nested in a For each task cannot be another For each task.");
  });

  test("an inner loop that only the picked target adds is at the target's line", () => {
    const base = job("each_country", NOTEBOOK);
    const text = `${base}targets:\n  prod:\n    resources:\n      jobs:\n        j:\n          tasks:\n            - task_key: each_country\n              for_each_task:\n                task:\n                  ${INNER}\n`;
    const merged = (parse(job("each_country", INNER)) as any).resources.jobs;
    expect(check(text)).toEqual([]);
    expect(summary(check(text, { activeTarget: "prod" }, merged))).toEqual([
      'for_each_task_in_for_each @20: Move the for-each task "each_day" out of the for-each task: deploy may fail.',
    ]);
  });

  test.each([
    ["one loop over pairs", job("pairs", NOTEBOOK, '[{"country": "uk", "day": "mon"}]')],
    ["a loop that runs a job, which can hold a loop of its own", job("each_country", "run_job_task: { job_id: 1 }")],
    ["two loops after each other", `${job("first", NOTEBOOK)}        - task_key: second\n          depends_on: [{ task_key: first }]\n          ${INNER}\n`],
    ["an empty for_each_task", job("each_country", `for_each_task:\n              ${NOTEBOOK}`)],
  ])("near miss (for_each_task_in_for_each): %s is not reported", (_case, text) => {
    expect(check(text)).toEqual([]);
  });
});

// Live, CLI v1.31.0, 2026-12-11, twice each (#938).
describe("run_job_unknown_job", () => {
  const job = (id: string) => `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: call\n          run_job_task: { job_id: "${id}" }\n    child:\n      name: c\n`;

  test.each([
    ["${resources.jobs.chld.id}", 'names no job in this bundle, so deploy may fail. Did you mean "child"?'],
    ["${resources.pipelines.pl.id}", "is a pipeline, not a job, so deploy may fail."],
    ["${resources.jobs.child.name}", "is the job's name, not its ID, so deploy may fail."],
    ["${resources.job.child.id}", "should start with resources.jobs, not resources.job, so deploy may fail."],
  ])("%s", (id, why) => {
    expect(summary(check(job(id)))).toEqual([`run_job_unknown_job @6: job_id ${id} ${why}`]);
  });

  // Databricks CLI v1.33.0 words this error differently from older versions, so it isn't quoted (#1244).
  test.each([
    ["${resources.jobs.chld.id}", "Deploy fails because the bundle has no resources.jobs.chld."],
    ["${resources.job.child.id}", "Deploy fails because the bundle has no resources.job.child."],
    ["${resources.jobs.child.name}", 'Deploy fails with "cannot parse "<job name>" as int64".'],
  ])("%s says why deploy fails", (id, fails) => {
    expect(check(job(id))[0]!.fixHint).toBe(`Write \${resources.jobs.<job key>.id} with the key of a job in this bundle. ${fails}`);
  });

  test.each(["${resources.jobs.child.id}", "${resources.jobs.child.job_id}", "123", "${var.child_id}"])(
    "near miss (run_job_unknown_job): %s is not reported", (id) => {
      expect(check(job(id))).toEqual([]);
    });

  test("near miss (run_job_unknown_job): a job a target or Python may add is not reported", () => {
    const targets = { dev: { resources: { jobs: { extra: { name: "e" } } } } };
    expect(check(job("${resources.jobs.extra.id}"), { targets })).toEqual([]);
    expect(check(job("${resources.jobs.extra.id}"), { pythonResources: true })).toEqual([]);
  });
});

// Live, CLI v1.31.0, 2026-12-11, twice each (#919).
describe("conditions comparing numbers", () => {
  const job = (left: string, op = "GREATER_THAN", fallback?: string) =>
    `resources:\n  jobs:\n    j:\n${fallback === undefined ? "" : `      parameters: [{ name: limit, default: ${JSON.stringify(fallback)} }]\n`}      tasks:\n        - task_key: gate\n          condition_task: { op: ${op}, left: ${JSON.stringify(left)}, right: "1" }\n`;
  const LIMIT = "{{job.parameters.limit}}";

  test.each(["abc", "1,000", "1_000", "0x10", "5L", "nan", "inf", "true", "1 000"])("%s written out fails deploy", (value) => {
    expect(summary(check(job(value)))).toEqual([
      `condition_operand_not_number @6: "${value}" is not a number, so deploy may fail: GREATER_THAN compares numbers.`,
    ]);
  });

  test.each(["5", "-3.5", " 5 ", "\t5", "1e3", "+5", ".5", "5.", "007", "NaN", "Infinity", "-Infinity", "5d", "5f", "0x1p3", "", "{{job.id}}", "{{job.id}}x", "${var.limit}"])(
    "near miss (condition_operand_not_number): %j is not reported", (value) => {
      expect(check(job(value))).toEqual([]);
    });

  test("near miss (condition_operand_not_number): EQUAL_TO compares text", () => {
    expect(check(job("abc", "EQUAL_TO"))).toEqual([]);
  });

  test("a default that is not a number", () => {
    expect(summary(check(job(LIMIT, "LESS_THAN", "abc")))).toEqual([
      'condition_default_not_number @7: Job parameter "limit" defaults to "abc", which is not a number: the run may fail.',
    ]);
  });

  test.each(["5", "5d", "", "{{job.id}}"])("near miss (condition_default_not_number): default %j is not reported", (fallback) => {
    expect(check(job(LIMIT, "LESS_THAN", fallback))).toEqual([]);
  });
  // Live (CLI v1.31.0, #1070): brackets and backticks read the parameter and fail the same way.
  test.each(["{{job.parameters.[limit]}}", "{{job.parameters.`limit`}}", "{{ job.parameters.[limit] }}"])("a default that is not a number, read as %s (#1070)", (left) => {
    expect(kinds(check(job(left, "LESS_THAN", "abc")))).toEqual(["condition_default_not_number"]);
  });

  test.each(["{{job.parameters.[limit]}}", "{{job.parameters.`limit`}}"])("near miss (condition_default_not_number): %s with a number default (#1070)", (left) => {
    expect(check(job(left, "LESS_THAN", "5"))).toEqual([]);
  });

  // Live (#1070): a dotted name deploys in backticks and the run fails; in brackets deploy fails,
  // which job_parameter_reference_with_dot reports, so no run warning on top.
  test("dotted names: backticks get the run warning, brackets only the deploy one (#1070)", () => {
    const dotted = (left: string) => `resources:\n  jobs:\n    j:\n      parameters: [{ name: a.bad, default: "abc" }]\n      tasks:\n        - task_key: gate\n          condition_task: { op: LESS_THAN, left: ${JSON.stringify(left)}, right: "1" }\n`;
    expect(kinds(check(dotted("{{job.parameters.`a.bad`}}")))).toEqual(["condition_default_not_number"]);
    expect(kinds(check(dotted("{{job.parameters.[a.bad]}}")))).toEqual(["job_parameter_reference_with_dot"]);
  });

  test("near miss (condition_default_not_number): a bracketed name the job doesn't have (#1070)", () => {
    expect(kinds(check(job("{{job.parameters.[other]}}", "LESS_THAN", "abc"))).filter((kind) => kind === "condition_default_not_number")).toEqual([]);
  });
});

// Live, CLI v1.31.0, 2026-12-14, two deploys each (#916): the CLI warns only on a real target.
describe("condition op and operands in the preview", () => {
  const job = (condition: string) =>
    `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: gate\n          condition_task: ${condition}\n`;

  test.each(["EQUALS", "equal_to", '" EQUAL_TO "'])("op %s fails deploy", (op) => {
    expect(summary(check(job(`{ op: ${op}, left: a, right: a }`)))).toEqual([
      `condition_op_invalid @6: "${op.replace(/"/g, "")}" isn't a condition op, so deploy may fail.`,
    ]);
  });

  test("no op fails deploy", () => {
    expect(kinds(check(job("{ left: a, right: a }")))).toEqual(["condition_op_invalid"]);
  });

  test.each(["left", "right"])("no %s compares against an empty value", (side) => {
    const other = side === "left" ? "right" : "left";
    expect(summary(check(job(`{ op: EQUAL_TO, ${other}: a }`)))).toEqual([
      `condition_operand_missing @6: This condition has no ${side}, so it may compare against an empty value.`,
    ]);
  });

  test("near miss: the six ops, an empty operand written out", () => {
    for (const op of ["EQUAL_TO", "NOT_EQUAL", "GREATER_THAN", "GREATER_THAN_OR_EQUAL", "LESS_THAN", "LESS_THAN_OR_EQUAL"]) {
      expect(check(job(`{ op: ${op}, left: "1", right: "2" }`))).toEqual([]);
    }
    expect(check(job('{ op: EQUAL_TO, left: a, right: "" }'))).toEqual([]);
  });

  test("an op from a variable is checked as it resolves", () => {
    const resolve = (value: string) => value.replace("${var.op}", "EQUALS");
    expect(summary(check(job('{ op: "${var.op}", left: a, right: a }'), { resolve }))).toEqual([
      'condition_op_invalid @6: ${var.op} is "EQUALS", which isn\'t a condition op, so deploy may fail.',
    ]);
  });

  test("near miss: an op from a variable that resolves to a valid op, or can't be resolved", () => {
    const valid = (value: string) => value.replace("${var.op}", "EQUAL_TO");
    expect(check(job('{ op: "${var.op}", left: a, right: a }'), { resolve: valid })).toEqual([]);
    expect(check(job('{ op: "${var.op}", left: a, right: a }'), { resolve: () => undefined })).toEqual([]);
    expect(check(job('{ op: "${var.op}", left: a, right: a }'))).toEqual([]);
  });

  test("near miss: a real target is left to the CLI's own warnings", () => {
    expect(check(job("{ op: EQUALS }"), { activeTarget: "dev" })).toEqual([]);
  });

  test("near miss: a target that writes the job may set the condition", () => {
    const targets = { dev: { resources: { jobs: { j: { tasks: [] } } } } };
    expect(check(job("{ op: EQUALS }"), { targets })).toEqual([]);
  });
});

// Read back live on CLI v1.33.0, 2026-12-24: src/test/liveRules/probes/multiple_trigger_types_job_completion.
describe("a job_completion trigger beside another type (#1215)", () => {
  const COMPLETION = "job_completion: { jobs: [{ workspace_id: '1', job_id: '2' }] }";
  const job = (lines: string[]) => check(`resources:\n  jobs:\n    j:\n${lines.map((l) => `      ${l}\n`).join("")}`);

  test.each(["periodic: { interval: 1, unit: DAYS }", "file_arrival: { url: /Volumes/a/b/c/ }", "table_update: { table_names: [a.b.c] }"])(
    "in one trigger with %s, one of the two is dropped, and the fix keeps both",
    (other) => {
      const findings = job(["trigger:", `  ${other}`, `  ${COMPLETION}`]);
      expect(summary(findings)).toEqual([
        `multiple_trigger_types @4: Job "j" sets multiple trigger types: ${other.split(":")[0]} and job_completion. Databricks may keep only one.`,
      ]);
      expect(findings[0]!.fixHint).toMatch(/^Give each its own entry in the triggers list \(Beta\) to keep them all/);
    },
  );

  test("near miss (multiple_trigger_types): job_completion alone, or with a pause and a SQL condition", () => {
    expect(job(["trigger:", `  ${COMPLETION}`])).toEqual([]);
    expect(job(["trigger:", "  pause_status: PAUSED", "  sql_condition: { sql_query: SELECT 1 }", `  ${COMPLETION}`])).toEqual([]);
  });

  test("near miss (multiple_trigger_types): each type in its own entry of triggers", () => {
    expect(job(["triggers:", "  - periodic: { interval: 1, unit: DAYS }", `  - ${COMPLETION}`])).toEqual([]);
  });
});

// Every field was deployed live on CLI v1.33.0, 2026-12-24, and what a task got was read back.
describe("date arithmetic a job can't work out (#1216)", () => {
  const TEXT = "{{job.start_time - 1.day.iso_date}}";
  const REFUSED = "{{(job.start_time - 1day).iso_date}}";
  const RIGHT = "{{(job.start_time - 1.day).iso_date}}";
  const job = (task: string, parameters = "") => check(`resources:\n  jobs:\n    j:\n${parameters}      tasks:\n        - task_key: t\n          ${task}\n`);
  const FIELDS = (value: string): [string, string][] => [
    ["a notebook parameter", `notebook_task: { notebook_path: ./a, base_parameters: { d: "${value}" } }`],
    ["a Python script's parameter", `spark_python_task: { python_file: ./a.py, parameters: ["${value}"] }`],
    ["a SQL parameter", `sql_task: { warehouse_id: w, file: { path: ./a.sql }, parameters: { d: "${value}" } }`],
    ["a wheel's parameter", `python_wheel_task: { package_name: a, entry_point: b, parameters: ["${value}"] }`],
    ["a wheel's named parameter", `python_wheel_task: { package_name: a, entry_point: b, named_parameters: { d: "${value}" } }`],
    ["a dbt command", `dbt_task: { commands: ["dbt run --vars ${value}"] }`],
    ["a loop's inner task", `for_each_task: { inputs: "[1]", task: { task_key: i, notebook_task: { notebook_path: ./a, base_parameters: { d: "${value}" } } } }`],
  ];

  test.each(FIELDS(TEXT))("%s gets the text", (_field, task) => {
    expect(summary(job(task))).toEqual([`date_arithmetic_passed_as_text @6: ${TEXT} may be passed on as plain text, not as a date. Did you mean ${RIGHT}?`]);
  });

  test.each(FIELDS(REFUSED))("deploy refuses %s", (_field, task) => {
    expect(summary(job(task))).toEqual([`invalid_date_arithmetic @6: ${REFUSED} may make deploy fail: Databricks can't work out this date. Did you mean ${RIGHT}?`]);
  });

  test.each(FIELDS(RIGHT))("near miss (invalid_date_arithmetic, date_arithmetic_passed_as_text): the right form in %s", (_field, task) => {
    expect(job(task)).toEqual([]);
  });

  test.each(["left", "right"])("a condition's %s side refuses the text too", (side) => {
    const findings = job(`condition_task: { op: EQUAL_TO, ${side}: "${TEXT}", ${side === "left" ? "right" : "left"}: x }`);
    expect(kinds(findings)).toEqual(["invalid_date_arithmetic"]);
    expect(findings[0]!.fixHint).toBe(`Write ${RIGHT}. Deploy fails with "'${TEXT}' is unknown."`);
  });

  test("a Run Job parameter deploys: the other job gets the text, or the run fails", () => {
    const call = (value: string) => job(`run_job_task: { job_id: 1, job_parameters: { d: "${value}" } }`)[0]!;
    expect([call(TEXT).kind, call(REFUSED).kind]).toEqual(["date_arithmetic_passed_as_text", "invalid_date_arithmetic"]);
    expect(call(REFUSED).title).toContain("may make the run fail");
    expect(call(REFUSED).fixHint).toContain('Deploy passes, then task "t" fails with "Unexpected error while resolving references".');
    expect(job(`run_job_task: { job_id: 1, job_parameters: { d: "${RIGHT}" } }`)).toEqual([]);
  });

  test("a job parameter's default is read too, on its own line", () => {
    const defaults = (value: string) => job("notebook_task: { notebook_path: ./a }", `      parameters:\n        - name: day\n          default: "${value}"\n`);
    expect(defaults(TEXT).map(({ kind, taskKey, location }) => [kind, taskKey, location?.line])).toEqual([["date_arithmetic_passed_as_text", undefined, 6]]);
    expect(kinds(defaults(REFUSED))).toEqual(["invalid_date_arithmetic"]);
    expect(defaults(RIGHT)).toEqual([]);
  });

  test("near miss (date_arithmetic_passed_as_text): a job parameter of the same name replaces the text; deploy still refuses a refused form", () => {
    const named = (value: string) => job(`notebook_task: { notebook_path: ./a, base_parameters: { d: "${value}" } }`, "      parameters: [{ name: d, default: x }]\n");
    expect(named(TEXT)).toEqual([]);
    expect(kinds(named(REFUSED))).toEqual(["invalid_date_arithmetic"]);
  });

  test("the same mistake in two parameters of a task is told once, and the fix fits the mistake", () => {
    const hint = (value: string) => job(`notebook_task: { notebook_path: ./a, base_parameters: { d: "${value}", e: "${value}" } }`).map(({ fixHint }) => fixHint);
    expect(hint("{{job.parameters.x - 1.day}}")).toEqual([expect.stringMatching(/^Read the job parameter in the task's code and shift the date there/)]);
    expect(hint("{{(job.start_time - {{job.id}}.days).iso_date}}")).toEqual([expect.stringMatching(/^Write the number itself/)]);
    expect(hint("{{(job.start_time - 1.day - 1.hour).iso_date}}")).toEqual([expect.stringMatching(/^Write it like \{\{\(job\.start_time - 1\.day\)\.iso_date\}\}/)]);
  });

  test("near miss: a reference inside a loop's list is told once, by the loop's own finding", () => {
    for (const value of [TEXT, REFUSED]) expect(kinds(job(`for_each_task: { inputs: '["${value}"]', task: { task_key: i, notebook_task: { notebook_path: ./a } } }`))).toEqual(["for_each_inputs_not_array"]);
  });

  test("near miss: a task's description is only text", () => {
    expect(job(`description: "${REFUSED}"\n          notebook_task: { notebook_path: ./a }`)).toEqual([]);
  });
});

describe("the triggers list (#261)", () => {
  const PERIODIC = "- periodic: { interval: 1, unit: DAYS }";
  const job = (lines: string[]) => check(`resources:\n  jobs:\n    j:\n${lines.map((l) => `      ${l}\n`).join("")}`);
  const list = (entries: string[]) => ["triggers:", ...entries.map((entry) => `  ${entry}`)];

  test("triggers beside schedule fails deploy, pointing at triggers", () => {
    const findings = job([SCHEDULE, ...list([PERIODIC])]);
    expect(summary(findings)).toEqual([
      `triggers_with_legacy_trigger @5: Use either triggers or schedule on job "j": a job can't have both, so deploy may fail.`,
    ]);
    expect(findings[0]!.fixHint).toContain("The 'triggers' field cannot be set together with any of 'schedule', 'trigger', or 'continuous'.");
  });

  test("a continuous entry with another one fails deploy", () => {
    expect(kinds(job(list(["- continuous: {}", PERIODIC])))).toEqual(["continuous_trigger_combined"]);
  });

  test("six entries fail deploy; the title says how many", () => {
    expect(summary(job(list(Array(6).fill(PERIODIC))))).toEqual([
      'too_many_triggers @4: Job "j" has 6 triggers: a job can have at most 5, so deploy may fail.',
    ]);
  });

  test("near miss (too_many_triggers): five entries are not reported", () => {
    expect(job(list(Array(5).fill(PERIODIC)))).toEqual([]);
  });

  test("near miss (continuous_trigger_combined): a continuous entry alone is not reported", () => {
    expect(job(list(["- continuous: {}"]))).toEqual([]);
  });

  test.each([
    ["an empty list beside a schedule", [SCHEDULE, "triggers: []"]],
    ["a list from a variable beside a schedule", [SCHEDULE, "triggers: ${var.triggers}"]],
    ["two periodic entries alone (deployed live as the control)", list([PERIODIC, PERIODIC])],
  ])("near miss (triggers_with_legacy_trigger): %s is not reported", (_case, lines) => {
    expect(job(lines)).toEqual([]);
  });
});

// Live on CLI v1.34.0, 2026-12-30, two deploys each: src/test/liveRules/probes/trigger_time_too_short (#1402).
describe("trigger_time_too_short", () => {
  const MIN = "min_time_between_triggers_seconds";
  const WAIT = "wait_after_last_change_seconds";
  const job = (lines: string[]) => `resources:\n  jobs:\n    j:\n${lines.map((l) => `      ${l}\n`).join("")}`;
  const trigger = (type: string, time: string) => job(["trigger:", `  ${type}:`, `    ${time}`]);

  test.each([
    ["table_update", MIN, "30"],
    ["table_update", MIN, "59"],
    ["table_update", MIN, "-5"],
    ["table_update", WAIT, "30"],
    ["file_arrival", MIN, "30"],
    ["file_arrival", WAIT, "30"],
  ])("%s with %s: %s", (type, time, seconds) => {
    const findings = check(trigger(type, `${time}: ${seconds}`));
    expect(summary(findings)).toEqual([
      `trigger_time_too_short @6: Set ${time} to 60 or more on job "j": it is ${seconds}, so deploy may fail.`,
    ]);
    expect(findings[0]!.fixHint).toContain("it must be greater than 60 seconds");
  });

  test("an entry of the triggers list, at its own line, also when the picked target adds it", () => {
    const entry = (seconds: number) => `- table_update: { ${MIN}: ${seconds} }`;
    expect(summary(check(job(["triggers:", `  ${entry(60)}`, `  ${entry(30)}`])))).toEqual([
      `trigger_time_too_short @6: Set ${MIN} to 60 or more on job "j": it is 30, so deploy may fail.`,
    ]);
    const text = `${job(["triggers:", `  ${entry(60)}`])}targets:\n  prod:\n    resources:\n      jobs:\n        j:\n          triggers:\n            ${entry(30)}\n`;
    const merged = { j: { triggers: [60, 30].map((seconds) => ({ table_update: { [MIN]: seconds } })) } };
    expect(check(text, { activeTarget: "prod" }, merged)[0]?.location?.line).toBe(12);
  });

  test("a value from a variable, once it is known", () => {
    const text = trigger("table_update", `${MIN}: \${var.gap}`);
    expect(check(text)).toEqual([]);
    expect(kinds(check(text, { resolve: () => "30" }))).toEqual(["trigger_time_too_short"]);
    expect(check(text, { resolve: () => "60" })).toEqual([]);
  });

  test.each([
    ["60, the shortest it takes", trigger("table_update", `${MIN}: 60`)],
    ["0, which deploys as no wait", trigger("table_update", `${MIN}: 0`)],
    ["0 for the other wait", trigger("table_update", `${WAIT}: 0`)],
    ["a value that isn't a number, which the CLI reports", trigger("table_update", `${MIN}: soon`)],
    ["nothing set", trigger("table_update", "table_names: [a.b.c]")],
    ["a model trigger, a private preview", trigger("model", `${MIN}: 30`)],
    ["a trigger from a variable", job(["trigger: ${var.trigger}"])],
  ])("near miss (trigger_time_too_short): %s is not reported", (_case, text) => {
    expect(check(text)).toEqual([]);
  });
});

// Live on CLI v1.32.0, 2026-12-22: src/test/liveRules/probes holds each broken and working bundle.
describe("Run Job settings Databricks refuses (#940, #942)", () => {
  const CHILD = "${resources.jobs.child.id}";
  const jobs = (task: string[], child: string[] = [], rest = "") => `resources:
  jobs:
    child:
${["tasks: []", ...child].map((l) => `      ${l}\n`).join("")}    j:
      tasks:
        - task_key: call
${task.map((l) => `          ${l}\n`).join("")}${rest}`;
  const runJob = (fields: string[]) => ["run_job_task:", `  job_id: ${CHILD}`, ...fields.map((f) => `  ${f}`)];
  const inLoop = (lines: string[]) => ["for_each_task:", "  inputs: '[\"a\"]'", "  task:", "    task_key: inner", ...lines.map((l) => `    ${l}`)];
  const DECLARES = ["parameters: [{ name: env, default: dev }]"];
  const PLAIN = "notebook_params: { env: prod }";
  const lineOf = (text: string, part: string) => text.split("\n").findIndex((l) => l.includes(part)) + 1;

  test.each([["a direct task", (l: string[]) => l, "call"], ["a loop's inner task", inLoop, "inner"]] as const)(
    "environment_key on %s fails deploy", (_case, wrap, name) => {
      const text = jobs(wrap([...runJob([]), "environment_key: default"]));
      expect(summary(check(text))).toEqual([
        `environment_on_run_job_task @${lineOf(text, "environment_key")}: Remove environment_key from task "${name}": a Run Job task can't use it, so deploy may fail.`,
      ]);
    });

  test.each([
    ["no environment_key", runJob([])],
    ["a notebook task", [NB, "environment_key: default"]],
    ["a variable the preview leaves unresolved", [...runJob([]), "environment_key: ${var.env}"]],
  ])("near miss (environment_on_run_job_task): %s is not reported", (_case, lines) => {
    expect(kinds(check(jobs(lines)))).not.toContain("environment_on_run_job_task");
  });

  test.each([
    "{{job.parameters.source}}", "run-{{job.start_time.iso_date}}", "{{ job.id }}", "{{task.name}}",
    "{{tasks.call.values.x}}", "{{workspace.id}}",
  ])("notebook_params with %s fails deploy", (value) => {
    const text = jobs(runJob(["notebook_params:", "  plain: a", `  env: "${value}"`]));
    const findings = check(text);
    expect(summary(findings)).toEqual([
      `run_job_notebook_params_reference @${lineOf(text, "env:")}: Move "env" from notebook_params to job_parameters: deploy may fail on ${value.replace("run-", "")}.`,
    ]);
    expect(findings[0]!.fixHint).toContain("References can only be used in job parameters.");
  });

  test("{{input}} in a loop's inner notebook_params fails deploy", () => {
    expect(kinds(check(jobs(inLoop(runJob(['notebook_params: { env: "{{input}}" }'])))))).toEqual(["run_job_notebook_params_reference"]);
  });

  test("a reference is the one finding, even when the run would be refused too", () => {
    expect(kinds(check(jobs(runJob(['notebook_params: { env: "{{job.id}}" }', "job_parameters: { a: b }"]), DECLARES)))).toEqual(["run_job_notebook_params_reference"]);
  });

  test.each(["prod", "{{not_a_reference}}", "{{inputs}}", "{{jobs.x}}"])(
    "near miss (run_job_notebook_params_reference): %s is not reported", (value) => {
      expect(check(jobs(runJob([`notebook_params: { env: "${value}" }`])))).toEqual([]);
    });

  test("notebook_params to a job that declares parameters fails the run", () => {
    const text = jobs(runJob([PLAIN]), DECLARES);
    expect(summary(check(text))).toEqual([
      `run_job_notebook_params_rejected @${lineOf(text, "notebook_params")}: Use job_parameters instead of notebook_params on task "call": job "child" has job parameters, so the run may fail.`,
    ]);
    expect(kinds(check(jobs(inLoop(runJob([PLAIN])), DECLARES)))).toEqual(["run_job_notebook_params_rejected"]);
  });

  test("notebook_params beside job_parameters fails the run, also for a job outside the bundle", () => {
    const both = ["job_parameters: { env: prod }", PLAIN];
    expect(summary(check(jobs(runJob(both))))[0]).toContain('Move notebook_params into job_parameters on task "call": the run may fail with both.');
    expect(kinds(check(jobs(["run_job_task:", "  job_id: 123", ...both.map((f) => `  ${f}`)])))).toEqual(["run_job_notebook_params_rejected"]);
  });

  test.each([
    ["a child without parameters", runJob([PLAIN]), []],
    ["a child with an empty list", runJob([PLAIN]), ["parameters: []"]],
    ["an empty notebook_params", runJob(["notebook_params: {}", "job_parameters: { env: prod }"]), DECLARES],
    ["an empty job_parameters", runJob([PLAIN, "job_parameters: {}"]), []],
    ["a job outside the bundle", ["run_job_task:", "  job_id: 123", `  ${PLAIN}`], DECLARES],
  ])("near miss (run_job_notebook_params_rejected): %s is not reported", (_case, task, child) => {
    expect(check(jobs(task, child))).toEqual([]);
  });

  test("the preview leaves a task a target sets again to that target", () => {
    const targets = { prod: { resources: { jobs: { j: { tasks: [{ task_key: "call", run_job_task: { notebook_params: { env: "x" } } }] } } } } };
    const text = jobs(runJob(['notebook_params: { env: "{{job.id}}" }']));
    expect(check(text, { targets })).toEqual([]);
    expect(kinds(check(text, { targets, activeTarget: "prod" }))).toEqual(["run_job_notebook_params_reference"]);
  });
});
