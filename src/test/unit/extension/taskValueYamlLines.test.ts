import { afterAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

/** A task value read written in the YAML is reported where it is written, not at its task. */
const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

async function taskValueFindings(jobYaml: string, withoutLocatedReads = false, kinds = (kind: string) => kind.startsWith("task_value"), files: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "dbi-tv-lines-"));
  roots.push(root);
  mkdirSync(path.join(root, "resources"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "nb.py"), "# Databricks notebook source\nx = 1\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, "src", name), text);
  writeFileSync(path.join(root, "databricks.yml"), "bundle:\n  name: tv\ninclude:\n  - resources/*.yml\n");
  writeFileSync(path.join(root, "resources", "job.yml"), jobYaml);
  const config = {
    bundle: { name: "tv" },
    include: ["resources/job.yml"],
    resources: (parse(jobYaml) as { resources: ParsedBundleConfig["resources"] }).resources,
  } as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
  if (withoutLocatedReads) for (const node of graph.nodes) if (node.taskData) delete node.taskData.taskValueReferences;
  return buildInspectorIssues(graph, config, [], root)
    .filter((issue) => kinds(issue.kind))
    .map((issue) => `${issue.kind} ${path.basename(issue.file ?? "")}:${issue.line ?? "-"}:${issue.column ?? "-"}`);
}

const job = (task: string) => `resources:
  jobs:
    j:
      name: j
      tasks:
        - task_key: a
          notebook_task:
            notebook_path: ../src/nb.py
${task}`;

describe("task value reads written in YAML: where they are reported", () => {
  // A missing task in a field deploy checks is unknown_task_reference's alone, also with a hyphen
  // in backticks; an unquoted hyphen that check leaves alone (#926).
  test.each([
    ["`missing-task`", ["unknown_task_reference job.yml:13:18"]],
    ["missing_task", ["unknown_task_reference job.yml:13:18"]],
    ["missing-task", ["task_value_unknown_task job.yml:13:18"]],
  ])("a value of task %s is reported once", async (key, expected) => {
    const yaml = job(`        - task_key: b
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              n: "{{tasks.${key}.values.x}}"
`);
    const missing = (kind: string) => kind === "unknown_task_reference" || kind === "task_value_unknown_task";
    expect(await taskValueFindings(yaml, false, missing)).toEqual(expected);
  });

  test("a base parameter's read is reported at its own line and column", async () => {
    const yaml = job(`        - task_key: b
          depends_on: [{task_key: a}]
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              first: plain
              n: "{{tasks.a.values.x}}"
`);
    // Line 15 is `n: "{{tasks.a.values.x}}"`, its value at column 18. Task "a" sets no values.
    // (A task that doesn't exist here is unknown_task_reference's, #926.)
    expect(yaml.split("\n")[14]).toContain("{{tasks.a.values.x}}");
    expect(await taskValueFindings(yaml)).toEqual(["task_value_key_not_set job.yml:15:18"]);
  });

  test("a {{tasks...}} in a description is text for people, not a read (#925)", async () => {
    // Live, CLI v1.30.0: a task whose description names a task that doesn't exist deploys and runs.
    const yaml = job(`        - task_key: b
          description: "Example {{tasks.zzz.values.x}}"
          depends_on: [{task_key: a}]
          notebook_task:
            notebook_path: ../src/nb.py
`);
    expect(await taskValueFindings(yaml)).toEqual([]);
  });

  test("near miss (task_value_key_not_set): beside a description, a real read is still reported (#925)", async () => {
    const yaml = job(`        - task_key: b
          description: "Example {{tasks.zzz.values.x}}"
          depends_on: [{task_key: a}]
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              n: "{{tasks.a.values.x}}"
`);
    expect(yaml.split("\n")[14]).toContain("n: ");
    expect(await taskValueFindings(yaml)).toEqual(["task_value_key_not_set job.yml:15:18"]);
  });

  test("a read in a list and one in a for-each loop's inner task", async () => {
    const yaml = job(`        - task_key: b
          spark_python_task:
            python_file: ../src/nb.py
            parameters: ["--n", "{{tasks.a.values.x}}"]
        - task_key: loop
          for_each_task:
            inputs: "[1]"
            task:
              task_key: inner
              notebook_task:
                notebook_path: ../src/nb.py
                base_parameters:
                  n: "{{tasks.a.values.y}}"
`);
    const lines = yaml.split("\n");
    const lineOf = (text: string) => lines.findIndex((line) => line.includes(text)) + 1;
    // Neither waits for "a": task_value_not_upstream at each read.
    const result = await taskValueFindings(yaml);
    expect(result.map((r) => r.split(":")[1])).toEqual([String(lineOf("tasks.a.values.x")), String(lineOf("tasks.a.values.y"))]);
  });

  test("task data from before this list existed falls back to the task's own line", async () => {
    const yaml = job(`        - task_key: b
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              n: "{{tasks.zzz.values.x}}"
`);
    // Line 9 is `- task_key: b`.
    expect(yaml.split("\n")[8]).toContain("task_key: b");
    expect(await taskValueFindings(yaml, true)).toEqual(["task_value_unknown_task job.yml:9:-"]);
  });

  const CONDITION = "condition_task: { op: EQUAL_TO, left: a, right: a }";
  const conditionJob = (upstream: string, left: string) => `resources:
  jobs:
    j:
      name: j
      tasks:
        - task_key: up
          ${upstream}
        - task_key: gate
          depends_on: [{task_key: up${upstream === CONDITION ? ', outcome: "true"' : ""}}]
          condition_task:
            op: EQUAL_TO
            left: "${left}"
            right: "yes"
`;

  test("a value read from an if/else task is flagged where it is written (#923)", async () => {
    const yaml = conditionJob(CONDITION, "{{tasks.up.values.ready}}");
    expect(yaml.split("\n")[11]).toContain("{{tasks.up.values.ready}}");
    expect(await taskValueFindings(yaml)).toEqual(["task_value_from_condition_task job.yml:12:19"]);
  });

  test("a disabled condition task keeps the disabled-task finding (#920, #923)", async () => {
    const yaml = conditionJob(CONDITION, "{{tasks.up.values.ready}}")
      .replace(CONDITION, `${CONDITION}\n          disabled: true`);
    expect(await taskValueFindings(yaml)).toEqual(["task_value_from_disabled_task job.yml:13:19"]);
  });

  test.each([
    ["a value of a notebook task", "notebook_task: { notebook_path: ../src/nb.py }", "{{tasks.up.values.ready}}"],
    ["the condition's result_state", CONDITION, "{{tasks.up.result_state}}"],
  ])("near miss (task_value_from_condition_task): %s", async (_case, upstream, left) => {
    expect((await taskValueFindings(conditionJob(upstream, left))).filter((f) => f.startsWith("task_value_from_condition_task"))).toEqual([]);
  });

  const RUN_JOB = "run_job_task: { job_id: 123 }";

  test("a value read from a Run Job task is flagged where it is written (#1404)", async () => {
    const yaml = conditionJob(RUN_JOB, "{{tasks.up.values.ready}}");
    expect(await taskValueFindings(yaml)).toEqual(["task_value_from_run_job_task job.yml:12:19"]);
    // Waiting for the task wouldn't help, so the missing depends_on isn't what is reported.
    expect(await taskValueFindings(yaml.replace("          depends_on: [{task_key: up}]\n", ""))).toEqual(["task_value_from_run_job_task job.yml:11:19"]);
    // A disabled task is reported as that.
    expect(await taskValueFindings(yaml.replace(RUN_JOB, `${RUN_JOB}\n          disabled: true`))).toEqual(["task_value_from_disabled_task job.yml:13:19"]);
  });

  const readerJob = (upstream: string) => conditionJob(upstream, "x").replace(/ {10}condition_task:[\s\S]*$/, "          notebook_task: { notebook_path: ../src/reader.py }\n");
  const fromCode = (upstream: string, read: string) =>
    taskValueFindings(readerJob(upstream), false, (kind) => kind === "task_value_from_run_job_task", { "reader.py": `# Databricks notebook source\n${read}\n` });
  const GET = 'dbutils.jobs.taskValues.get(taskKey="up", key="ready")';

  test("so is a read in the task's code, at its line (#1404)", async () => {
    expect(await fromCode(RUN_JOB, `rows = ${GET}`)).toEqual(["task_value_from_run_job_task reader.py:2:-"]);
  });

  test.each([
    ["a read with a default", RUN_JOB, `rows = ${GET.replace(")", ", default=0)")}`],
    ["a read an except catches", RUN_JOB, `try:\n    rows = ${GET}\nexcept ValueError:\n    rows = 0`],
    ["a value of a notebook task", "notebook_task: { notebook_path: ../src/nb.py }", `rows = ${GET}`],
  ])("near miss (task_value_from_run_job_task): %s in code", async (_case, upstream, read) => {
    expect(await fromCode(upstream, read)).toEqual([]);
  });

  test("near miss (task_value_from_run_job_task): the Run Job task's result_state", async () => {
    expect(await taskValueFindings(conditionJob(RUN_JOB, "{{tasks.up.result_state}}"))).toEqual([]);
  });

  const HEADER = "# Databricks notebook source\n";
  const sets = (value: string) => `dbutils.jobs.taskValues.set(key="ready", value=${value})\n`;
  const notPrimitive = async (upstream: string, code: string, left = "{{tasks.up.values.ready}}") =>
    (await taskValueFindings(conditionJob(upstream, left), false, undefined, { "producer.py": HEADER + code }))
      .filter((f) => f.startsWith("task_value_not_primitive"));
  const PRODUCER = "notebook_task: { notebook_path: ../src/producer.py }";
  const LOOP = 'for_each_task: { inputs: "[1, 2]", task: { task_key: inner, notebook_task: { notebook_path: ../src/producer.py } } }';

  test.each([
    ["a dictionary", PRODUCER, sets('{"rows": 1}')],
    ["a list", PRODUCER, sets("[1]")],
    ["a list, by position", PRODUCER, 'dbutils.jobs.taskValues.set("ready", [1])\n'],
    ["a list in both branches", PRODUCER, `if x:\n    ${sets("[1]")}else:\n    ${sets("[]")}`],
    ["a single value set inside a loop", LOOP, sets("1"), "{{tasks.inner.values.ready}}"],
  ])("a condition that reads %s is flagged where it is written (#922)", async (_case, upstream, code, left = "{{tasks.up.values.ready}}") => {
    expect(await notPrimitive(upstream, code, left)).toEqual(["task_value_not_primitive job.yml:12:19"]);
  });

  test.each([
    ["a number", PRODUCER, sets("1")],
    ["text that holds JSON", PRODUCER, sets("'{\"rows\": 1}'")],
    ["a value from a variable", PRODUCER, `rows = [1]\n${sets("rows")}`],
    ["the length of a list", PRODUCER, sets("len([1])")],
    ["one item of a list", PRODUCER, sets("[1, 2][0]")],
    ["a list in one branch only", PRODUCER, `if x:\n    ${sets("[1]")}else:\n    ${sets("1")}`],
    ["another key that is a list", PRODUCER, sets("1") + 'dbutils.jobs.taskValues.set(key="rows", value=[1])\n'],
    ["a list set in a notebook that also runs another", PRODUCER, `# MAGIC %run ./nb\n# COMMAND ----------\n${sets("[1]")}`],
    ["a loop's result_state", LOOP, sets("1"), "{{tasks.up.result_state}}"],
    ["text around the reference", LOOP, sets("1"), "n={{tasks.inner.values.ready}}"],
  ])("near miss (task_value_not_primitive): %s", async (_case, upstream, code, left = "{{tasks.up.values.ready}}") => {
    expect(await notPrimitive(upstream, code, left)).toEqual([]);
  });

  test("near miss (task_value_not_primitive): a list passed to a notebook, not compared", async () => {
    const yaml = job(`        - task_key: b
          depends_on: [{ task_key: a }]
          notebook_task: { notebook_path: ../src/nb.py, base_parameters: { n: "{{tasks.a.values.ready}}" } }
`);
    expect(await taskValueFindings(yaml, false, undefined, { "nb.py": HEADER + sets("[1]") })).toEqual([]);
  });

  const disabledJob = (disabled: string, runIf = "") => `resources:
  jobs:
    j:
      name: j
      tasks:
        - task_key: producer
          ${disabled}
          notebook_task:
            notebook_path: ../src/nb.py
        - task_key: gate
          depends_on: [{task_key: producer}]
          ${runIf}
          condition_task:
            op: EQUAL_TO
            left: "{{tasks.producer.values.ready}}"
            right: "yes"
`;

  test("a value read from a disabled task is flagged where it is written (#920)", async () => {
    const yaml = disabledJob("disabled: true", "run_if: ALL_DONE");
    expect(yaml.split("\n")[14]).toContain("{{tasks.producer.values.ready}}");
    expect(await taskValueFindings(yaml)).toEqual(["task_value_from_disabled_task job.yml:15:19"]);
  });

  test.each([
    ["an enabled task", "disabled: false"],
    ["no disabled setting", ""],
  ])("near miss (task_value_from_disabled_task): a read from %s", async (_case, disabled) => {
    // The test notebook sets no values, so task_value_key_not_set is expected; not this check.
    expect((await taskValueFindings(disabledJob(disabled))).filter((f) => f.startsWith("task_value_from_disabled_task"))).toEqual([]);
  });

  const disabledLoop = (disabled: string, runIf = "run_if: ALL_DONE") => `resources:
  jobs:
    j:
      name: j
      tasks:
        - task_key: producer
          ${disabled}
          for_each_task:
            inputs: '["a"]'
            task:
              task_key: inner
              notebook_task:
                notebook_path: ../src/nb.py
        - task_key: reader
          depends_on: [{task_key: producer}]
          ${runIf}
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              got: "{{tasks.inner.values.ready}}"
`;

  // Live (CLI v1.31.0, #1069): with ALL_DONE or the default run_if, the reader runs and gets [].
  test.each(["run_if: ALL_DONE", "run_if: ALL_SUCCESS"])("a value read from the inner task of a disabled for-each task is flagged, %s (#1069)", async (runIf) => {
    const yaml = disabledLoop("disabled: true", runIf);
    expect(yaml.split("\n")[19]).toContain("{{tasks.inner.values.ready}}");
    expect(await taskValueFindings(yaml)).toEqual(["task_value_from_disabled_task job.yml:20:20"]);
  });

  // The reader's notebook reads the same value: its code read must not use up the YAML read.
  test("a notebook read of the same value keeps the YAML read's finding (#1069)", async () => {
    const yaml = disabledLoop("disabled: true")
      .replace("notebook_path: ../src/nb.py\n            base_parameters:", "notebook_path: ../src/reader.py\n            base_parameters:")
      .replace("notebook_path: ../src/nb.py", "notebook_path: ../src/setter.py");
    expect([yaml.includes("../src/reader.py"), yaml.includes("../src/setter.py")]).toEqual([true, true]);
    const files = {
      "setter.py": '# Databricks notebook source\ndbutils.jobs.taskValues.set(key="ready", value=1)\n',
      "reader.py": '# Databricks notebook source\nv = dbutils.jobs.taskValues.get(taskKey="inner", key="ready")\n',
    };
    expect(await taskValueFindings(yaml, false, undefined, files)).toEqual(["task_value_from_disabled_task job.yml:20:20"]);
  });

  test.each([
    ["an enabled for-each task", "disabled: false"],
    ["no disabled setting", ""],
  ])("near miss (task_value_from_disabled_task): a read from the inner task of %s (#1069)", async (_case, disabled) => {
    expect((await taskValueFindings(disabledLoop(disabled))).filter((f) => f.startsWith("task_value_from_disabled_task"))).toEqual([]);
  });
  const branchJob = (producerOutcome: string) => `resources:
  jobs:
    j:
      name: j
      tasks:
        - task_key: gate
          condition_task: { op: EQUAL_TO, left: a, right: a }
        - task_key: producer
          depends_on: [{task_key: gate, outcome: "${producerOutcome}"}]
          notebook_task:
            notebook_path: ../src/nb.py
        - task_key: reader
          depends_on: [{task_key: gate, outcome: "false"}, {task_key: producer}]
          run_if: ALL_DONE
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              v: "{{tasks.producer.values.ready}}"
`;

  test("a value read from a task on the other branch is flagged where it is written (#924)", async () => {
    const yaml = branchJob("true");
    expect(yaml.split("\n")[17]).toContain("{{tasks.producer.values.ready}}");
    expect(await taskValueFindings(yaml)).toEqual(["task_value_from_other_branch job.yml:18:18"]);
  });

  test("near miss (task_value_from_other_branch): the producer on the same branch", async () => {
    expect((await taskValueFindings(branchJob("false"))).filter((f) => f.startsWith("task_value_from_other_branch"))).toEqual([]);
  });
});

describe("task value reads written in YAML: a job with git_source (#926)", () => {
  const withGit = (yaml: string) =>
    yaml.replace("      name: j\n", "      name: j\n      git_source: { git_url: https://example.com/r.git, git_provider: gitHub, git_branch: main }\n");

  test("its YAML reads are still checked", async () => {
    const yaml = withGit(job(`        - task_key: b
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              n: "{{tasks.a.values.x}}"
`));
    expect((await taskValueFindings(yaml)).map((line) => line.split(" ")[0])).toEqual(["task_value_not_upstream"]);
  });

  test("near miss (task_value_key_not_set): its code comes from Git, so the keys a task sets are not judged", async () => {
    const yaml = withGit(job(`        - task_key: b
          depends_on: [{task_key: a}]
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              n: "{{tasks.a.values.x}}"
`));
    expect(await taskValueFindings(yaml)).toEqual([]);
  });
});

describe("task value reads written in YAML: a key in backticks (#926)", () => {
  test("is read like a plain key", async () => {
    const yaml = job(`        - task_key: b
          depends_on: [{task_key: a}]
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              n: "{{tasks.a.values.\`x\`}}"
`);
    expect(await taskValueFindings(yaml)).toEqual(["task_value_key_not_set job.yml:14:18"]);
    // Without located reads, the settings' text is read the same way.
    expect((await taskValueFindings(yaml, true)).map((line) => line.split(" ")[0])).toEqual(["task_value_key_not_set"]);
  });
});

describe("task value reads written in YAML: a task key with a hyphen (#926)", () => {
  test("a missing one stays task_value_unknown_task, as unknown_task_reference leaves it alone", async () => {
    const yaml = job(`        - task_key: b
          depends_on: [{task_key: a}]
          notebook_task:
            notebook_path: ../src/nb.py
            base_parameters:
              n: "{{tasks.my-step.values.x}}"
`);
    expect(await taskValueFindings(yaml)).toEqual(["task_value_unknown_task job.yml:14:18"]);
  });
});
