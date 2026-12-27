import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { InspectorIssue } from "../../../bundle/analysis/findings.js";
import { buildBundleOverview } from "../../../bundle/bundleOverview.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { collectWatchSpec } from "../../../bundle/watchedFiles.js";
import { checkedSentence } from "../../../webview/lib/overviewView.js";

const ROOT = path.resolve("src/test/fixtures/alert-empty-result");

async function read(file: string, target?: string) {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, file), "utf8")) as ParsedBundleConfig;
  const graph = await extractBundleGraph(bundle, ROOT, target ? { target } : {});
  const issues = buildInspectorIssues(graph, bundle, [], ROOT);
  return { bundle, graph, issues, found: issues.filter(({ kind }) => kind === "alert_empty_result_unknown") };
}

/** The alert, the YAML line it points to, and what the title says between the two fixed parts. */
function said({ resourceId, title, file, line }: InspectorIssue) {
  const where = /^Alert ".*" uses UNKNOWN for an empty result(.*), so deploy may fail\.$/.exec(title)![1];
  return [resourceId!.split(".").pop(), `${line} ${readFileSync(file!, "utf8").split(/\r?\n/)[line! - 1]!.trim()}`, where];
}

describe("alert_empty_result_unknown (#1250)", () => {
  let preview: Awaited<ReturnType<typeof read>>;
  let prod: Awaited<ReturnType<typeof read>>;
  beforeAll(async () => {
    [preview, prod] = await Promise.all([read("validated-bundle.json"), read("validated-bundle.prod.json", "prod")]);
  });

  test("without a target: points to the line to change, and names the targets when others are fine", () => {
    expect(preview.found.map(said)).toEqual([
      ["file_changed_in_prod", "195 file_path: ./src/unknown.dbalert.json", ' on target "dev"'],
      ["fixed_in_prod", "130 empty_result_state: UNKNOWN", ' on target "dev"'],
      ["from_file", "191 file_path: ./src/unknown.dbalert.json", ""],
      ["from_variable", "98 empty_result_state: ${var.when_empty}", ""],
      // The CLI keeps the alert's own value when a target sets nothing.
      ["null_in_prod", "178 empty_result_state: UNKNOWN", ""],
      ["quoted", '82 empty_result_state: "UNKNOWN"', ""],
      ["variable_in_prod", "114 empty_result_state: ${var.by_target}", ' on target "prod"'],
      ["written", "66 empty_result_state: UNKNOWN", ""],
      // Wrong on both, on a line of its own for each.
      ["wrong_in_each", "20 empty_result_state: UNKNOWN", ' on target "dev"'],
      ["wrong_in_each", "162 empty_result_state: UNKNOWN", ' on target "prod"'],
      ["wrong_in_prod", "34 empty_result_state: UNKNOWN", ' on target "prod"'],
      ["only_in_prod", "48 empty_result_state: UNKNOWN", ""],
    ]);
  });

  test("with a target: only what that target deploys, on the line that sets it", () => {
    expect(prod.found.map(said)).toEqual([
      ["from_file", "191 file_path: ./src/unknown.dbalert.json", ""],
      ["from_variable", "98 empty_result_state: ${var.when_empty}", ""],
      ["null_in_prod", "37 empty_result_state: null", ""],
      ["ok_file_wrong_in_prod", "41 file_path: ./src/unknown.dbalert.json", ""],
      ["only_in_prod", "48 empty_result_state: UNKNOWN", ""],
      ["quoted", '82 empty_result_state: "UNKNOWN"', ""],
      ["variable_in_prod", "114 empty_result_state: ${var.by_target}", ""],
      ["written", "66 empty_result_state: UNKNOWN", ""],
      ["wrong_in_each", "162 empty_result_state: UNKNOWN", ""],
      ["wrong_in_prod", "34 empty_result_state: UNKNOWN", ""],
    ]);
  });

  test("is a warning that says what to write, and in which file", () => {
    const fix = (key: string) => preview.found.find(({ resourceId }) => resourceId === `resources.alerts.${key}`)!.fixHint;
    const rest = "to OK, TRIGGERED or ERROR, whichever an empty result should mean. Without it, an empty result counts as ERROR.";
    expect(fix("written")).toBe(`Set empty_result_state ${rest}`);
    expect(fix("from_file")).toBe(`Set empty_result_state in unknown.dbalert.json ${rest}`);
    for (const { found } of [preview, prod]) {
      expect(new Set(found.map(({ severity }) => severity))).toEqual(new Set(["warning"]));
      expect(new Set(found.map(({ id }) => id)).size).toBe(found.length);
    }
  });

  test("near miss (alert_empty_result_unknown): other values, lowercase, not set, not known, and a file that is missing or not JSON stay quiet", () => {
    expect(preview.found.filter(({ resourceId }) => resourceId!.includes(".ok_"))).toEqual([]);
    expect(prod.found.map(({ resourceId }) => resourceId).filter((id) => id!.includes(".ok_"))).toEqual(["resources.alerts.ok_file_wrong_in_prod"]);
  });

  test("the alert's details say the setting was checked only when its value is known", () => {
    const details = (key: string, { graph, issues } = preview) =>
      checkedSentence(buildBundleOverview(graph, issues).groups.flatMap((group) => group.items).find(({ id }) => id === `resources.alerts.${key}`)!);
    expect(details("written")).toBe("Only its column names and empty result setting are checked.");
    expect(details("from_file")).toBe("Only its file and empty result setting are checked.");
    expect(details("ok_not_known")).toBe("Only its column names are checked.");
    expect(details("ok_not_set")).toBe("Only its column names are checked.");
    expect(details("file_changed_in_prod")).toBe("Only its file is checked.");
    // With a target picked, the CLI has read the alert file, its query too.
    expect(details("from_file", prod)).toBe("Only its file, column names and empty result setting are checked.");
  });

  test("changing the alert file checks the bundle again", () => {
    const { files } = collectWatchSpec(preview.graph, preview.bundle, ROOT, []);
    expect(files.has(path.join(ROOT, "src", "unknown.dbalert.json"))).toBe(true);
  });
});
