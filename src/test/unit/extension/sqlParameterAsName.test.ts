import { beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type JobTask, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { detectSqlTextParametersInFile } from "../../../bundle/taskFileDetections.js";

/**
 * `{{name}}` used where SQL needs a name (#707), from the sql-parameter-names fixture's
 * recorded `bundle validate` output: one job per case. Databricks fills `{{name}}` in with the
 * value in quotes (`'system'`), so in a name position the run fails, and `USE CATALOG` and
 * `IDENTIFIER(...)`, which take a quoted name, run. Checked with job runs on a serverless SQL
 * warehouse, Databricks CLI v1.28.0; probes in src/test/liveRules/probes.
 */
const ROOT = path.resolve("src/test/fixtures/sql-parameter-names");
let byJob: Map<string, string[]>;

beforeAll(async () => {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  const jobOf = new Map(graph.nodes.map((node) => [node.id, node.parentId]));
  byJob = new Map();
  for (const issue of buildInspectorIssues(graph, bundle, [], ROOT)) {
    if (!issue.kind.startsWith("sql_")) continue;
    const job = String(jobOf.get(issue.taskId ?? "") ?? "").replace(/^resources\.jobs\./, "");
    byJob.set(job, [...(byJob.get(job) ?? []), `${issue.kind} ${issue.line}:${issue.column}`]);
  }
});

const findings = (job: string) => byJob.get(job) ?? [];

describe("{{name}} used as a name (#707)", () => {
  test.each([
    ["from_dotted", ["sql_parameter_as_name 1:15"]],
    ["from_two_parts", ["sql_parameter_as_name 1:15", "sql_parameter_as_name 1:23"]],
    ["backticks", ["sql_parameter_as_name 1:16"]],
    ["use_bare", ["sql_parameter_as_name 2:5"]],
    ["use_schema", ["sql_parameter_as_name 2:12"]],
    ["use_database", ["sql_parameter_as_name 2:14"]],
    ["from_single", ["sql_parameter_as_name 1:15"]],
    ["join_single", ["sql_parameter_as_name 1:57"]],
    ["dot_before", ["sql_parameter_as_name 1:22"]],
    ["from_in_subquery", ["sql_parameter_as_name 1:98"]],
    // As `databricks bundle init default-sql` writes it since CLI v1.13.0: the job deploys and
    // fails with "Catalog ''workspace'' was not found" (2 runs, control without backticks ran).
    ["use_catalog_backticks", ["sql_parameter_as_name 1:14"]],
  ])("%s warns at the parameter", (job, expected) => {
    expect(findings(job)).toEqual(expected);
  });

  test("in backticks and not passed: both fixes are needed", () => {
    expect(findings("backticks_not_passed")).toEqual(["sql_parameter_as_name 1:16", "sql_parameter_not_set 1:16"]);
  });

  test("the title names IDENTIFIER()", async () => {
    const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
    const titles = new Set(buildInspectorIssues(graph, bundle, [], ROOT).filter((issue) => issue.kind === "sql_parameter_as_name").map((issue) => issue.title));
    expect(titles).toContain('Wrap "{{cat}}" in IDENTIFIER(): it is used as a name, and Databricks puts the value in quotes, so the run may fail.');
  });

  test.each([
    ["use_catalog", "USE CATALOG {{cat}}, which takes a quoted name"],
    ["identifier", "USE IDENTIFIER({{schema}}) and FROM IDENTIFIER({{cat}} || ...)"],
    ["value_position", "a value: WHERE schema_name = {{schema}}"],
    ["extract_from", "FROM inside a function call: EXTRACT(YEAR FROM {{day}})"],
    ["distinct_from", "IS DISTINCT FROM {{schema}}, a comparison"],
  ])("near miss (sql_parameter_as_name): %s, %s", (job) => {
    expect(findings(job)).toEqual([]);
  });
});

// The first query is the `from_in_scalar_subquery_argument` case run live (CLI v1.30.0,
// 2026-12-05, 2 runs): it fails, and its literal control and IDENTIFIER() fix run.
describe("FROM {{name}} and the closest bracket (#825)", () => {
  async function asName(sql: string): Promise<boolean[]> {
    const dir = mkdtempSync(path.join(tmpdir(), "dbi-from-"));
    try {
      writeFileSync(path.join(dir, "q.sql"), sql);
      return (await detectSqlTextParametersInFile(path.join(dir, "q.sql"))).map((use) => use.asName === true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test.each([
    "SELECT coalesce((SELECT count(*) FROM {{t}}), 0) AS n;",
    "SELECT coalesce(abs((SELECT count(*) FROM {{t}})), 0) AS n;",
    // Live too (subquery_* cases in the SQL sweep).
    "SELECT CASE WHEN (SELECT count(*) FROM {{t}}) > 0 THEN 1 END AS n;",
    "SELECT CASE WHEN 1 = 1 THEN (SELECT count(*) FROM {{t}}) END AS n;",
    "SELECT CASE WHEN 1 = 0 THEN 0 ELSE (SELECT count(*) FROM {{t}}) END AS n;",
    "SELECT 'a' AS c INTERSECT (select catalog_name FROM {{t}});",
    "SELECT 5 BETWEEN (\n  SELECT count(*) FROM {{t}}) AND 9 AS n;",
    "SELECT 5 BETWEEN (WITH x AS (SELECT 1) SELECT count(*) FROM {{t}}) AND 9 AS n;",
  ])("FROM in a subquery warns: %s", async (sql) => {
    expect(await asName(sql)).toEqual([true]);
  });

  test.each([
    "SELECT EXTRACT(YEAR FROM {{day}});",
    "SELECT coalesce((SELECT EXTRACT(YEAR FROM {{day}})), 0);",
    "SELECT coalesce(trim(BOTH ' ' FROM {{value}}), '');",
    "SELECT EXTRACT(YEAR FROM ({{day}}));",
    "SELECT if(true, EXTRACT(YEAR FROM {{day}}), 0);",
  ])("near miss (sql_parameter_as_name): FROM that belongs to a function stays quiet: %s", async (sql) => {
    expect(await asName(sql)).toEqual([false]);
  });
});

describe("INSERT INTO and MERGE INTO {{tbl}}", () => {
  async function inspectSql(sql: string, parameterName: string): Promise<{ asNames: boolean[]; issues: string[] }> {
    const dir = mkdtempSync(path.join(tmpdir(), "dbi-into-"));
    try {
      const sqlFile = path.join(dir, "query.sql");
      writeFileSync(sqlFile, sql);
      const asNames = (await detectSqlTextParametersInFile(sqlFile)).map((use) => use.asName === true);
      const sqlTask: JobTask["sql_task"] & { parameters: Record<string, string> } = {
        file: { path: "./query.sql" },
        warehouse_id: "wh",
        parameters: { [parameterName]: "workspace.default.tbl" },
      };
      const bundle: ParsedBundleConfig = {
        bundle: { name: "into_check" },
        resources: {
          jobs: {
            j: {
              name: "j",
              tasks: [
                {
                  task_key: "run_sql",
                  sql_task: sqlTask,
                },
              ],
            },
          },
        },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, dir));
      const issues = buildInspectorIssues(graph, bundle, [], dir)
        .filter((issue) => issue.kind === "sql_parameter_as_name")
        .map((issue) => `${issue.kind} ${issue.line}:${issue.column}`);
      return { asNames, issues };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test.each([
    ["INSERT INTO {{tbl}} VALUES (1);", "tbl", "sql_parameter_as_name 1:13"],
    ["INSERT INTO TABLE {{tbl}} VALUES (1);", "tbl", "sql_parameter_as_name 1:19"],
    [
      "MERGE INTO {{tbl}} AS t USING (SELECT 1 AS id) AS s ON t.id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id);",
      "tbl",
      "sql_parameter_as_name 1:12",
    ],
  ])("flags %s", async (sql, parameterName, expectedIssue) => {
    const result = await inspectSql(sql, parameterName);
    expect(result.asNames).toEqual([true]);
    expect(result.issues).toEqual([expectedIssue]);
  });

  test.each([
    ["INSERT INTO workspace.s.t VALUES ({{val}});", "val"],
    ["SELECT * FROM workspace.s.t WHERE x = {{val}};", "val"],
    ["INSERT INTO IDENTIFIER({{tbl}}) VALUES (1);", "tbl"],
    ["INSERT INTO TABLE IDENTIFIER({{tbl}}) VALUES (1);", "tbl"],
    [
      "MERGE INTO IDENTIFIER({{tbl}}) AS t USING (SELECT 1 AS id) AS s ON t.id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id);",
      "tbl",
    ],
  ])("near miss (sql_parameter_as_name): stays quiet for %s", async (sql, parameterName) => {
    const result = await inspectSql(sql, parameterName);
    expect(result.asNames).toEqual([false]);
    expect(result.issues).toEqual([]);
  });
});
