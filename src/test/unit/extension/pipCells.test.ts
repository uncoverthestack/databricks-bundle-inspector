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

  test("only %pip lines are skipped, with the lines they go on to", () => {
    const cell = ["%pip install \\", "  requests \\", "  pandas", "a = 1", "%pip install more", "b = 2"];
    expect(python(HEADER + cell.map((line) => `# MAGIC ${line}`).join("\n"))).toEqual(["a = 1", "b = 2"]);
    expect(python(jupyter([cell.join("\n")]), true)).toEqual(["a = 1", "b = 2"]);
    expect(python(`${HEADER}# MAGIC %pip install a\r\nx = 1\r\n`)).toEqual(["x = 1"]);
  });

  // IPython 8.21 reads each of these as Python. Leaving such a line out kept a bracket open, which hid the next cells.
  test.each([
    ["a % in brackets", 'query = ("select * from %s"\n         % name)'],
    ["a % after a line that goes on", 'query = "select * from %s" \\\n    % name'],
    ["a !=", "same = (1\n        != 2)"],
    ["text", 'query = """\n%s\n! note\n"""'],
  ])("near miss (widget_not_set): %s at the start of a line is Python", async (_what, code) => {
    const next = 'dbutils.widgets.text("env", "dev")';
    const read = 'print(dbutils.widgets.get("env"))';
    const source = `${HEADER}# MAGIC %pip install requests\n${code}\n\n# COMMAND ----------\n\n${next}\n\n# COMMAND ----------\n\n${read}\n`;
    expect(python(source)).toEqual([...code.split("\n").map((line) => line.trim()), next, read]);
    for (const [name, content] of [["lines.py", source], ["lines.ipynb", jupyter([`%pip install requests\n${code}\n`, next, read])]] as const) {
      const file = path.join(folder, name);
      writeFileSync(file, content);
      expect([...(await detectWidgetUsageInFile(file)).defaults]).toEqual(["env"]);
    }
  });

  test("other commands between them don't hide the Python, and a %run there stays unread", async () => {
    const cell = ["%pip install requests", "!ls -la \"it's", "%load_ext autoreload", "%autoreload 2", "%run ./setup", 'dbutils.widgets.text("env", "dev")'];
    for (const [name, content] of [["commands.py", HEADER + cell.map((line) => `# MAGIC ${line}`).join("\n")], ["commands.ipynb", jupyter([cell.join("\n")])]] as const) {
      const file = path.join(folder, name);
      writeFileSync(file, content);
      expect([...(await detectWidgetUsageInFile(file)).defaults]).toEqual(["env"]);
      expect(notebookViews(content, { jupyter: name.endsWith(".ipynb"), fileLanguage: "python" }).runs).toEqual([]);
    }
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
