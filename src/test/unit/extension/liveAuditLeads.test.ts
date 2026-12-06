import { beforeAll, describe, expect, test } from "@jest/globals";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";

// CLI v1.30.0 structural output; paired live cases and controls recorded under #871.
const root = path.resolve(__dirname, "../../fixtures/live-audit-leads");
let issues: InspectorIssue[];
beforeAll(async () => {
  const config = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
  issues = buildInspectorIssues(graph, config, [], root);
});
const matching = (job: string, kind: string) => issues.filter(i => i.kind === kind && ((i.taskId ?? "").startsWith(`resources.jobs.${job}.`) || i.resourceId === `resources.jobs.${job}`));

describe("remaining audit leads", () => {
  test.each(["result_state", "error_code"])("unknown task %s references fail deploy", field => {
    const found = matching(`unknown_task_${field}_broken`, "unknown_task_reference");
    expect(found).toHaveLength(1);
    expect(found[0]?.file).toBe(path.join(root, "databricks.yml"));
    expect(found[0]?.line).toBeGreaterThan(0);
  });
  test("near miss (unknown_task_reference): references name an existing task", () => {
    for (const field of ["result_state", "error_code"]) expect(matching(`unknown_task_${field}_working`, "unknown_task_reference")).toEqual([]);
  });
  test("bare hyphens in a condition reference need quoting", () => {
    expect(matching("hyphenated_task_reference_bare", "task_reference_needs_quotes")).toHaveLength(1);
  });
  test("near miss (task_reference_needs_quotes): backticks quote the whole task key", () => {
    expect(matching("hyphenated_task_reference_quoted", "task_reference_needs_quotes")).toEqual([]);
  });
  test("quoted task references still check missing keys", () => {
    expect(matching("quoted_task_value_key_broken", "task_value_key_not_set")).toHaveLength(1);
  });
  test("near miss (task_value_key_not_set): a quoted task sets the key", () => {
    expect(matching("quoted_task_value_key_working", "task_value_key_not_set")).toEqual([]);
  });
  test("ELSEIF marker is checked", () => expect(matching("sql_elseif_parameter_broken", "widget_not_set")).toHaveLength(1));
  test("near miss (sql_parameter_not_set): ELSEIF marker has a binding", () => expect(matching("sql_elseif_parameter_working", "widget_not_set")).toEqual([]));
  test("VERSION AS OF marker is checked", () => expect(matching("sql_version_parameter_broken", "widget_not_set")).toHaveLength(1));
  test("near miss (widget_not_set): VERSION AS OF has a binding or a literal", () => {
    for (const variant of ["bound", "working"]) expect(matching(`sql_version_parameter_${variant}`, "widget_not_set")).toEqual([]);
  });
  test("requirements file is excluded", () => expect(matching("gitignored_requirements_broken", "excluded_from_sync")).toHaveLength(1));
  test("near miss (excluded_from_sync): requirements file is uploaded", () => expect(matching("gitignored_requirements_working", "excluded_from_sync")).toEqual([]));
  test("environment_key on an older classic runtime fails deploy", () => expect(matching("environment_new_cluster_broken", "environment_on_legacy_compute")).toHaveLength(1));
  test("near miss (environment_on_legacy_compute): serverless environment or classic without an environment", () => {
    for (const variant of ["working", "classic_control"]) expect(matching(`environment_new_cluster_${variant}`, "environment_on_legacy_compute")).toEqual([]);
  });
  test("near miss (environment_on_legacy_compute): newer or unknown compute may support environments", () => {
    for (const job of ["runtime_19", "existing_cluster_unknown", "runtime_variable"]) expect(matching(job, "environment_on_legacy_compute")).toEqual([]);
  });
  test("two types in one trigger silently lose a type", () => expect(matching("multiple_trigger_types_broken", "multiple_trigger_types")).toHaveLength(1));
  test("near miss (multiple_trigger_types): periodic alone is kept", () => expect(matching("multiple_trigger_types_working", "multiple_trigger_types")).toEqual([]));
  test("near miss (widget_not_set): %run inherits caller-created widgets and task parameters", () => {
    for (const variant of ["caller_created", "task_parameter", "working"]) expect(matching(`run_widget_inheritance_${variant}`, "widget_not_set")).toEqual([]);
  });
});

describe("requirements after a target is selected", () => {
  test("reports the same ignored file after the CLI rewrites the requirements flag", async () => {
    const targetRoot = path.resolve(__dirname, "../../fixtures/live-audit-leads-target");
    const config = JSON.parse(readFileSync(path.join(targetRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await extractBundleGraph(config, targetRoot);
    expect(buildInspectorIssues(graph, config, [], targetRoot).filter(i => i.kind === "excluded_from_sync")).toHaveLength(1);
    expect(graph.environmentPaths).toContain(path.join(targetRoot, "requirements.txt"));
  });
  test("near miss (excluded_from_sync): a selected target uploads the requirements file", async () => {
    const source = path.resolve(__dirname, "../../fixtures/live-audit-leads-target");
    const targetRoot = mkdtempSync(path.join(tmpdir(), "dbi-target-req-"));
    try {
      cpSync(source, targetRoot, { recursive: true });
      writeFileSync(path.join(targetRoot, ".gitignore"), "# requirements file is uploaded\n");
      const config = JSON.parse(readFileSync(path.join(targetRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
      const graph = await extractBundleGraph(config, targetRoot);
      expect(buildInspectorIssues(graph, config, [], targetRoot).filter(i => i.kind === "excluded_from_sync")).toEqual([]);
    } finally { rmSync(targetRoot, { recursive: true, force: true }); }
  });
});
