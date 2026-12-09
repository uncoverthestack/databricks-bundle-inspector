import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

// The resource-paths fixture (#960), from the Databricks CLI's own structural preview output.
// With a real target, `bundle validate` stops on a missing dashboard or alert file_path and on a
// missing app source_code_path (live, CLI v1.30.0, 2026-12-09); the preview gave no finding.
const ROOT = path.resolve("src/test/fixtures/resource-paths");

async function findings() {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  return buildInspectorIssues(graph, bundle, [], ROOT)
    .filter((issue) => issue.kind === "missing_file")
    .map((issue) => {
      const at = readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!.trim();
      return `${issue.resourceId} | ${path.relative(ROOT, issue.file!).replaceAll("\\", "/")} | ${at} | ${issue.title}`;
    })
    .sort();
}

describe("missing_file for dashboards, alerts and apps", () => {
  test("reports each missing path at its own line, relative to the YAML file it is written in", async () => {
    expect(await findings()).toEqual([
      "resources.alerts.missing_alert | databricks.yml | file_path: ./src/nope.dbalert.json | File not found",
      "resources.apps.file_app | databricks.yml | source_code_path: ./src/app/app.py | Not a folder",
      "resources.apps.missing_app | databricks.yml | source_code_path: ./src/no_app | Folder not found",
      "resources.dashboards.included_missing | resources/included.yml | file_path: ../src/inner.lvdash.json | File not found",
      "resources.dashboards.missing_dashboard | databricks.yml | file_path: ./src/nope.lvdash.json | File not found",
    ]);
  });

  test("near miss (missing_file): present files, a folder for an app, a variable and a workspace path get no finding", async () => {
    const ids = (await findings()).map((line) => line.split(" | ")[0]);
    for (const id of ["present_dashboard", "variable_dashboard", "included_present", "present_app", "workspace_app"]) {
      expect(ids.some((found) => found?.endsWith(`.${id}`))).toBe(false);
    }
  });
});
