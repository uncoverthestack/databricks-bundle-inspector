import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

/**
 * A parameter named like a widget apart from letter case (#769). Live probes
 * parameter_name_case and parameter_name_case_job (CLI v1.30.0): `catalog` doesn't set
 * widget `CATALOG`, for base_parameters and job parameters, and the run keeps the default.
 * From the parameter-name-case fixture's recorded `bundle validate` output, one job per case.
 */
const ROOT = path.resolve("src/test/fixtures/parameter-name-case");
const found = new Map<string, string[]>();
const KINDS = new Set(["parameter_name_case", "unused_parameter", "widget_not_set"]);

beforeAll(async () => {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  const jobOf = new Map(graph.nodes.map((node) => [node.id, String(node.parentId ?? "").replace(/^resources\.jobs\./, "")]));
  for (const issue of buildInspectorIssues(graph, bundle, [], ROOT)) {
    if (!KINDS.has(issue.kind)) continue;
    const job = jobOf.get(issue.taskId ?? "") ?? "";
    found.set(job, [...(found.get(job) ?? []), `${issue.severity} ${issue.kind}: ${issue.title}${issue.line ? ` @${path.basename(issue.file ?? "")}:${issue.line}` : ""}`]);
  }
});

const findings = (job: string) => found.get(job) ?? [];

describe("parameter_name_case (#769)", () => {
  test("a task parameter differing from the widget only in case, at the parameter", () => {
    expect(findings("task_parameter")).toEqual([
      'warning parameter_name_case: Parameter "catalog" may not set widget "CATALOG": widget names are case sensitive. @jobs.yml:10',
    ]);
  });

  test("a job parameter, at the widget read", () => {
    expect(findings("job_parameter")).toEqual([
      'warning parameter_name_case: Job parameter "catalog" may not set widget "CATALOG": widget names are case sensitive. @reads_catalog.py:3',
    ]);
  });

  test("a widget the notebook creates but doesn't read", () => {
    expect(findings("created_not_read")).toEqual([
      'warning parameter_name_case: Parameter "catalog" may not set widget "CATALOG": widget names are case sensitive. @jobs.yml:27',
    ]);
  });

  test("near miss (parameter_name_case): the same case, for the task and the job", () => {
    expect(findings("same_case")).toEqual([]);
  });

  test("near miss (parameter_name_case): both spellings passed, so the widget is set", () => {
    expect(findings("both_spellings")).toEqual([
      'info unused_parameter: Parameter "catalog" may not be used: the notebook doesn\'t read a widget with that name. @jobs.yml:47',
    ]);
  });

  test("a widget with no default: widget_not_set names the parameter already, once", () => {
    expect(findings("no_default")).toEqual([
      'warning widget_not_set: Notebook reads widget "CATALOG", which this task may not pass. Did you mean "catalog"? @no_default.py:2',
    ]);
  });

  test("widgets read by names only known at run time: not reported", () => {
    expect(findings("dynamic_reads").filter((line) => line.includes("parameter_name_case"))).toEqual([]);
  });

  test("a SQL widget isn't compared: only Python widgets were checked live", () => {
    expect(findings("sql_widget").filter((line) => line.includes("parameter_name_case"))).toEqual([]);
  });

  test("points to the target override file when a target sets the mis-cased task parameter", async () => {
    const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
    const targetFile = path.join(ROOT, "databricks.yml");
    for (const node of graph.nodes) {
      for (const param of node.taskData?.taskParameterReferences ?? []) {
        if (param.name === "catalog") {
          param.sourceFile = targetFile;
          param.sourceLine = 99;
        }
      }
    }
    const issue = buildInspectorIssues(graph, bundle, [], ROOT).find((i) => i.kind === "parameter_name_case" && i.title.startsWith("Parameter "));
    expect(issue).toMatchObject({ file: targetFile, line: 99 });
  });
});
