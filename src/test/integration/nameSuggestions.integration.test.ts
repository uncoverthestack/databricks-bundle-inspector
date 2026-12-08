import { describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { extractBundleGraph } from "../../bundle/graph/bundleGraph.js";
import { validateBundle } from "../../bundle/validateBundle.js";
import { enrichGraphWithFileContent } from "../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../bundle/issues.js";

async function inspect(job: Record<string, unknown>, files: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "dbi-name-suggestions-"));
  try {
    const config = { bundle: { name: "suggestions" }, resources: { jobs: { j: { name: "j", ...job } } } };
    writeFileSync(path.join(root, "databricks.yml"), stringify(config));
    for (const [name, code] of Object.entries({ "nb.py": "# Databricks notebook source\n", ...files })) {
      writeFileSync(path.join(root, name), code);
    }
    // Use the real structural preview: bundle shapes must come from the CLI (#408, #674).
    const validated = await validateBundle(root, undefined, process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks");
    if (!validated.data) throw new Error(`CLI returned no bundle: ${JSON.stringify(validated)}`);
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(validated.data, root));
    return buildInspectorIssues(graph, validated.data, [], root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const notebook = (taskKey: string) => ({ task_key: taskKey, notebook_task: { notebook_path: "./nb.py" } });
const parameterValues = (names: readonly string[]) => Object.fromEntries(names.map(name => [name, "x"]));
const setters = (names: readonly string[]) => names.map(name => `dbutils.jobs.taskValues.set(key=${JSON.stringify(name)}, value=1)`).join("\n");
const getValue = (taskKey: string, key: string) => `dbutils.jobs.taskValues.get(taskKey=${JSON.stringify(taskKey)}, key=${JSON.stringify(key)})`;
const widgetKinds = new Set(["widget_not_set", "unused_parameter", "parameter_name_case", "parameters_not_checked"]);

async function widgets(name: string, candidates: readonly string[], code?: string) {
  return (await inspect({ tasks: [{
    task_key: "reader",
    notebook_task: { notebook_path: "./nb.py", base_parameters: parameterValues(candidates) },
  }] }, { "nb.py": `# Databricks notebook source\n${code ?? `dbutils.widgets.get(${JSON.stringify(name)})`}\n` }))
    .filter(issue => widgetKinds.has(issue.kind));
}

interface Site {
  label: string;
  kind: InspectorIssue["kind"];
  severity?: InspectorIssue["severity"];
  check: (name: string, candidates: readonly string[]) => Promise<InspectorIssue[]>;
}

const sites: Site[] = [
  {
    label: "a task reading its own task-value key", kind: "task_value_key_not_set",
    check: (name, candidates) => inspect({ tasks: [notebook("reader")] }, {
      "nb.py": `# Databricks notebook source\n${setters(candidates)}\n${getValue("reader", name)}\n`,
    }),
  },
  {
    label: "an upstream task-value key", kind: "task_value_key_not_set",
    check: (name, candidates) => inspect({ tasks: [
      { task_key: "producer", notebook_task: { notebook_path: "./producer.py" } },
      { ...notebook("reader"), depends_on: [{ task_key: "producer" }] },
    ] }, {
      "producer.py": `# Databricks notebook source\n${setters(candidates)}\n`,
      "nb.py": `# Databricks notebook source\n${getValue("producer", name)}\n`,
    }),
  },
  {
    label: "a loop's inner task-value key", kind: "task_value_key_not_set",
    check: (name, candidates) => inspect({ tasks: [
      { task_key: "loop", for_each_task: { inputs: "[1]", task: {
        task_key: "inner", notebook_task: { notebook_path: "./producer.py" },
      } } },
      { ...notebook("reader"), depends_on: [{ task_key: "loop" }] },
    ] }, {
      "producer.py": `# Databricks notebook source\n${setters(candidates)}\n`,
      "nb.py": `# Databricks notebook source\n${getValue("inner", name)}\n`,
    }),
  },
  {
    label: "a task-value task key", kind: "task_value_unknown_task",
    check: (name, candidates) => inspect({ tasks: [
      ...candidates.map(task_key => ({ task_key, notebook_task: { notebook_path: "./producer.py" } })), notebook("reader"),
    ] }, {
      "producer.py": "# Databricks notebook source\n",
      "nb.py": `# Databricks notebook source\n${getValue(name, "ready")}\n`,
    }),
  },
  {
    label: "a job parameter reference", kind: "unknown_job_parameter", severity: "error",
    check: (name, candidates) => inspect({
      parameters: candidates.map(name => ({ name, default: "x" })),
      tasks: [{ task_key: "reader", notebook_task: {
        notebook_path: "./nb.py", base_parameters: { value: `{{job.parameters.${name}}}` },
      } }],
    }),
  },
  {
    label: "a run-job parameter reference", kind: "run_job_parameter_not_declared", severity: "info",
    check: (name, candidates) => inspect({
      parameters: candidates.map(name => ({ name, default: "x" })),
      tasks: [{ task_key: "reader", run_job_task: { job_id: 123, job_parameters: { value: `{{job.parameters.${name}}}` } } }],
    }),
  },
  {
    label: "depends_on", kind: "unknown_task_dependency", severity: "error",
    check: (name, candidates) => inspect({ tasks: [
      ...candidates.map(notebook), { ...notebook("reader"), depends_on: [{ task_key: name }] },
    ] }),
  },
  {
    label: "environment_key", kind: "unknown_environment_key", severity: "error",
    check: (name, candidates) => inspect({
      environments: candidates.map(environment_key => ({ environment_key, spec: { environment_version: "2" } })),
      tasks: [{ task_key: "reader", environment_key: name, spark_python_task: { python_file: "./nb.py" } }],
    }),
  },
  { label: "a widget read", kind: "widget_not_set", check: widgets },
  ...(["marker", "text"] as const).map(form => ({
    label: `a SQL ${form} parameter`, kind: "sql_parameter_not_set" as const,
    check: (name: string, candidates: readonly string[]) => inspect({ tasks: [{
      task_key: "reader", sql_task: { warehouse_id: "warehouse", file: { path: "./query.sql" }, parameters: parameterValues(candidates) },
    }] }, { "query.sql": `SELECT ${form === "marker" ? `:${name}` : `{{${name}}}`}\n` }),
  })),
];

describe.each(sites)("stricter suggestions for $label (#948)", ({ kind, severity = "warning", check }) => {
  test.each([
    { name: "laod", candidates: ["load"], suggestion: "load" },
    { name: "loaf", candidates: ["load"], suggestion: "load" },
    { name: "lod", candidates: ["load"], suggestion: "load" },
    { name: "loadd", candidates: ["load"], suggestion: "load" },
    { name: "from_date", candidates: ["to_date"], suggestion: undefined },
    { name: "catalog", candidates: ["target_catalog"], suggestion: undefined },
    { name: "step_1", candidates: ["step_2"], suggestion: undefined },
    { name: "leading_zero", candidates: ["q_leading_zero"], suggestion: undefined },
    { name: "laod", candidates: ["load", "laid"], suggestion: undefined },
  ])("$name with $candidates", async ({ name, candidates, suggestion }) => {
    const findings = (await check(name, candidates)).filter(issue => issue.kind === kind);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind, severity });
    const text = `${findings[0]!.title} ${findings[0]!.fixHint}`;
    if (suggestion) expect(text).toMatch(new RegExp(`(?:Did you mean|Check whether you meant) "${suggestion}"`));
    else expect(text).not.toMatch(/Did you mean|Check whether you meant/);
  });
});

describe("widget suggestions and subsequent parameter findings (#948)", () => {
  test("an accepted suggestion suppresses the duplicate unused-parameter finding", async () => {
    const findings = await widgets("laod", ["load"]);
    expect(findings.map(issue => issue.kind)).toEqual(["widget_not_set"]);
    expect(findings[0]!.title).toContain('Did you mean "load"?');
  });

  test("a rejected suggestion leaves the unused parameter visible", async () => {
    const findings = await widgets("catalog", ["target_catalog"]);
    expect(findings.map(issue => issue.kind)).toEqual(["widget_not_set", "unused_parameter"]);
    expect(findings[0]!.title).not.toContain("Did you mean");
    expect(findings[1]).toMatchObject({ severity: "info", title: expect.stringContaining('"target_catalog"') });
  });

  test("an ambiguous suggestion leaves both unused parameters visible", async () => {
    const findings = await widgets("laod", ["load", "laid"]);
    expect(findings.map(issue => issue.kind)).toEqual(["widget_not_set", "unused_parameter", "unused_parameter"]);
    expect(findings[0]!.title).not.toContain("Did you mean");
    expect(findings.slice(1).map(issue => issue.title)).toEqual(expect.arrayContaining([
      expect.stringContaining('"load"'), expect.stringContaining('"laid"'),
    ]));
  });

  test("a unique case suggestion covers the case mismatch", async () => {
    const findings = await widgets("Load", ["load"]);
    expect(findings.map(issue => issue.kind)).toEqual(["widget_not_set"]);
    expect(findings[0]!.title).toContain('Did you mean "load"?');
  });

  test("an ambiguous case suggestion leaves the case warning and other unused name visible", async () => {
    const findings = await widgets("Load", ["load", "loaf"]);
    expect(findings.map(issue => issue.kind)).toEqual(["widget_not_set", "parameter_name_case", "unused_parameter"]);
    expect(findings[0]!.title).not.toContain("Did you mean");
    expect(findings[1]!.title).toContain('"load" may not set widget "Load"');
    expect(findings[2]!.title).toContain('"loaf"');
  });

  test("a too-short name leaves its case warning visible", async () => {
    const findings = await widgets("ID", ["id"]);
    expect(findings.map(issue => issue.kind)).toEqual(["widget_not_set", "parameter_name_case"]);
    expect(findings[0]!.title).not.toContain("Did you mean");
  });

  test("a widget default still gets a case warning without a missing-widget warning", async () => {
    const findings = await widgets("Load", ["load"], 'dbutils.widgets.text("Load", "default")\ndbutils.widgets.get("Load")');
    expect(findings.map(issue => issue.kind)).toEqual(["parameter_name_case"]);
  });
});
