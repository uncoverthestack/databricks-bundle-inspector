import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { notebookViews } from "../../../bundle/code/notebookViews.js";
import { detectSecretInNotebook, detectWidgetUsageInFile } from "../../../bundle/taskFileDetections.js";

/**
 * Python below `%pip` in the same cell runs (#1381): a job per form on serverless, CLI v1.34.0,
 * 2026-12-30, two runs each. The widget it creates had its default in the next cell each time.
 */
let folder: string;
beforeAll(() => { folder = mkdtempSync(path.join(os.tmpdir(), "dbi-pip-")); });
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

const HEADER = "# Databricks notebook source\n";
const jupyter = (cells: string[], language = "python") => JSON.stringify({ cells: cells.map((source) => ({ cell_type: "code", source: source.split(/(?<=\n)/) })), metadata: { language_info: { name: language } } }, undefined, 1);
const python = (content: string, isJupyter = false) => notebookViews(content, { jupyter: isJupyter, fileLanguage: "python" }).python.split("\n").map((line) => line.trim()).filter(Boolean);

describe("Python below %pip in the same cell", () => {
  test.each([
    ["main.py", `${HEADER}# MAGIC %pip install requests\ndbutils.widgets.text("env", "dev")\n\n# COMMAND ----------\n\nprint(dbutils.widgets.get("env"))\n`],
    ["magic.py", `${HEADER}# MAGIC %pip install requests\n# MAGIC dbutils.widgets.text("env", "dev")\n\n# COMMAND ----------\n\nprint(dbutils.widgets.get("env"))\n`],
    ["main.ipynb", jupyter(['%pip install requests\ndbutils.widgets.text("env", "dev")\n', 'print(dbutils.widgets.get("env"))\n'])],
  ])("%s: the widget it creates has its default", async (name, content) => {
    const file = path.join(folder, name);
    writeFileSync(file, content);
    const usage = await detectWidgetUsageInFile(file);
    expect(usage.reads.map((read) => read.name)).toEqual(["env"]);
    expect([...usage.defaults]).toEqual(["env"]);
  });

  test("a secret read there is found, on its line", async () => {
    const file = path.join(folder, "secret.py");
    writeFileSync(file, `${HEADER}# MAGIC %pip install requests\n# MAGIC token = dbutils.secrets.get("prod", "api")\n`);
    expect((await detectSecretInNotebook(file)).map(({ scope, key, line }) => [scope, key, line])).toEqual([["prod", "api", 3]]);
  });

  test("only the command is skipped: with the lines it goes on to, and other % and ! lines", () => {
    const cell = ["%pip install \\\\", "  requests \\\\", "  pandas", "a = 1", "%pip install more", "!ls", "b = 2"].map((line) => line.replace("\\\\", "\\"));
    expect(python(HEADER + cell.map((line) => `# MAGIC ${line}`).join("\n"))).toEqual(["a = 1", "b = 2"]);
    expect(python(jupyter([cell.join("\n")]), true)).toEqual(["a = 1", "b = 2"]);
    expect(python(`${HEADER}# MAGIC %pip install a\r\nx = 1\r\n`)).toEqual(["x = 1"]);
  });

  test("near miss (widget_not_set): other cells are read as before", () => {
    // `%sh` and `%md` cells, and `%pip` in a notebook that isn't Python, weren't tested with code below.
    expect(python(`${HEADER}# MAGIC %sh\n# MAGIC x = 1\n\n# COMMAND ----------\n\n# MAGIC %pip install a\n\n# COMMAND ----------\n\ny = 2`)).toEqual(["y = 2"]);
    expect(python("-- Databricks notebook source\n-- MAGIC %pip install a\n-- MAGIC x = 1\n")).toEqual([]);
    expect(notebookViews("// Databricks notebook source\n// MAGIC %pip install a\n// MAGIC x = 1\n", { jupyter: false, fileLanguage: "python", scala: true }).python.trim()).toBe("");
    expect(python(jupyter(["%pip install a\nx = 1"], "sql"), true)).toEqual([]);
  });

  test("a SQL warehouse still refuses the cell for its %pip", () => {
    expect(notebookViews(`${HEADER}# MAGIC %pip install a\nx = 1\n`, { jupyter: false, fileLanguage: "python" }).nonSqlCell).toEqual({ what: "%pip", line: 2 });
    expect(notebookViews(jupyter(["%pip install a\nx = 1"]), { jupyter: true, fileLanguage: "python" }).nonSqlCell).toEqual({ what: "%pip", line: 1 });
  });
});
