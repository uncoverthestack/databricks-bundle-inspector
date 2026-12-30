import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { notebookViews } from "../../../bundle/code/notebookViews.js";
import { detectSqlParameterMarkersInFile, detectWidgetUsageInFile } from "../../../bundle/taskFileDetections.js";

/**
 * Code on the same line as `%sql` or `%python` runs (#1406): a job per form on serverless,
 * CLI v1.34.0, 2026-12-30, two runs each.
 */
let folder: string;
beforeAll(() => { folder = mkdtempSync(path.join(os.tmpdir(), "dbi-magic-line-")); });
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

const PY = "# Databricks notebook source\n";
const SQL = "-- Databricks notebook source\n";
const NEXT = "\n\n# COMMAND ----------\n\n";
const READ = 'print(dbutils.widgets.get("env"))\n';
const jupyter = (cells: string[]) => JSON.stringify({ cells: cells.map((source) => ({ cell_type: "code", source: source.split(/(?<=\n)/) })), metadata: { language_info: { name: "python" } } }, undefined, 1);
const views = (content: string, isJupyter = false) => notebookViews(content, { jupyter: isJupyter, fileLanguage: "python" });
const code = (view: string) => view.split("\n").map((line) => line.trim()).filter(Boolean);
const markersOf = (name: string, content: string) => {
  const file = path.join(folder, name);
  writeFileSync(file, content);
  return detectSqlParameterMarkersInFile(file);
};
const usageOf = async (name: string, content: string) => {
  const file = path.join(folder, name);
  writeFileSync(file, content);
  return detectWidgetUsageInFile(file);
};

describe("code on the same line as its magic", () => {
  test.each([
    ["sql.py", `${PY}# MAGIC %sql CREATE WIDGET TEXT env DEFAULT "dev"${NEXT}${READ}`],
    ["sql.ipynb", jupyter(['%sql CREATE WIDGET TEXT env DEFAULT "dev"', READ])],
    ["python.py", `${PY}# MAGIC %python dbutils.widgets.text("env", "dev")${NEXT}${READ}`],
    ["python.ipynb", jupyter(['%python dbutils.widgets.text("env", "dev")', READ])],
    ["python.sql", `${SQL}-- MAGIC %python dbutils.widgets.text("env", "dev")\n\n-- COMMAND ----------\n\n-- MAGIC %python\n-- MAGIC ${READ}`],
    ["windows.py", `${PY}# MAGIC %sql CREATE WIDGET TEXT env DEFAULT "dev"${NEXT}${READ}`.replaceAll("\n", "\r\n")],
  ])("%s: the widget it creates has its default", async (name, content) => {
    const usage = await usageOf(name, content);
    expect(usage.reads.map((read) => read.name)).toEqual(["env"]);
    expect([...usage.defaults]).toEqual(["env"]);
  });

  test.each([
    ["on the line", "%sql SELECT :env AS a", 2],
    ["on the line, with more below", "%sql SELECT :env AS a,\n2 AS b", 2],
    ["below it, in the statement it starts", "%sql SELECT 1 AS a,\n:env AS b", 3],
  ])("a SQL parameter %s is read, at its line", async (_where, cell, line) => {
    const source = PY + cell.split("\n").map((text) => `# MAGIC ${text}`).join("\n");
    const notebook = jupyter([cell]);
    expect(await markersOf("marker.py", source)).toEqual([{ name: "env", line }]);
    const inJson = notebook.split("\n").findIndex((text) => text.includes(":env")) + 1;
    expect(await markersOf("marker.ipynb", notebook)).toEqual([{ name: "env", line: inJson }]);
    // A place in a view is the same place in the notebook.
    for (const view of [views(source), views(notebook, true)]) expect(view.sql).toHaveLength(view.document.length);
  });

  test("Python below the line is read as before", async () => {
    const lines = ['%python name = "env"', "try:", "    x = dbutils.widgets.get(name)", '    y = dbutils.widgets.get("env")', "except Exception:", '    y = "dev"'];
    for (const [name, content] of [["below.py", PY + lines.map((line) => `# MAGIC ${line}`).join("\n")], ["below.ipynb", jupyter([lines.join("\n")])]] as const) {
      const usage = await usageOf(name, content);
      expect(usage.reads.map((read) => [read.name, read.guarded])).toEqual([["env", true]]);
    }
  });

  test("near miss (widget_not_set): a try on the line isn't read, so its except isn't missed", () => {
    const lines = ["%python try:", '    y = dbutils.widgets.get("env")', "except Exception:", '    y = "dev"'];
    expect(code(views(jupyter([lines.join("\n")]), true).python)).toEqual(lines.slice(1).map((line) => line.trim()));
  });

  test("near miss (sql_parameter_not_set): a comment, other magics and a missing space are not code", async () => {
    expect(await markersOf("comment.py", `${PY}# MAGIC %sql -- reads :env later\n# MAGIC SELECT 1\n`)).toEqual([]);
    for (const cell of ["%md SELECT :env", "%sh echo :env", "%sql(SELECT :env)", "%sql", "%sql  "]) {
      for (const view of [views(`${PY}# MAGIC ${cell}\n`), views(jupyter([cell]), true)]) {
        expect([code(view.sql), code(view.python)]).toEqual([[], []]);
      }
    }
  });

  test("a SQL warehouse still refuses the cell for its Python", () => {
    expect(views(`${PY}# MAGIC %python x = 1\n`).nonSqlCell).toEqual({ what: "Python", line: 2 });
    expect(views(`${PY}# MAGIC %sql SELECT 1\n`).nonSqlCell).toBeUndefined();
  });
});
