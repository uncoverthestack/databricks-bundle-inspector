import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "@jest/globals";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { jobParameterReferences } from "../../../bundle/jobSettings.js";
import { effectiveParameters } from "../../../bundle/parameterValues.js";
import { unquotedReferences } from "../../../bundle/referenceBackticks.js";

const ROOT = path.resolve("src/test/fixtures/reference-needs-backticks");
const AS_TEXT = "reference_needs_backticks";
const REFUSED = "task_reference_needs_quotes";

async function inspect(job: string) {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await extractBundleGraph(bundle, ROOT);
  return buildInspectorIssues(graph, bundle, [], ROOT).filter((issue) => issue.taskId?.startsWith(`resources.jobs.${job}.`));
}
const task = (id: string | undefined) => id?.split(".").at(-1);
const title = (written: string, corrected: string) => `{{${written}}} may be passed on as plain text. Did you mean {{${corrected}}}?`;
const MY_LOAD = title("tasks.my-load.values.rows", "tasks.`my-load`.values.rows");

describe("a hyphenated name without backticks (#1124)", () => {
  test("passed on as text: one warning per task, on its line, with the right form", async () => {
    const found = (await inspect("passed_as_text")).filter((issue) => issue.kind === AS_TEXT);
    expect(Object.fromEntries(found.map((issue) => [task(issue.taskId), issue.title]))).toEqual({
      notebook: MY_LOAD,
      embedded: MY_LOAD,
      spaced: MY_LOAD,
      value_key: title("tasks.load.values.my-key", "tasks.load.values.`my-key`"),
      both_names: title("tasks.my-load.values.my-key", "tasks.`my-load`.values.`my-key`"),
      half_quoted: title("tasks.`my-load`.values.my-key", "tasks.`my-load`.values.`my-key`"),
      job_parameter: title("job.parameters.my-name", "job.parameters.`my-name`"),
      undeclared: title("job.parameters.no-such", "job.parameters.`no-such`"),
      result_state: title("tasks.my-load.result_state", "tasks.`my-load`.result_state"),
      sql_rows: title("tasks.my-sql.output.rows", "tasks.`my-sql`.output.rows"),
      python: MY_LOAD,
      sql: MY_LOAD,
      run_job: MY_LOAD,
      run_job_parameter: title("job.parameters.my-name", "job.parameters.`my-name`"),
      loop: MY_LOAD,
      input_key: title("input.my-key", "input.`my-key`"),
    });
    expect(found).toHaveLength(16);
    for (const issue of found) {
      expect(issue.severity).toBe("warning");
      expect(readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]).toMatch(/^\s+(?:v:|-) ".*\{\{/);
    }
    expect(found.find((issue) => task(issue.taskId) === "loop")!.fixHint).toContain('task "loop_inner" gets this text instead of the value');
  });

  test("no other finding says deploy or the run fails on a reference that is only text", async () => {
    expect((await inspect("passed_as_text")).filter((issue) => issue.severity === "error")).toEqual([]);
  });

  test("a hyphenated value key of a task that isn't in the job is one mistake, not two", async () => {
    const found = (await inspect("missing_task")).filter((issue) => issue.severity !== "info").map((issue) => `${task(issue.taskId)}:${issue.kind}`);
    expect(found.sort()).toEqual([
      // Two references, and the second one is real: deploy fails on it.
      `both:${AS_TEXT}`, "both:unknown_task_reference",
      `bare:${AS_TEXT}`, "hyphen_in_backticks:unknown_task_reference", "no_hyphen:unknown_task_reference", `quoted_task:${AS_TEXT}`,
    ].sort());
  });

  test("in a condition and a loop's inputs deploy fails, so it is an error", async () => {
    const found = (await inspect("refused")).filter((issue) => issue.severity === "error");
    expect(found.map((issue) => [issue.kind, task(issue.taskId), issue.title])).toEqual([
      [REFUSED, "condition", 'Quote task key "my-load" in this reference: deploy may reject the hyphen.'],
      [REFUSED, "inputs", 'Quote task key "my-load" in this reference: deploy may reject the hyphen.'],
      [REFUSED, "inputs_key", 'Quote value key "my-list" in this reference: deploy may reject the hyphen.'],
      [REFUSED, "inputs_parameter", 'Quote job parameter "my-list" in this reference: deploy may reject the hyphen.'],
    ]);
    expect(found[1]!.fixHint).toContain("Use {{tasks.`my-load`.values.list}}");
    expect((await inspect("refused")).filter((issue) => issue.kind === AS_TEXT)).toEqual([]);
  });

  test("near miss (reference_needs_backticks): backticks, a hyphen around a reference and other text stay quiet", async () => {
    expect((await inspect("correct")).filter((issue) => issue.kind === AS_TEXT)).toEqual([]);
  });

  test("near miss (reference_needs_backticks): a job parameter of the same name replaces the task's value", async () => {
    expect((await inspect("replaced")).filter((issue) => issue.kind === AS_TEXT)).toEqual([]);
  });

  test("near miss (task_reference_needs_quotes): a loop's inputs with the task key in backticks stay quiet", async () => {
    expect((await inspect("correct")).filter((issue) => issue.kind === REFUSED)).toEqual([]);
  });

  test("the correct forms get no warning or error of any kind", async () => {
    expect((await inspect("correct")).filter((issue) => issue.severity !== "info").map((issue) => [issue.kind, issue.title])).toEqual([]);
  });

  test("the panels follow a job parameter written in backticks, and show the text without them", async () => {
    const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await extractBundleGraph(bundle, ROOT);
    const parameter = (id: string) => effectiveParameters(graph.nodes.find((node) => node.id === `resources.jobs.${id}`)!.taskData!).get("v");
    expect(parameter("correct.tasks.job_parameter")).toMatchObject({ value: { state: "known", value: "a" }, origin: { jobParameter: "my-name" } });
    const bare = parameter("passed_as_text.tasks.job_parameter")!;
    expect(bare.value).toEqual({ state: "runtime", written: "{{job.parameters.my-name}}" });
    expect(bare.origin.jobParameter).toBeUndefined();
  });

  test("only the reference forms run live count", () => {
    for (const text of [
      "{{tasks.my_load.values.rows}}", "{{tasks.`my-load`.values.rows}}", "tasks.my-load.values.rows", "${tasks.my-load.values.rows}",
      "{{my-text}}", "{{job.my-thing}}", "{{task.my-thing}}", "{{input}}", "{{tasks.my-load.unknown}}", "{tasks.my-load.values.rows}",
      "{{job.parameters.[my-name]}}", "{{tasks..values.a-b}}",
    ]) expect(unquotedReferences(text)).toEqual([]);
  });

  test("every reference in a text is read, with each name that needs backticks", () => {
    expect(unquotedReferences("{{tasks.a-b.values.c-d}}/{{ job.parameters.e-f }}/{{job.parameters.g}}")).toEqual([
      { written: "tasks.a-b.values.c-d", corrected: "tasks.`a-b`.values.`c-d`", names: [{ what: "task key", name: "a-b" }, { what: "value key", name: "c-d" }] },
      { written: "job.parameters.e-f", corrected: "job.parameters.`e-f`", names: [{ what: "job parameter", name: "e-f" }] },
    ]);
  });

  test("a job parameter with a hyphen is only referred to in backticks", () => {
    expect(jobParameterReferences("{{job.parameters.a-b}} {{job.parameters.a-b.c}} {{job.parameters.`c-d`}} {{job.parameters.e}}")).toEqual(["c-d", "e"]);
  });
});
