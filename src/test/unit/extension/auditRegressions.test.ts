import { describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { notCheckedIn } from "../../../bundle/notChecked.js";
import { extractDatabricksVersion, isOlderThanSupported } from "../../../databricksCli/parsing.js";
import { targetOnlyJobFindings } from "../../../cli/check.js";

const fixtures = path.resolve(__dirname, "../../fixtures/confirmed-audit");
const inspect = async (name: string, root = path.join(fixtures, name)) => {
  const config = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
  return { graph, issues: buildInspectorIssues(graph, config, [], root), root };
};

describe("confirmed audit regressions, from CLI v1.30.0 structural previews", () => {
  test("duplicate YAML keys retain valid paths and source locations", async () => {
    const { issues } = await inspect("duplicate_yaml");
    const missing = issues.filter((issue) => issue.kind === "missing_file");
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ line: 12 });
    expect(missing[0]?.file).toContain("job.yml");
    expect(issues.some((issue) => issue.kind === "unused_parameter")).toBe(true);
  });

  test("repeated nested YAML aliases do not discard the defining file", async () => {
    const { graph, issues } = await inspect("many_aliases");
    expect(graph.nodes.filter((node) => node.nodeType === "task")).toHaveLength(50);
    expect(issues.filter((issue) => issue.kind === "missing_file")).toEqual([]);
  });

  test.each(["complex_parameters", "complex_parameters_control"])("reads parameter names from %s", async (name) => {
    const { issues } = await inspect(name);
    expect(issues.filter((issue) => ["unknown_job_parameter", "widget_not_set", "unused_parameter"].includes(issue.kind))).toEqual([]);
  });

  test("a scalar widget parameter named parameters stays a string", async () => {
    const { graph, issues } = await inspect("json_parameter_string");
    const task = graph.nodes.find((node) => node.nodeType === "task");
    const value = task?.taskData?.taskParameterReferences.find((parameter) => parameter.name === "parameters")?.effectiveValue;
    expect(value).toBe("${var.json}");
    expect(issues.filter((issue) => issue.kind === "widget_not_set")).toEqual([]);
  });

  test.each(["runtime_overridden", "complex_field_overridden"])("does not judge an unused default in %s", async (name) => {
    const { issues } = await inspect(name);
    expect(issues.filter((issue) => ["runtime_end_of_support", "unresolved_variable"].includes(issue.kind))).toEqual([]);
  });

  test("nested include fields neither load nor hide an excluded resource file", async () => {
    const { issues } = await inspect("nested_include");
    expect(issues.filter((issue) => issue.kind === "duplicate_task_key")).toEqual([]);
    expect(issues.filter((issue) => issue.kind === "resource_not_included")).toHaveLength(1);
  });

  test("an external task-value helper does not establish that a key is missing", async () => {
    const { issues, graph } = await inspect("task_value_helper");
    expect(issues.filter((issue) => issue.kind === "task_value_key_not_set")).toEqual([]);
    expect(notCheckedIn(graph).some((item) => item.reason === "dynamic_task_value_sets")).toBe(true);
  });

  test("tasks added by a target receive explicit coverage notes", async () => {
    const { graph, root } = await inspect("target_added_tasks");
    expect(graph.targetOnlyJobs).toEqual([expect.objectContaining({ jobKey: "j", targets: ["prod"], taskKeys: ["extra"] })]);
    expect(targetOnlyJobFindings(graph.targetOnlyJobs, root, "0.10.0")[0]?.message).toContain('Tasks "extra"');
  });

  test("a target override is not called an added task when the base task list is a variable", async () => {
    const { graph } = await inspect("target_tasks_from_variable");
    expect(graph.targetOnlyJobs).toEqual([]);
  });

  test("Helm resources requests and limits are not bundle resources", async () => {
    const { issues } = await inspect("helm_yaml");
    expect(issues.filter((issue) => issue.kind === "resource_not_included")).toEqual([]);
  });

  test.each(["sync_dot_include", "sync_dot_clash"])("normalizes sync rules in %s", async (name) => {
    const { issues } = await inspect(name);
    expect(issues.filter((issue) => ["excluded_from_sync", "same_workspace_path"].includes(issue.kind))).toEqual([]);
  });

  test("an included file's sync patterns are relative to that file", async () => {
    const { issues } = await inspect("sync_relative_include");
    expect(issues.filter((issue) => issue.kind === "excluded_from_sync")).toHaveLength(1);
  });

  test("target sync rules require a target instead of making a false exclusion claim", async () => {
    const { issues, graph } = await inspect("target_sync_include");
    expect(issues.filter((issue) => issue.kind === "excluded_from_sync")).toEqual([]);
    expect(notCheckedIn(graph).some((item) => item.reason === "sync_rules_in_targets")).toBe(true);
  });

  test("development CLI builds retain their version and are not classified as obsolete", () => {
    const version = extractDatabricksVersion("Databricks CLI v0.0.0-dev");
    expect(version).toBe("v0.0.0-dev");
    expect(isOlderThanSupported(version)).toBe(false);
    expect(isOlderThanSupported("v0.0.0")).toBe(true);
  });

  test("live-confirmed broken widget guards warn, and their working controls stay quiet", async () => {
    const { issues } = await inspect("widget_guards");
    const reads = issues.filter((issue) => issue.kind === "widget_not_set");
    // Known gap (#1454): what an except catches or does isn't judged, so analysis_exception_broken,
    // nested_raise_broken and wrong_exception_broken get no warning, though their runs fail.
    expect(reads.map((issue) => issue.taskName).sort()).toEqual([
      "delayed_function_broken", "ipy_python_before_sql_broken", "ipy_sql_before_python_broken",
      "mutated_snapshot_broken", "python_before_sql_broken", "sql_before_python_broken",
    ]);
  });

  test("serverless_task_libraries: a task-level library list is refused at deploy", async () => {
    const root = path.resolve(__dirname, "../../liveRules/probes/serverless_task_libraries/broken");
    const { issues } = await inspect("", root);
    expect(issues.filter((issue) => issue.kind === "serverless_task_libraries")).toHaveLength(1);
  });

  test("near miss (serverless_task_libraries): every target puts the task on a cluster", async () => {
    const { issues } = await inspect("serverless_libraries_all_targets_cluster");
    expect(issues.filter((issue) => issue.kind === "serverless_task_libraries")).toEqual([]);
  });

  test("serverless_task_libraries: a target that leaves the task on serverless still fails deploy", async () => {
    const { issues } = await inspect("serverless_libraries_some_targets_cluster");
    const found = issues.filter((issue) => issue.kind === "serverless_task_libraries");
    expect(found.map((issue) => issue.title)).toEqual([
      'Move the libraries of task "t" to an environment: serverless tasks can\'t have them, so deploy may fail.',
      'Move the libraries of task "loop_inner" to an environment: serverless tasks can\'t have them, so deploy may fail.',
    ]);
  });

  test("a ! sync pattern below the bundle root is joined as the CLI does, so it no longer re-includes", async () => {
    const { issues } = await inspect("sync_subfolder_negation");
    const excluded = issues.filter((issue) => issue.kind === "excluded_from_sync");
    expect(excluded).toHaveLength(1);
    expect(excluded[0]?.title).toBe(
      'Change the sync.exclude pattern "../src/*" in resources/sync.yml: it stops "./src/keep.py" from being deployed, so it may be missing at run time.',
    );
    expect(excluded[0]?.fixHint).toBe(
      "Remove the pattern from sync.exclude in resources/sync.yml (line 3), or change it so it no longer matches this file.",
    );
  });

  test("a sync.exclude pattern written in two files lists both in the fix (#869)", async () => {
    const { issues } = await inspect("sync_pattern_two_places");
    const excluded = issues.filter((issue) => issue.kind === "excluded_from_sync");
    expect(excluded.map((issue) => [issue.title, issue.fixHint])).toEqual([[
      'Change the sync.exclude pattern "../src/*" in resources/sync.yml: it stops "./src/keep.py" from being deployed, so it may be missing at run time.',
      "Remove the pattern from sync.exclude in resources/sync.yml (line 3) and databricks.yml (lines 7 and 9), or change it so it no longer matches this file.",
    ]]);
  });

  test("near miss: a ! sync pattern in the root file still re-includes", async () => {
    const { issues } = await inspect("sync_root_negation");
    expect(issues.filter((issue) => issue.kind === "excluded_from_sync")).toEqual([]);
  });

  test("near miss (serverless_task_libraries): a serverless task without task-level libraries", async () => {
    const root = path.resolve(__dirname, "../../liveRules/probes/serverless_task_libraries/working");
    const { issues } = await inspect("", root);
    expect(issues.filter((issue) => issue.kind === "serverless_task_libraries")).toEqual([]);
  });

  test("escaped $${var.x} paths and job settings are not treated as unresolved or outside-file variable references (#609)", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "dbi-escaped-dollar-"));
    const previousEnv = process.env.BUNDLE_VAR_x;
    process.env.BUNDLE_VAR_x = "from_env";
    try {
      mkdirSync(path.join(root, "src"), { recursive: true });
      writeFileSync(path.join(root, "src", "$${var.x}.py"), "print(1)\n");
      writeFileSync(
        path.join(root, "databricks.yml"),
        [
          "bundle:",
          "  name: escaped_dollar",
          "variables:",
          "  x:",
          "    default: unused_default",
          "targets:",
          "  dev:",
          "    variables:",
          "      x: dev_val",
          "resources:",
          "  jobs:",
          "    j:",
          "      name: j",
          "      tasks:",
          "        - task_key: ok_task",
          "          spark_python_task:",
          "            python_file: ./src/$${var.x}.py",
          "        - task_key: check_missing",
          "          spark_python_task:",
          "            python_file: ./src/missing_$${var.x}.py",
        ].join("\n"),
      );
      const config: ParsedBundleConfig = {
        bundle: { name: "escaped_dollar" },
        variables: { x: { default: "unused_default" } },
        targets: { dev: { variables: { x: "dev_val" } } },
        resources: {
          jobs: {
            j: {
              name: "j",
              tasks: [
                { task_key: "ok_task", spark_python_task: { python_file: "./src/$${var.x}.py" } },
                { task_key: "check_missing", spark_python_task: { python_file: "./src/missing_$${var.x}.py" } },
              ],
            },
          },
        },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
      const issues = buildInspectorIssues(graph, config, [], root);
      expect(issues.filter((issue) => issue.kind === "path_not_checked")).toEqual([]);
      expect(issues.filter((issue) => issue.kind === "unresolved_variable")).toEqual([]);
      expect(issues.filter((issue) => issue.kind === "missing_file").map((issue) => issue.detail)).toEqual([
        "./src/missing_$${var.x}.py",
      ]);
      const tasks = graph.nodes.filter((node) => node.nodeType === "task");
      expect(tasks.flatMap((task) => task.taskData?.variableReferences ?? [])).toEqual([]);
    } finally {
      if (previousEnv === undefined) delete process.env.BUNDLE_VAR_x;
      else process.env.BUNDLE_VAR_x = previousEnv;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
