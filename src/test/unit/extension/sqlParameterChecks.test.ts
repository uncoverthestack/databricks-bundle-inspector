import { afterEach, describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sqlParameterIssues } from "../../../bundle/sqlParameterChecks.js";
import { buildTaskNodeData } from "../../../bundle/resources/task.js";
import { detectSqlTextParametersInFile } from "../../../bundle/taskFileDetections.js";
import { placeholdersIn, previewText } from "../../../bundle/sqlPreview.js";
import { effectiveParameters } from "../../../bundle/parameterValues.js";

let root: string;
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); });

async function check(sql: string, passed: Record<string, string> = {}, job: Array<{ name: string; default?: string }> = []) {
  root = mkdtempSync(path.join(tmpdir(), "dbi-sql-rule-"));
  const file = path.join(root, "q.sql");
  writeFileSync(file, sql);
  const data = buildTaskNodeData({ sql_task: { file: { path: "q.sql" }, parameters: passed } }, { parameters: job }, "j", "sql", root);
  const uses = await detectSqlTextParametersInFile(file);
  return {
    uses,
    issues: sqlParameterIssues({
      taskId: "task", taskName: "sql", parameters: effectiveParameters(data),
      files: data.fileReferences.map(reference => ({ reference, markers: [], textParameters: uses })),
    }),
  };
}

describe("SQL parameter rule boundary", () => {
  // Confirmed variants, controls and fixes are recorded in stress-sql-parameters.cases.json.
  test.each([
    ["FROM {{ cat }}.information_schema.catalogs", { cat: "system" }],
    ["FROM system . {{schema}} . catalogs", { schema: "information_schema" }],
  ] as const)("reports the recorded identifier miss: %s", async (sql, passed) => {
    const { uses, issues } = await check(`SELECT count(*) ${sql}`, passed);
    expect(issues.map(issue => issue.kind)).toEqual(["sql_parameter_as_name"]);
    const use = uses[0]!;
    expect(`SELECT count(*) ${sql}`.slice(use.column - 1, use.endColumn - 1)).toMatch(/^\{\{.*\}\}$/);
  });

  test("reports the recorded LIKE string miss with an appropriate fix and highlight", async () => {
    const sql = "SELECT 1 WHERE catalog_name LIKE '%{{cat}}%'";
    const { issues } = await check(sql, { cat: "system" });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "sql_parameter_quoted", fixHint: "Join it to the text with ||, such as 'text ' || {{cat}}." });
    expect(sql.slice(issues[0]!.column! - 1, issues[0]!.endColumn! - 1)).toBe("{{cat}}");
  });

  test.each(["v", "my-cat", "a.b"])("preview and diagnostics agree on the spelling of %s", async (name) => {
    const sql = `SELECT {{ ${name} }} AS n`;
    const { uses, issues } = await check(sql, { [name]: "x" });
    expect(uses.map(use => use.name)).toEqual(placeholdersIn(sql).map(use => use.name));
    expect(previewText(sql, new Map([[name, { value: "x", source: "task parameter" }]]))).toBe("SELECT 'x' AS n");
    expect(issues).toEqual([]);
  });

  test("job parameters, including an empty default, supply a value through the shared model", async () => {
    expect((await check("SELECT {{ v }}", {}, [{ name: "v", default: "" }])).issues).toEqual([]);
  });

  test.each([
    ["the whole string", "SELECT '{{day}}'", "SELECT {{day}}"],
    ["part of a string", "SELECT 'day {{day}}'", "SELECT 'day ' || {{day}}"],
  ])("the fix for an unpassed parameter in quotes is complete: %s", async (_, before, after) => {
    const [issue, ...others] = (await check(before)).issues;
    expect(others).toEqual([]);
    expect(issue).toMatchObject({ kind: "sql_parameter_not_set", fixHint: expect.stringContaining("outside the quotes") });
    // Only the first half of it leaves the next mistake, and all of it leaves none.
    expect((await check(before, { day: "2026-01-01" })).issues).toMatchObject([{ kind: "sql_parameter_quoted" }]);
    expect((await check(after, { day: "2026-01-01" })).issues).toEqual([]);
  });

  test("unpassed references retain main's explanation, and same-named parameters are checked", async () => {
    expect((await check("SELECT '{{job.id}}'")).issues).toMatchObject([{ kind: "sql_parameter_not_set", fixHint: "Add a task parameter whose value is {{job.id}}, and write that parameter's name in the file, outside the quotes: Databricks adds its own." }]);
    expect((await check("SELECT '{{job.id}}'", { "job.id": "123" })).issues.map(issue => issue.kind)).toEqual(["sql_parameter_quoted"]);
    // Deprecated dot-less references like {{job_id}} get the same unfilled-reference explanation, not IDENTIFIER().
    expect((await check("SELECT * FROM {{job_id}}")).issues).toMatchObject([{
      kind: "sql_parameter_not_set",
      fixHint: "Add a task parameter whose value is {{job_id}}, and write that parameter's name in the file.",
    }]);
  });

  test.each([
    ["SELECT concat('%', {{cat}}, '%')", { cat: "system" }],
    ["SELECT 1 -- {{ cat }}", {}],
    ["SELECT 1 /* '{{cat}}' */", {}],
    ["SELECT '%{{cat}}%'", { cat: "" }],
    ["SELECT $$%{{cat}}%$$", { cat: "system" }],
    ["SELECT {{\tcat\t}}", { cat: "system" }],
  ] as const)("near miss (sql_parameter_quoted): do not extend a warning to %s", async (sql, passed) => {
    expect((await check(sql, passed)).issues).toEqual([]);
  });
});
