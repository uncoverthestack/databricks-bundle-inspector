import { describe, expect, test } from "@jest/globals";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { inspectorFindings, inspectorFindingsAt } from "../../../bundle/inspectBundle.js";
import { notCheckedIn } from "../../../bundle/notChecked.js";
import { signedOutConfig, signedOutConfigIn } from "../../signedOutCli.js";

const ROOT = path.resolve("src/test/fixtures/target-supplied");
// What the CLI prints for the structural preview.
const recorded = () => JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

async function findings(edit: (config: ParsedBundleConfig) => void = () => undefined, root = ROOT): Promise<string[]> {
  const data = recorded();
  edit(data);
  const { issues } = await inspectorFindings({ ok: true, data }, root);
  return issues
    // Neither notebook reads the parameters it is passed in these small jobs, which has its own note.
    .filter(({ kind }) => kind !== "unused_parameter")
    .map(({ kind, taskId }) => `${taskId?.replace(/^resources\.jobs\./, "")} ${kind}`)
    .sort();
}

describe("what targets add to a job, with no target picked (#1291)", () => {
  test("isn't reported as missing when every target adds it, and still is when one of them doesn't", async () => {
    expect(await findings()).toEqual([
      // Both targets set `day`, and neither sets `rows`.
      "half_supplied.tasks.load widget_not_set",
      // dev leaves this job as it is written.
      "not_in_dev.tasks.load unknown_job_parameter",
      // dev changes the job, but not this.
      "only_in_prod.tasks.load unknown_job_parameter",
      // Both targets only change its tags.
      "unrelated.tasks.moved missing_file",
    ]);
  });

  test("each kind of finding is there when no target adds anything", async () => {
    const without = await findings((config) => { config.targets = { dev: {}, prod: {} } as unknown as NonNullable<ParsedBundleConfig["targets"]>; });
    expect(without.filter((finding) => finding.startsWith("ok_"))).toEqual([
      "ok_order_supplied.tasks.load task_value_not_upstream",
      "ok_supplied.tasks.load unknown_job_parameter",
      "ok_supplied.tasks.load unknown_task_reference",
      "ok_supplied.tasks.load widget_not_set",
      "ok_supplied.tasks.moved missing_file",
      "ok_supplied.tasks.query sql_parameter_not_set",
      "ok_supplied.tasks.query unknown_task_dependency",
      "ok_supplied.tasks.script unknown_environment_key",
    ]);
  });

  // Deployed and run twice with a mutator that adds a parameter, an environment and a task, and
  // refused without it (CLI v1.34.0, serverless, 2026-12-30, #1385).
  describe("a bundle whose Python mutators can change its jobs", () => {
    const withMutators = (section: object) => (config: ParsedBundleConfig) => {
      config.targets = { dev: {}, prod: {} } as unknown as NonNullable<ParsedBundleConfig["targets"]>;
      Object.assign(config, section);
    };
    test.each([
      ["python", { python: { mutators: ["mutators:add"] } }],
      ["experimental.python", { experimental: { python: { mutators: ["mutators:add"] } } }],
    ])("%s: one note per job in place of the names its YAML lacks, and a missing file stays", async (_where, section) => {
      const data = recorded();
      withMutators(section)(data);
      for (const found of [await inspectorFindings({ ok: true, data }, ROOT), await inspectorFindingsAt({ ok: true, data }, ROOT, data, "dev")]) {
        const about = found.issues.filter(({ taskId, resourceId }) => (taskId ?? resourceId ?? "").startsWith("resources.jobs.ok_supplied")).filter(({ kind }) => kind !== "unused_parameter");
        expect(about.map(({ kind, severity }) => `${severity} ${kind}`).sort()).toEqual(["error missing_file", "info check_incomplete"]);
        const note = about.find(({ kind }) => kind === "check_incomplete")!;
        expect(note.title).toBe('Not checked: some names in job "ok_supplied" may come from this bundle\'s Python mutators, which the inspector doesn\'t run.');
        expect(note.fixHint).toMatch(/^Make sure a mutator adds what the YAML doesn't have, used in (?:[\w./]+:\d+, )+[\w./]+:\d+\.$/);
        expect(note.file && note.line).toBeTruthy();
      }
    });

    test("near miss (check_incomplete): Python that only adds resources, or an empty list, changes nothing", async () => {
      const without = await findings(withMutators({}));
      expect(await findings(withMutators({ python: { resources: ["resources:load"], mutators: [] } }))).toEqual(without);
      expect(without).toContain("ok_supplied.tasks.load unknown_job_parameter");
    });
  });

  test("every finding stays when the bundle's files can't be read again", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "dbi-supplied-"));
    try {
      cpSync(path.join(ROOT, "src"), path.join(root, "src"), { recursive: true });
      expect((await findings(undefined, root)).filter((finding) => finding.startsWith("ok_"))).toHaveLength(8);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a picked target is checked as before", async () => {
    const data = recorded();
    const { issues } = await inspectorFindingsAt({ ok: true, data }, ROOT, data, "dev");
    expect(issues.some(({ taskId, kind }) => taskId === "resources.jobs.ok_supplied.tasks.load" && kind === "unknown_job_parameter")).toBe(true);
  });
});

describe("a wrong value every target replaces, with no target picked (#1436)", () => {
  const NOTEBOOK = "# Databricks notebook source\n";
  const FILES: Record<string, string> = {
    "read.py": `${NOTEBOOK}dbutils.widgets.get("x")\n`,
    "set.py": `${NOTEBOOK}dbutils.jobs.taskValues.set("rows", 1)\n`,
    "plain.py": `${NOTEBOOK}print(1)\n`,
    "script.py": "print(1)\n",
    "query.sql": "-- Databricks notebook source\nSELECT 1\n",
    "folder/a.py": "print(1)\n",
    "left/out.py": `${NOTEBOOK}print(1)\n`,
  };

  /** What is found when a job has the first settings and dev and prod write these in their own version of it. */
  async function kindsFound(job: string, dev?: string, prod?: string): Promise<string[]> {
    const root = mkdtempSync(path.join(os.tmpdir(), "dbi-replaced-"));
    const target = (settings?: string) => (settings ? `{resources: {jobs: {nightly: {${settings}}}}}` : "{}");
    const yaml = `bundle: {name: shop}
sync: {exclude: [left]}
resources:
  jobs:
    nightly: {name: nightly, ${job}}
    other: {name: other, parameters: [{name: color, default: blue}], tasks: [{task_key: a, notebook_task: {notebook_path: ./plain.py}}]}
targets:
  dev: ${target(dev)}
  prod: ${target(prod)}
`;
    try {
      for (const [file, text] of Object.entries({ ...FILES, "databricks.yml": yaml })) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), text);
      }
      const { issues } = await inspectorFindings({ ok: true, data: signedOutConfig([yaml]) }, root);
      return issues.map(({ kind }) => kind);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  const passing = (value: string, more = "") => `{task_key: a, ${more}notebook_task: {notebook_path: ./read.py, base_parameters: {x: ${value}}}}`;
  const passesText = "tasks: [{task_key: a, notebook_task: {base_parameters: {x: text}}}]";
  const passed = (value: string, before = "", more = ""): [string, string] => [`tasks: [${before}${passing(value, more)}]`, passesText];
  const file = (type: string, field: string, wrong: string, right: string): [string, string] => [`tasks: [{task_key: a, ${type}: {${field}: ${wrong}}}]`, `tasks: [{task_key: a, ${type}: {${field}: ${right}}}]`];
  const loop = (inputs: string): [string, string] => [
    `tasks: [{task_key: a, for_each_task: {inputs: '${inputs}', task: {task_key: b, notebook_task: {notebook_path: ./read.py, base_parameters: {x: "{{input}}"}}}}}]`,
    `tasks: [{task_key: a, for_each_task: {inputs: '["one"]'}}]`,
  ];
  const calls = (reference: string): [string, string] => [
    `tasks: [{task_key: a, run_job_task: {job_id: "\${resources.jobs.other.id}", job_parameters: {color: "${reference}"}}}]`,
    "tasks: [{task_key: a, run_job_task: {job_parameters: {color: red}}}]",
  ];
  const SETS = "{task_key: s, notebook_task: {notebook_path: ./set.py}}, ";
  const CONDITION = '{task_key: c, condition_task: {op: EQUAL_TO, left: "1", right: "1"}}, ';
  const seconds = (time: number) => `trigger: {file_arrival: {url: /Volumes/main/raw/files/, min_time_between_triggers_seconds: ${time}}}`;

  /** The job with the mistake, and what a target writes to correct it. */
  const CASES: Record<string, [string, string]> = {
    bundle_reference_not_filled_in: passed('"{{bundle.target}}"'),
    condition_operand_not_number: ['tasks: [{task_key: a, condition_task: {op: GREATER_THAN, left: abc, right: "0"}}]', 'tasks: [{task_key: a, condition_task: {left: "1"}}]'],
    date_arithmetic_passed_as_text: passed('"{{job.start_time.iso_date - 1}}"'),
    dollar_job_parameter_reference: passed('"${job.parameters.x}"'),
    excluded_from_sync: file("notebook_task", "notebook_path", "./left/out.py", "./plain.py"),
    file_is_a_notebook: file("spark_python_task", "python_file", "./plain.py", "./script.py"),
    for_each_inputs_not_array: loop("abc"),
    for_each_inputs_too_long: loop(`["${"x".repeat(10_001)}"]`),
    input_outside_for_each: passed('"{{input}}"'),
    invalid_date_arithmetic: passed('"{{(job.start_time - 1).iso_date}}"'),
    job_parameter_in_default: [`parameters: [{name: n, default: "{{job.parameters.m}}"}, {name: m, default: k}], tasks: [${passing("k")}]`, "parameters: [{name: n, default: k}]"],
    job_parameter_reference_with_dot: passed('"{{job.parameters.a.b}}"'),
    missing_file: file("notebook_task", "notebook_path", "./gone.py", "./plain.py"),
    not_a_notebook: file("notebook_task", "notebook_path", "./script.py", "./plain.py"),
    notebook_missing_extension: file("notebook_task", "notebook_path", "./plain", "./plain.py"),
    path_is_a_folder: file("notebook_task", "notebook_path", "./folder", "./plain.py"),
    reference_needs_backticks: passed('"{{tasks.my-task.values.rows}}"'),
    reference_singular_plural: passed('"{{task.s.values.rows}}"', SETS, "depends_on: [{task_key: s}], "),
    run_job_parameter_reference_with_dot: calls("{{job.parameters.a.b}}"),
    run_job_parameter_singular: calls("{{job.parameter.x}}"),
    run_job_reference_singular_plural: calls("{{task.a.values.b}}"),
    run_job_unknown_job: ['tasks: [{task_key: a, run_job_task: {job_id: "${resources.jobs.gone.id}"}}]', 'tasks: [{task_key: a, run_job_task: {job_id: "${resources.jobs.other.id}"}}]'],
    task_reference_needs_quotes: ['tasks: [{task_key: my-load, notebook_task: {notebook_path: ./set.py}}, {task_key: a, depends_on: [{task_key: my-load}], condition_task: {op: EQUAL_TO, left: "{{tasks.my-load.values.rows}}", right: "1"}}]', 'tasks: [{task_key: a, condition_task: {left: "{{tasks.`my-load`.values.rows}}"}}]'],
    task_reference_not_upstream: passed('"{{tasks.s.result_state}}"', SETS),
    task_value_from_condition_task: passed('"{{tasks.c.values.rows}}"', CONDITION, 'depends_on: [{task_key: c, outcome: "true"}], '),
    task_value_from_disabled_task: [`tasks: [{task_key: s, disabled: true, notebook_task: {notebook_path: ./set.py}}, ${passing('"{{tasks.s.values.rows}}"', "depends_on: [{task_key: s}], ")}]`, "tasks: [{task_key: s, disabled: false}]"],
    task_value_from_other_branch: passed('"{{tasks.s.values.rows}}"', `${CONDITION}{task_key: s, depends_on: [{task_key: c, outcome: "true"}], notebook_task: {notebook_path: ./set.py}}, `, 'depends_on: [{task_key: c, outcome: "false"}], '),
    task_value_from_run_job_task: passed('"{{tasks.r.values.rows}}"', '{task_key: r, run_job_task: {job_id: "${resources.jobs.other.id}"}}, ', "depends_on: [{task_key: r}], "),
    task_value_key_not_set: passed('"{{tasks.s.values.row}}"', SETS, "depends_on: [{task_key: s}], "),
    // Without the hyphen, deploy refuses it: that is `unknown_task_reference`.
    task_value_unknown_task: passed('"{{tasks.my-task.values.rows}}"'),
    trigger_time_too_short: [`${seconds(30)}, tasks: [${passing("k")}]`, seconds(60)],
    warehouse_notebook_not_sql: ["tasks: [{task_key: a, notebook_task: {notebook_path: ./plain.py, warehouse_id: abc}}]", "tasks: [{task_key: a, notebook_task: {notebook_path: ./query.sql}}]"],
  };

  test.each(Object.keys(CASES))("near miss (%s): not reported when every target corrects it, and still is when one leaves it", async (kind) => {
    const [wrong, corrected] = CASES[kind]!;
    expect(await kindsFound(wrong)).toContain(kind);
    expect(await kindsFound(wrong, corrected, corrected)).not.toContain(kind);
    // dev leaves the job alone, then changes something else in it.
    expect(await kindsFound(wrong, undefined, corrected)).toContain(kind);
    expect(await kindsFound(wrong, "description: Test", corrected)).toContain(kind);
  });

  test("near miss (run_job_parameter_not_declared, parameter_name_case): what every target adds isn't missing", async () => {
    const [call] = calls("{{job.parameters.day}}");
    expect(await kindsFound(call)).toContain("run_job_parameter_not_declared");
    expect(await kindsFound(call, "parameters: [{name: day, default: x}]", "parameters: [{name: day, default: y}]")).not.toContain("run_job_parameter_not_declared");
    const upper = "tasks: [{task_key: a, notebook_task: {notebook_path: ./read.py, base_parameters: {X: k}}}]";
    expect(await kindsFound(upper)).toContain("parameter_name_case");
    expect(await kindsFound(upper, passesText, passesText)).not.toContain("parameter_name_case");
  });

  test("stays when a target replaces it with another wrong value", async () => {
    const job = `${seconds(30)}, tasks: [${passing("k")}]`;
    expect(await kindsFound(job, seconds(60), seconds(45))).toContain("trigger_time_too_short");
    const [gone] = file("notebook_task", "notebook_path", "./gone.py", "");
    const [alsoGone] = file("notebook_task", "notebook_path", "./also_gone.py", "");
    expect(await kindsFound(gone, alsoGone, alsoGone)).toContain("missing_file");
  });

  test("two in one task: only the one no target has goes away", async () => {
    const job = `tasks: [${passing('"{{task.s.values.a}}", y: "{{task.s.values.b}}"')}]`;
    const count = (kinds: string[]) => kinds.filter((kind) => kind === "reference_singular_plural").length;
    expect(count(await kindsFound(job))).toBe(2);
    expect(count(await kindsFound(job, passesText, passesText))).toBe(1);
  });

  test("a depends_on, which a target can only add to, is still reported", async () => {
    const job = `tasks: [${CONDITION}{task_key: a, depends_on: [{task_key: c, outcome: "yes"}], notebook_task: {notebook_path: ./plain.py}}]`;
    const target = 'tasks: [{task_key: a, depends_on: [{task_key: c, outcome: "true"}]}]';
    expect(await kindsFound(job, target, target)).toContain("invalid_outcome");
  });
});

// Found by running each of these with no target picked (bug hunt, 2027-01-01).
describe("every check reads each target's own version of the bundle", () => {
  const NOTEBOOK = "# Databricks notebook source\nprint(1)\n";
  async function found(yaml: string, files: Record<string, string> = {}): Promise<string[]> {
    const root = mkdtempSync(path.join(os.tmpdir(), "dbi-each-"));
    try {
      for (const [file, text] of Object.entries({ "nb.py": NOTEBOOK, ...files, "databricks.yml": yaml })) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), text);
      }
      const { issues } = await inspectorFindings({ ok: true, data: signedOutConfig([yaml]) }, root);
      return issues.map(({ kind, line, title, detail }) => `${line} ${kind}: ${title}${detail ? ` ${detail}` : ""}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const of = (issues: string[], kind: string) => issues.filter((issue) => issue.includes(` ${kind}: `));
  const notebook = (path_: string) => `bundle: {name: shop}
variables: {nb: {default: ${path_}}}
targets:
  dev:
  staging:
    variables: {nb: ./gone_in_staging.py}
  prod: {}
resources:
  jobs:
    nightly:
      tasks:
        - task_key: load
          notebook_task:
            notebook_path: \${var.nb}
`;

  test("a mistake some targets have names them, one they all have names none, and a good value is quiet", async () => {
    expect(of(await found(notebook("./nb.py")), "missing_file")).toEqual(['14 missing_file: Target "staging": File not found ./gone_in_staging.py']);
    expect(of(await found(notebook("./gone.py")), "missing_file")).toEqual([
      '14 missing_file: Targets "dev" and "prod": File not found ./gone.py',
      '14 missing_file: Target "staging": File not found ./gone_in_staging.py',
    ]);
    const same = (await found(notebook("./gone.py").replace("./gone_in_staging.py", "./gone.py")));
    expect(of(same, "missing_file")).toEqual(["14 missing_file: File not found ./gone.py"]);
  });

  test("a value set outside the files isn't judged by the one in them", async () => {
    process.env.BUNDLE_VAR_nb = "./nb.py";
    try {
      const issues = await found(notebook("./gone.py"));
      expect(of(issues, "missing_file")).toEqual([]);
      expect(of(issues, "path_not_checked")).toHaveLength(1);
    } finally {
      delete process.env.BUNDLE_VAR_nb;
    }
    for (const overrides of ['{"nb": "./nb.py"}', "not JSON"]) {
      const issues = await found(notebook("./gone.py"), { ".databricks/bundle/dev/variable-overrides.json": overrides });
      expect(of(issues, "missing_file").map((issue) => issue.split(":")[1])).toEqual([' Target "staging"', ' Target "prod"']);
      expect(of(issues, "path_not_checked")).toHaveLength(1);
    }
  });

  test("a path from a lookup, which only a sign-in answers, is not checked", async () => {
    const issues = await found(notebook("./nb.py").replace("{nb: {default: ./nb.py}}", "{nb: {lookup: {cluster: shared}}}").replace("${var.nb}", "${var.nb}/load.py"));
    expect(of(issues, "missing_file").map((issue) => issue.split(": ")[1])).toEqual(['Target "staging"']);
    expect(of(issues, "path_not_checked")[0]).toContain('Targets "dev" and "prod": ');
  });

  test("a dashboard's, alert's or app's file from a variable is checked with each target's value", async () => {
    const yaml = (path_: string) => `bundle: {name: shop}
variables: {file: {default: ${path_}}}
targets: {dev: , prod: {variables: {file: ./gone}}}
resources:
  dashboards: {a: {display_name: a, warehouse_id: w, file_path: "\${var.file}"}}
`;
    expect(of(await found(yaml("./nb.py")), "missing_file")).toEqual(['5 missing_file: Target "prod": File not found ./gone']);
    expect(of(await found(yaml("./gone")), "missing_file")).toEqual(["5 missing_file: File not found ./gone"]);
  });

  test("the same mistake on two lines of one target is two findings", async () => {
    const tags = 'targets: {prod: {resources: {jobs: {nightly: {tags: {\n  a: "{{bundle.target}}",\n  b: "{{bundle.target}}"}}}}}}\n';
    const issues = await found(`bundle: {name: shop}\nresources: {jobs: {nightly: {tasks: [{task_key: a, notebook_task: {notebook_path: ./nb.py}}]}}}\n${tags}`);
    expect(of(issues, "bundle_reference_not_filled_in").map((issue) => issue.split(" ")[0])).toEqual(["4", "5"]);
  });

  const schema = (catalog: string) => `bundle: {name: shop}
targets:
  dev: {mode: development, resources: {schemas: {sales: {catalog_name: ${catalog}}}}}
  prod:
resources:
  schemas: {sales: {name: sales, catalog_name: main}}
  jobs: {nightly: {tasks: [{task_key: a, notebook_task: {notebook_path: ./read.sql}}]}}
`;
  const READ = { "read.sql": "-- Databricks notebook source\nSELECT * FROM main.sales.orders\n" };
  test("a renamed schema is looked for in the target's own catalog", async () => {
    expect(of(await found(schema("main"), READ), "schema_renamed_in_target")).toEqual([
      '2 schema_renamed_in_target: Target "dev": This code reads "sales", but the bundle\'s "sales" schema is created as "dev_<you>_sales".',
    ]);
    expect(of(await found(schema("other"), READ), "schema_renamed_in_target")).toEqual([]);
  });

  const wheel = (artifacts: string) => `bundle: {name: shop}
targets: {prod: {artifacts: ${artifacts}}}
resources: {jobs: {nightly: {tasks: [{task_key: a, python_wheel_task: {package_name: p, entry_point: m}, libraries: [{whl: ./dist/p-1.0-py3-none-any.whl}]}]}}}
`;
  test("a wheel that a target's own artifact builds isn't missing", async () => {
    expect(of(await found(wheel("{}")), "missing_library")).toHaveLength(1);
    expect(of(await found(wheel("{p: {type: whl, path: .}}"), { "setup.py": "" }), "missing_library")).toEqual([]);
  });

  const environment = (base: string, prod: string) => `bundle: {name: shop}
variables: {version: {default: "${base}"}}
targets:
  dev:
  prod: {variables: {version: "${prod}"}}
resources:
  jobs:
    nightly:
      tasks: [{task_key: a, environment_key: e, spark_python_task: {python_file: ./nb.py}}]
      environments: [{environment_key: e, spec: {environment_version: "\${var.version}"}}]
`;
  test("an old serverless version only one target sets is reported for that target", async () => {
    const saved = process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY;
    process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY = "2027-04-01";
    expect(of(await found(environment("4", "1")), "runtime_end_of_support").map((issue) => issue.slice(0, 42))).toEqual(['10 runtime_end_of_support: Target "prod": ']);
    expect(of(await found(environment("4", "4")), "runtime_end_of_support")).toEqual([]);
    process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY = saved;
  });

  test("a finding that names its target itself isn't given the name twice", async () => {
    const twice = environment("4", "4").replace("prod: {", 'prod: {resources: {jobs: {nightly: {environments: [{environment_key: e, spec: {environment_version: "4"}}]}}}, ');
    const [found_, ...others] = of(await found(twice), "duplicate_environment_key");
    expect(found_).toMatch(/^5 duplicate_environment_key: Target "prod" lists environment "e" again/);
    expect(others).toEqual([]);
  });
});

describe("what the checks can't look at, with no target picked (#1535)", () => {
  const load = (notebook: string) => `{ nightly: { tasks: [{ task_key: load, notebook_task: { notebook_path: "${notebook}" } }] } }`;
  async function notChecked(yaml: string) {
    const root = mkdtempSync(path.join(os.tmpdir(), "not-checked-"));
    try {
      writeFileSync(path.join(root, "databricks.yml"), `bundle: { name: shop }\n${yaml}\n`);
      const { graph } = await inspectorFindings({ ok: true, data: signedOutConfigIn(root) }, root);
      return notCheckedIn(graph).map(({ text, taskId, taskKey }) => ({ text, taskId, taskKey }));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const outside = "Code outside the bundle isn't read: /Workspace/Shared/load (task load).";
  const task = { taskId: "resources.jobs.nightly.tasks.load", taskKey: "load" };

  test("a job only some targets have is said with their names, and one they all have without", async () => {
    const jobs = `resources: { jobs: ${load("/Workspace/Shared/load")} }`;
    expect(await notChecked(`targets: { dev: {}, prod: { ${jobs} } }`)).toEqual([{ text: `Target "prod": ${outside}`, ...task }]);
    expect(await notChecked(`targets: { dev: { ${jobs} }, prod: { ${jobs} } }`)).toEqual([{ text: outside, ...task }]);
  });

  test("a path that is a workspace one once its variable is filled in", async () => {
    expect(await notChecked(`variables: { nb: { default: /Workspace/Shared/load } }\nresources: { jobs: ${load("${var.nb}")} }\ntargets: { dev: {}, prod: {} }`)).toEqual([{ text: outside, ...task }]);
  });

  test("what the bundle as written says already is said once, also without targets", async () => {
    const jobs = `resources: { jobs: ${load("/Workspace/Shared/load")} }`;
    expect(await notChecked(`${jobs}\ntargets: { dev: {}, prod: {} }`)).toEqual([{ text: outside, ...task }]);
    expect(await notChecked(jobs)).toEqual([{ text: outside, ...task }]);
  });
});
