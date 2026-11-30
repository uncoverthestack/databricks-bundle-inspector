import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

// The alert-columns fixture (#572), from the Databricks CLI's own output. Each alert was deployed
// and run as a job's alert_task (CLI v1.28.0, serverless warehouse, 2026-11-29, two runs each):
// see the fixture's README. A finding only on alerts whose run failed, and only where every
// column the query returns has a name the inspector reads.
const ROOT = path.resolve("src/test/fixtures/alert-columns");

async function findings() {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  return buildInspectorIssues(graph, bundle, [], ROOT)
    .filter((issue) => issue.kind === "alert_column_not_found")
    .map((issue) => {
      const at = readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!.trim();
      return `${issue.resourceId} | ${issue.severity} | ${at} | ${issue.title}`;
    })
    .sort();
}

describe("alert_column_not_found", () => {
  test("reports the alerts whose run failed, where the query's columns can be read", async () => {
    expect(await findings()).toEqual([
      'resources.alerts.c02_wrong | warning | name: "value" | The alert\'s query may not return a column named "value", so the alert may fail when it runs. Did you mean "total"?',
      'resources.alerts.c04_cte_inner | warning | name: "revenue" | The alert\'s query may not return a column named "revenue", so the alert may fail when it runs. Did you mean "total"?',
      'resources.alerts.c10_thr_bad | warning | name: "nope" | The alert\'s query may not return a column named "nope", so the alert may fail when it runs.',
      'resources.alerts.c13_mixed_lower | warning | name: "total" | The alert\'s query may not return a column named "total", so the alert may fail when it runs. Did you mean "Total"?',
    ]);
  });

  test("near miss (alert_column_not_found): alerts whose run passed get no finding", async () => {
    const found = (await findings()).join("\n");
    for (const quiet of ["c01_control", "c03_cte_ok", "c05_cte_star_ok", "c07_count_1", "c09_thr_ok", "c11_qualified",
      "c12_mixed_ok", "c14_implicit_alias", "c15_backtick", "c16_sum_unaliased", "c17_lit_spaces"]) {
      expect(found).not.toContain(`resources.alerts.${quiet} `);
    }
  });

  test("says nothing when a column has no name it can read, even where the run failed", async () => {
    // c06 (`select *`) and c08 (`count(*)`, which Databricks names "count(1)") failed live.
    const found = (await findings()).join("\n");
    expect(found).not.toContain("c06_cte_star_wrong");
    expect(found).not.toContain("c08_count_star");
  });
});
