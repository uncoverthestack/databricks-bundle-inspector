import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";

/**
 * `%run` in a cell with other code (#935), from the run-shares-cell fixture's recorded
 * `bundle validate` output: one job per case. What Databricks does is in the live probe
 * run_shares_cell.
 */
const ROOT = path.resolve("src/test/fixtures/run-shares-cell");
const byJob = new Map<string, InspectorIssue[]>();

beforeAll(async () => {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  const jobOf = new Map(graph.nodes.map((node) => [node.id, node.parentId]));
  for (const issue of buildInspectorIssues(graph, bundle, [], ROOT)) {
    if (issue.severity === "info") continue;
    const job = String(jobOf.get(issue.taskId ?? "") ?? "").replace(/^resources\.jobs\./, "");
    byJob.set(job, [...(byJob.get(job) ?? []), issue]);
  }
});

const findings = (job: string) => (byJob.get(job) ?? []).map((issue) => `${issue.kind}:${issue.line}`);

describe("%run in a cell with other lines (#935)", () => {
  test.each([["code_below", "run_shares_cell:3"], ["magic_code_below", "run_shares_cell:3"], ["code_below_after_comment", "run_shares_cell:3"], ["comment_below", "run_shares_cell:3"], ["two_runs", "run_shares_cell:3"], ["widget_code_above", "widget_not_set:7"], ["comment_above", "widget_not_set:7"]])("%s gives %s", (job, expected) => {
    expect(findings(job)).toEqual([expected]);
  });

  test("a Jupyter cell with code below %run is reported", () => {
    expect((byJob.get("jupyter_code_below") ?? []).map((issue) => issue.kind)).toEqual(["run_shares_cell"]);
  });

  test("a lost widget says to give %run its own cell", () => {
    expect(byJob.get("widget_code_above")?.[0]?.fixHint).toContain("Put %run ./helper in a cell by itself");
  });

  test.each(["own_cell", "value_below", "blank_below", "code_in_next_cell", "code_above_no_widget", "widget_passed", "also_in_own_cell", "text_cell", "jupyter_own_cell"])("near miss (run_shares_cell): %s", (job) => {
    expect(findings(job)).toEqual([]);
  });
});
