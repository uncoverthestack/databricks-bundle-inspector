import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "@jest/globals";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { wordFormMistakes } from "../../../bundle/referenceWordForms.js";

const ROOT = path.resolve("src/test/fixtures/reference-singular-plural");
const PASSED_ON = "run_job_reference_singular_plural";
const IN_TASK = "reference_singular_plural";

async function inspect() {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await extractBundleGraph(bundle, ROOT);
  return buildInspectorIssues(graph, bundle, [], ROOT);
}
const task = (id: string | undefined) => id?.split(".").slice(2).join(".");

describe("references with a singular for a plural (#902)", () => {
  test("passed to another job: each form is an error that says the run fails, on its line", async () => {
    const found = (await inspect()).filter((issue) => issue.kind === PASSED_ON && !issue.taskId?.includes(".replaced."));
    expect(Object.fromEntries(found.map((issue) => [task(issue.taskId), issue.title]))).toEqual({
      "passed_on.tasks.value": "{{tasks.load.value.rows}} may not exist. Did you mean {{tasks.load.values.rows}}?",
      "passed_on.tasks.task": "{{task.load.values.rows}} may not exist. Did you mean {{tasks.load.values.rows}}?",
      "passed_on.tasks.types": "{{job.trigger.types}} may not exist. Did you mean {{job.trigger.type}}?",
      "passed_on.tasks.row": "{{tasks.q.output.row}} may not exist. Did you mean {{tasks.q.output.rows}}?",
      "passed_on.tasks.embedded": "{{tasks.load.value.rows}} may not exist. Did you mean {{tasks.load.values.rows}}?",
      "passed_on.tasks.spaced": "{{tasks.load.value.rows}} may not exist. Did you mean {{tasks.load.values.rows}}?",
      "passed_on.tasks.loop": "{{tasks.load.value.rows}} may not exist. Did you mean {{tasks.load.values.rows}}?",
    });
    expect(found).toHaveLength(7);
    for (const issue of found) {
      expect(issue.severity).toBe("error");
      expect(issue.fixHint).toMatch(/^Write "\w+" instead of "\w+"\. Deploy passes, then task "\w+" fails with "/);
      expect(readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]).toMatch(/^\s+v: ".*\{\{/);
    }
    expect(found.find((issue) => issue.taskId?.endsWith(".loop"))!.fixHint).toContain('task "loop_inner"');
  });

  test("in other task fields: each form is an error with deploy's own message", async () => {
    const found = (await inspect()).filter((issue) => issue.kind === IN_TASK && !issue.taskId?.includes(".replaced."));
    expect(found.map((issue) => task(issue.taskId)).sort()).toEqual(
      ["condition", "embedded", "job_parameter", "loop", "loop_inputs", "row", "spaced", "task", "types", "value"].map((key) => `in_task.tasks.${key}`),
    );
    const hint = (key: string) => found.find((issue) => issue.taskId?.endsWith(`.${key}`))!.fixHint;
    expect(hint("value")).toBe(`Write "values" instead of "value". Deploy fails with "Invalid reference: 'tasks.load.value.rows'. 'value' is unknown."`);
    expect(hint("task")).toContain(`'task.load.values.rows'. 'load' is unknown.`);
    expect(hint("types")).toContain(`Write "type" instead of "types". Deploy fails with "Invalid reference: 'job.trigger.types'. 'trigger' is unknown."`);
    expect(hint("job_parameter")).toContain(`'job.parameter.source'. 'parameter' is unknown.`);
    expect(hint("row")).toContain("only support the 'output.rows'");
  });

  const near = async () => (await inspect()).filter((issue) => issue.taskId?.startsWith("resources.jobs.correct."));
  test("near miss (run_job_reference_singular_plural): the correct forms, a value named value and other text stay quiet", async () => {
    expect((await near()).filter((issue) => issue.kind === PASSED_ON)).toEqual([]);
  });

  test("near miss (reference_singular_plural): {{task.name}}, output.first_row and output.row of a task that isn't SQL stay quiet", async () => {
    expect((await near()).filter((issue) => issue.kind === IN_TASK)).toEqual([]);
  });

  test("a task that isn't in the job is reported once, as an unknown task", async () => {
    expect((await near()).filter((issue) => issue.taskId?.endsWith(".unknown_task") && issue.severity === "error").map((issue) => issue.kind))
      .toEqual(["unknown_task_reference"]);
  });

  test("near miss (run_job_reference_singular_plural, run_job_parameter_singular, run_job_parameter_reference_with_dot): a job parameter of the same name replaces a Run Job value", async () => {
    const errors = (await inspect()).filter((issue) => issue.taskId?.startsWith("resources.jobs.replaced.") && issue.severity === "error");
    // Under another name nothing replaces it. In a notebook task deploy rejects it either way.
    expect(errors.map((issue) => [task(issue.taskId), issue.kind])).toEqual([["replaced.tasks.run_job_other_name", PASSED_ON], ["replaced.tasks.notebook", IN_TASK]]);
  });

  test("only the listed words in their own place count, never a name that looks alike", () => {
    for (const text of [
      "{{tasks.value.values.value}}", "{{tasks.row.output.rows}}", "{{task.name}}", "{{task.run_id}}", "{{job.parameters.parameter}}",
      "{{tasks.load.vlaue.rows}}", "{{tasks.load.valued.rows}}", "{{job.start_time.isodate}}", "tasks.load.value.rows", "${tasks.load.value.rows}",
      // Passed on as text, so it is not this mistake (live, CLI v1.32.0).
      "{{tasks.my-load.value.rows}}", "{{task.my-load.values.rows}}", "{{job.parameter.my-name}}",
    ]) expect(wordFormMistakes(text)).toEqual([]);
  });
});
