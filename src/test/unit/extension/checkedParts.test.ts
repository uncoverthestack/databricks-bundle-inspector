import { describe, expect, test } from "@jest/globals";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildBundleOverview, OVERVIEW_GROUPS, PARTLY_CHECKED_GROUPS, type OverviewItem } from "../../../bundle/bundleOverview.js";
import { checkAlertEmptyResults } from "../../../bundle/alertEmptyResultChecks.js";
import { checkedParts } from "../../../bundle/checkedParts.js";
import { extractBundleGraph, type BundleGraphNode, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { resourcesWithJudgedName } from "../../../bundle/rejectedSettings.js";
import { checkedSentence, foldedGroupIds, isUnchecked, uncheckedSentence } from "../../../webview/lib/overviewView.js";

// #1195: a dashboard said "File not found" and "Not checked yet" at once. The details now name the
// settings that were checked. Every bundle here is the Databricks CLI's own recorded output.
const FIXTURES = path.resolve("src/test/fixtures");

async function read(fixture: string, file = "validated-bundle.json", target?: string) {
  const root = path.join(FIXTURES, fixture);
  const bundle = JSON.parse(readFileSync(path.join(root, file), "utf8")) as ParsedBundleConfig;
  const graph = await extractBundleGraph(bundle, root, target ? { target } : {});
  const issues = buildInspectorIssues(graph, bundle, [], root);
  const overview = buildBundleOverview(graph, issues);
  const items = overview.groups.flatMap((group) => group.items).filter((item) => item.source === "bundle");
  return { overview, items, issues };
}
const said = (items: OverviewItem[], id: string) => {
  const item = items.find((entry) => entry.id === `resources.${id}`)!;
  return item.hasChecks ? checkedSentence(item) : uncheckedSentence(item);
};
const NOTHING_CHECKED = "Not checked yet. The inspector shows this resource but has no checks for it yet.";

describe("what the details say was checked", () => {
  test("a dashboard, alert and app name the file or folder, also when it is missing", async () => {
    const { items } = await read("resource-paths");
    expect(said(items, "dashboards.present_dashboard")).toBe("Only its file is checked.");
    expect(said(items, "dashboards.missing_dashboard")).toBe("Only its file is checked.");
    expect(said(items, "alerts.missing_alert")).toBe("Only its file is checked.");
    expect(said(items, "apps.present_app")).toBe("Only its name and folder are checked.");
  });

  test("near miss: a path from a variable or in the workspace wasn't checked, so it isn't named", async () => {
    const { items } = await read("resource-paths");
    expect(said(items, "dashboards.variable_dashboard")).toBe(NOTHING_CHECKED);
    expect(said(items, "apps.workspace_app")).toBe("Only its name is checked.");
  });

  test("an alert's column names are named only when its query could be read", async () => {
    const { items } = await read("alert-columns");
    expect(said(items, "alerts.c01_control")).toBe("Only its column names are checked.");
    expect(said(items, "alerts.c08_count_star")).toBe(NOTHING_CHECKED);
  });

  test("with a target picked, the CLI has read the alert's file, so both are named", async () => {
    const { items } = await read("target-file-paths", "validated-bundle.dev.json", "dev");
    expect(said(items, "alerts.stock")).toBe("Only its file and column names are checked.");
    expect(said(items, "dashboards.sales")).toBe("Only its file is checked.");
  });

  test("a schema and a volume name their name, unless it is only a variable nothing fills", async () => {
    const { items } = await read("rejected-settings");
    expect(said(items, "schemas.capitals")).toBe("Only its name is checked.");
    expect(said(items, "volumes.symbols")).toBe("Only its name is checked.");
    expect(said(items, "volumes.unknown")).toBe(NOTHING_CHECKED);
    // Each target fills this one, so each target's name was judged.
    expect(said(items, "apps.bad_in_prod")).toBe("Only its name and folder are checked.");
  });

  test("a type with no checks says so about the type, and a job says nothing", async () => {
    const { items } = await read("copy-review-markdown");
    expect(said(items, "registered_models.model")).toBe("Not checked yet. The inspector shows this resource but has no checks for its type yet.");
    const job = items.find((item) => item.kind === "job")!;
    expect(job.hasChecks).toBe(true);
    expect(checkedSentence(job)).toBe("");
  });

  test("a group with a checked box is never folded or headed as not checked", async () => {
    const { overview } = await read("rejected-settings");
    const catalog = overview.groups.find((group) => group.id === "unity_catalog")!;
    expect(isUnchecked(overview, catalog)).toBe(false);
    expect(foldedGroupIds(overview).has("unity_catalog")).toBe(false);
  });
});

describe("the partly checked types stay the same as the checks", () => {
  test("no resource in any recorded bundle has a finding of its own check and says it isn't checked", async () => {
    const OWN = new Set(["missing_file", "alert_column_not_found", "alert_empty_result_unknown", "invalid_app_name", "invalid_schema_name", "invalid_volume_name", "secret_value_not_variable", "secret_variable_has_default"]);
    const seen = new Set<string>();
    for (const fixture of readdirSync(FIXTURES)) {
      if (!existsSync(path.join(FIXTURES, fixture, "validated-bundle.json"))) continue;
      const { items, issues } = await read(fixture);
      for (const issue of issues.filter((entry) => OWN.has(entry.kind) && !entry.taskId)) {
        const item = items.find((entry) => entry.id === issue.resourceId);
        if (!item) continue;
        seen.add(item.resourceGroup!);
        expect([fixture, item.id, item.hasChecks]).toEqual([fixture, item.id, true]);
      }
    }
    expect([...seen].sort()).toEqual(expect.arrayContaining(["alerts", "apps", "dashboards", "schemas", "volumes"]));
  });

  test("the list names exactly what the checks can judge, for every resource type", () => {
    const settings = {
      name: "x", file_path: "./x.json", source_code_path: "./x",
      query_text: "select 1 as total", evaluation: { source: { name: "total" }, empty_result_state: "OK" },
    };
    const partly = Object.fromEntries(
      OVERVIEW_GROUPS.flatMap((group) => group.resourceGroups).flatMap((group) => {
        const node = { id: `resources.${group}.x`, resourceGroup: group, resourceKey: "x", sourceFile: "/b/databricks.yml", data: settings } as unknown as BundleGraphNode;
        const output = { resources: { [group]: { x: settings } } };
        const { judged } = checkAlertEmptyResults(output, [], undefined, () => undefined);
        const parts = checkedParts(node, resourcesWithJudgedName(output), judged);
        return parts.length > 0 ? [[group, parts]] : [];
      }),
    );
    expect(partly).toEqual(PARTLY_CHECKED_GROUPS);
  });
});
