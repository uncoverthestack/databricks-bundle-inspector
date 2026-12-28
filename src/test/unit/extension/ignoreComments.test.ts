import { describe, expect, test } from "@jest/globals";
import { ignoreCommentAbove, ignoreCommentsIn } from "../../../bundle/ignoreComments.js";

/** Each comment as `line>covered line`, or `line>nothing`. */
const covers = (file: string, text: string): string[] =>
  ignoreCommentsIn(file, text).map((comment) => `${comment.line}>${comment.covers ?? "nothing"}`);

const jupyter = (...cells: Array<string | string[]>): string =>
  JSON.stringify({ cells: cells.map((source) => ({ cell_type: "code", source })), metadata: {}, nbformat: 4 }, null, 1);
const lineOf = (text: string, part: string): number => text.split("\n").findIndex((line) => line.includes(part)) + 1;

describe("which line an ignore comment covers (#760)", () => {
  test.each([
    ["its own line", "a: x  # dabi-ignore\n", ["1>1"]],
    ["the next line, when it stands alone", "tasks:\n  # dabi-ignore  made at run time\n  path: x\n", ["2>3"]],
    ["the long spelling", "a: x  # bundle-inspector-ignore\n", ["1>1"]],
    ["any letter case, with no space", "#DABI-Ignore\na: x\n", ["1>2"]],
    ["past the rest of its explanation", "# dabi-ignore\n# because of this\na: x\n", ["1>3"]],
    ["after another tool's comment", "a: x  # yamllint disable-line  # dabi-ignore\n", ["1>1"]],
    ["Windows line endings", "a: 1\r\n# dabi-ignore\r\nb: 2 # dabi-ignore\r\n", ["2>3", "3>3"]],
    ["nothing across a blank line", "# dabi-ignore\n\na: x\n", ["1>nothing"]],
    ["nothing at the end of the file", "a: x\n# dabi-ignore", ["2>nothing"]],
    ["beside a text block's first line", "a: >- # dabi-ignore\n  x\n", ["1>1"]],
  ])("YAML: %s", (_name, text, expected) => {
    expect(covers("a.yml", text)).toEqual(expected);
  });

  test.each([
    ["a quoted value", 'a: "x # dabi-ignore"\n'],
    ["a # inside a plain value", "a: x#dabi-ignore\n"],
    ["a text block", "a: |\n  # dabi-ignore\n  x\n"],
    ["a longer word", "# dabi-ignored\n# dabi-ignore-next-line\na: x\n"],
    ["a sentence that names it", "a: x  # see dabi-ignore\n"],
  ])("YAML: %s is not one", (_name, text) => {
    expect(covers("a.yml", text)).toEqual([]);
  });

  test("Python: a comment, never the words in a string or docstring", () => {
    expect(covers("a.py", "x = 1  # noqa: E501  # dabi-ignore\n")).toEqual(["1>1"]);
    expect(covers("a.py", '"""\n# dabi-ignore\n"""\nx = "# dabi-ignore"\n')).toEqual([]);
  });

  test.each([
    ["the line its call starts on", 'x = f(\n    "a"\n)  # dabi-ignore\n', ["3>1"]],
    ["with a comma or a colon after it", "if f(\n    a\n):  # dabi-ignore\n    g(\n        b\n    ),  # dabi-ignore\n", ["3>1", "6>4"]],
    ["of several, the one the last opens on", "x = f(\n    g(\n        a\n))  # dabi-ignore\n", ["4>1"]],
    ["past brackets in strings, comments and f-strings", 'x = f(\n    ")",  # )\n    f"{y[0]}(",\n)  # dabi-ignore\n', ["4>1"]],
    ["Windows line endings", "x = f(\r\n    a\r\n)  # dabi-ignore\r\n", ["3>1"]],
  ])("Python, behind a closing bracket: %s", (_name, text, expected) => {
    expect(covers("a.py", text)).toEqual(expected);
  });

  test("Python, behind a closing bracket with other code, or one that closes nothing: its own line", () => {
    expect(covers("a.py", 'x = f(\n    "a")  # dabi-ignore\n')).toEqual(["2>2"]);
    expect(covers("a.py", "x = f(\n    a\n).g(b)  # dabi-ignore\n")).toEqual(["3>3"]);
    expect(covers("a.py", ")  # dabi-ignore\n")).toEqual(["1>1"]);
    // Only Python: a formatter doesn't move it in SQL.
    expect(covers("a.sql", "SELECT f(\n1\n) -- dabi-ignore\n")).toEqual(["3>3"]);
  });

  test("a Jupyter cell, behind a closing bracket", () => {
    const text = jupyter(["y = 1\n", "x = f(\n", "  a\n", ")  # dabi-ignore"]);
    expect(covers("a.ipynb", text)).toEqual([`${lineOf(text, "dabi-ignore")}>${lineOf(text, "x = f(")}`]);
  });

  test("SQL: only --, never in a string or a block comment", () => {
    expect(covers("a.sql", "-- dabi-ignore\nSELECT 1 -- dabi-ignore\n")).toEqual(["1>2", "2>2"]);
    expect(covers("a.sql", "/*\n-- dabi-ignore\n*/\nSELECT '-- dabi-ignore'\n")).toEqual([]);
    expect(covers("a.sql", "# dabi-ignore\nSELECT 1\n")).toEqual([]);
  });

  test("a source notebook: each cell in its own language, and never into the next cell", () => {
    const head = "# Databricks notebook source\n";
    expect(covers("a.py", `${head}x = 1\n\n# COMMAND ----------\n\n# MAGIC %sql\n# MAGIC -- dabi-ignore\n# MAGIC SELECT 1\n`)).toEqual(["7>8"]);
    expect(covers("a.py", `${head}x = 1\n# dabi-ignore\n# COMMAND ----------\ny = 1\n`)).toEqual(["3>nothing"]);
    // Text above a %run changes what it does, so a comment there doesn't count.
    expect(covers("a.py", `${head}# dabi-ignore\n# MAGIC %run ./x\n`)).toEqual(["2>nothing"]);
    expect(covers("a.sql", "-- Databricks notebook source\n-- dabi-ignore\nSELECT 1\n")).toEqual(["2>3"]);
  });

  test("a Jupyter notebook: the lines of its JSON", () => {
    const text = jupyter(["x = 1\n", "# dabi-ignore\n", "y = 2"], ["# dabi-ignore"], ["z = 1"]);
    expect(covers("a.ipynb", text)).toEqual([
      `${lineOf(text, "dabi-ignore")}>${lineOf(text, "y = 2")}`,
      `${text.split("\n").findLastIndex((line) => line.includes("dabi-ignore")) + 1}>nothing`,
    ]);
    // Saved as one string, the whole cell is one line: a comment would hide everything in it.
    expect(covers("a.ipynb", jupyter("x = 1\n# dabi-ignore\ny = 2"))).toEqual([]);
  });

  test("a file that can't be read as its kind, or of another kind, has none", () => {
    expect(covers("a.ipynb", "{ # dabi-ignore")).toEqual([]);
    expect(covers("a.scala", "# dabi-ignore\nx")).toEqual([]);
  });

  test("where the comment is, for its own warning", () => {
    expect(ignoreCommentsIn("a.yml", "a: x  # dabi-ignore  why\n")).toEqual([{ line: 1, column: 7, endColumn: 25, covers: 1 }]);
    expect(ignoreCommentsIn("a.py", "\uFEFFx = 1 # dabi-ignore\n")).toEqual([{ line: 1, column: 7, endColumn: 20, covers: 1 }]);
  });
});

describe("the comment the light bulb writes (#760)", () => {
  test("above the line, with its indent, its line ending and its language's marker", () => {
    expect(ignoreCommentAbove("a.yml", "a:\n    b: x\n", 2)).toBe("    # dabi-ignore\n");
    expect(ignoreCommentAbove("a.yml", "a:\r\n  - b: x\r\n", 2)).toBe("  # dabi-ignore\r\n");
    expect(ignoreCommentAbove("a.py", "if x:\n\ty = 1\n", 2)).toBe("\t# dabi-ignore\n");
    expect(ignoreCommentAbove("a.sql", "SELECT 1\n", 1)).toBe("-- dabi-ignore\n");
    const cells = "# Databricks notebook source\n# MAGIC %sql\n# MAGIC   SELECT 1\n";
    expect(ignoreCommentAbove("a.py", cells, 3)).toBe("# MAGIC   -- dabi-ignore\n");
  });

  test.each([
    ["inside a YAML text block", "a.yml", "a: |\n  x\n  y\n", 3],
    ["inside a value over two lines", "a.yml", "a: some\n  text\n", 2],
    ["inside a Python string", "a.py", 'x = """\nSELECT 1\n"""\n', 2],
    ["after a line that a backslash joins to it", "a.py", "x = 1 + \\\n  2\n", 2],
    ["above a %run, which must start its cell", "a.py", "# Databricks notebook source\n# MAGIC %run ./x\n", 2],
    ["above a notebook's first line", "a.py", "# Databricks notebook source\nx = 1\n", 1],
    ["inside a SQL string", "a.sql", "SELECT 'a\nb'\n", 2],
    ["in a Jupyter notebook", "a.ipynb", jupyter(["x = 1\n", "y = 2"]), 7],
    ["past the end of the file", "a.yml", "a: x\n", 9],
  ])("nothing %s", (_name, file, text, line) => {
    expect(ignoreCommentAbove(file, text, line)).toBeUndefined();
  });
});
