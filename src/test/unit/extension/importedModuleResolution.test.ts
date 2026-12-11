import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { detectWidgetUsageInFile } from "../../../bundle/taskFileDetections.js";

// Which helper files a notebook's imports run (live on serverless, Databricks CLI v1.31.0,
// 2026-12-11, two runs, #1043): `import a.b` runs a/__init__.py and then a/b.py; a folder with
// __init__.py wins over a same-named a.py; a folder without one is passed through; a plain a.py
// has no submodules; an import under `if False:` runs nothing.
const HEADER = "# Databricks notebook source\n";
const READS = "from databricks.sdk.runtime import dbutils\nenv = dbutils.widgets.get(\"env\")\n";
const NO_READ = "from databricks.sdk.runtime import dbutils\nx = 1\n";

describe("helper modules a notebook imports (#956)", () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "dbi-imports-")); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  async function reads(notebook: string, files: Record<string, string>, ipynb = false): Promise<string[]> {
    for (const [name, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await fs.writeFile(path.join(dir, name), text);
    }
    const file = path.join(dir, ipynb ? "main.ipynb" : "main.py");
    const source = notebook + "\n";
    await fs.writeFile(file, ipynb
      ? JSON.stringify({ cells: [{ cell_type: "code", metadata: {}, outputs: [], source: source.split(/(?<=\n)/) }], metadata: { language_info: { name: "python" } }, nbformat: 4, nbformat_minor: 5 })
      : HEADER + source);
    return (await detectWidgetUsageInFile(file)).importedReadNames;
  }

  test.each([
    ["import pkg.mod", { "pkg/__init__.py": READS, "pkg/mod.py": NO_READ }, ["env"]],
    ["from pkg import mod", { "pkg/__init__.py": READS, "pkg/mod.py": NO_READ }, ["env"]],
    ["import pkg.mod", { "pkg/__init__.py": NO_READ, "pkg/mod.py": READS }, ["env"]],
    ["import ns.mod", { "ns/mod.py": READS }, ["env"]],
    ["import shadow", { "shadow.py": READS, "shadow/__init__.py": NO_READ }, []],
    ["import shadow", { "shadow.py": NO_READ, "shadow/__init__.py": READS }, ["env"]],
    ["import flat", { "flat.py": NO_READ, "flat/sub.py": READS }, []],
    ["import helper", { "helper.py": READS }, ["env"]],
    ["if False:\n    import helper", { "helper.py": READS }, []],
    ["if False:\n    from helper import f", { "helper.py": READS }, []],
    ["if True:\n    import helper", { "helper.py": READS }, ["env"]],
  ])("%s with %j reads %j", async (notebook, files, expected) => {
    expect(await reads(notebook, files)).toEqual(expected);
    // The same in an .ipynb notebook (live, same runs).
    expect(await reads(notebook, files, true)).toEqual(expected);
  });
});
