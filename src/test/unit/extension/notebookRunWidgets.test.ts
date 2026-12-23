import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";
import { collectWatchSpec } from "../../../bundle/watchedFiles.js";

/**
 * A notebook started with `dbutils.notebook.run` that reads a widget the call doesn't pass
 * (#936), from the notebook-run-widgets fixture's recorded `bundle validate` output: one job
 * per case. What Databricks does is in the live probe notebook_run_widget_not_passed.
 */
const ROOT = path.resolve("src/test/fixtures/notebook-run-widgets");
let byJob: Map<string, InspectorIssue[]>;
let watched: ReadonlySet<string>;

beforeAll(async () => {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  watched = new Set(collectWatchSpec(graph, bundle, ROOT, []).files);
  const jobOf = new Map(graph.nodes.map((node) => [node.id, node.parentId]));
  byJob = new Map();
  for (const issue of buildInspectorIssues(graph, bundle, [], ROOT)) {
    if (issue.kind !== "widget_not_set") continue;
    const job = String(jobOf.get(issue.taskId ?? "") ?? "").replace(/^resources\.jobs\./, "");
    byJob.set(job, [...(byJob.get(job) ?? []), issue]);
  }
});

const findings = (job: string) => byJob.get(job) ?? [];

describe("widgets a dbutils.notebook.run call doesn't pass (#936)", () => {
  test.each(["missing", "no_arguments", "empty_arguments", "keyword_arguments", "letter_case", "task_parameter", "job_parameter", "caller_widget", "sql_child", "run_in_child", "read_before_create", "two_calls"])("reports %s once", (job) => {
    expect(findings(job).map((issue) => issue.title)).toEqual([
      expect.stringMatching(/^Notebook "\.\/child\w*", run with dbutils\.notebook\.run, reads widget "x", which may not be set\.$/),
    ]);
  });

  test.each(["passed", "passed_from_variable", "default_in_child", "guard_in_child", "dynamic_create_in_child", "caught", "arguments_variable", "arguments_spread", "arguments_key_variable", "arguments_splat", "path_variable", "never_runs"])("near miss (widget_not_set): %s", (job) => {
    expect(findings(job)).toEqual([]);
  });

  test("points at the call, and shows what to pass", () => {
    const [issue] = findings("two_calls");
    expect(issue).toMatchObject({ file: path.join(ROOT, "src/two_calls.py"), line: 3 });
    expect(issue?.fixHint).toContain('{"x": "<value>"}');
  });

  test("watches the started notebook and the ones it runs", () => {
    expect(watched).toContain(path.join(ROOT, "src/child_run.py"));
    expect(watched).toContain(path.join(ROOT, "src/child.py"));
  });

  test("a read before the widget is created says to move the line", () => {
    expect(findings("read_before_create")[0]?.fixHint).toContain("before creating it");
  });

  test.each(["removed_same_cell", "all_removed_same_cell"])("%s: a passed widget the notebook removes and reads in one cell, shown on that read", (job) => {
    const [issue, ...others] = findings(job);
    expect(others).toEqual([]);
    expect(issue).toMatchObject({
      title: `Notebook "./child_${job}", run with dbutils.notebook.run, may read widget "x" after removing it.`,
      file: path.join(ROOT, `src/child_${job}.py`), line: 3,
    });
  });

  test.each(["removed_earlier_cell", "all_removed_earlier_cell", "read_before_removed", "removed_then_created", "removed_then_dynamic_create", "removed_maybe", "other_removed", "removed_guarded"])("near miss (widget_not_set): %s", (job) => {
    expect(findings(job)).toEqual([]);
  });
});
