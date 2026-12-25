import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

/**
 * Task values set in a `.py` file that a task's code imports (#1263). Live on serverless,
 * Databricks CLI v1.33.0, 2026-12-25, two runs (probe task_value_set_in_import): a value set in a
 * function of the imported file, or while the file is imported, arrives, from a `.py` notebook, a
 * Jupyter notebook and a Python script, with `dbutils` from `databricks.sdk.runtime` (also `*`) or
 * made with `DBUtils(spark)`. In the same runs a key name built at run time, a `dbutils` handed to
 * the file by its importer, and a file found through `sys.path` set the value too.
 */
const NOTEBOOK = "# Databricks notebook source\n";
const RUNTIME = "from databricks.sdk.runtime import dbutils\n";
const setsKey = (key: string, indent = "") => `${indent}dbutils.jobs.taskValues.set(key="${key}", value=3)\n`;
/** An imported file with a function that sets `rows`. */
const SETS_ROWS = `${RUNTIME}def save():\n${setsKey("rows", "    ")}`;
const SETS_NOTHING = `${RUNTIME}def save():\n    print("done")\n`;
/** Code that imports a file of another folder, which isn't followed. */
const FROM_SHARED = 'import sys\nsys.path.append("../shared")\nfrom other import save\nsave()\n';
const CALLS_HELPER = "from helper import save\nsave()\n";
const NOT_CHECKED = 'check_incomplete info Not checked: task "count" may set value "rows" in code it imports.';
const notSet = (more = "") => `task_value_key_not_set warning Task "count" may not set value "rows".${more}`;

type Job = "notebook" | "jupyter" | "script" | "own_value" | "loop" | "condition";
/** The file of each job's task `count`, which sets the value. */
const COUNT_FILE: Record<Job, string> = { notebook: "count.py", jupyter: "count_jupyter.ipynb", script: "count_script.py", own_value: "own_value.py", loop: "count.py", condition: "count_list.py" };
const FIXTURE = path.resolve("src/test/fixtures/task-values-in-imports");

describe("task values set in an imported file (#1263)", () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "dbi-task-values-"))); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  /** What is said about one job's task values, after changing files of the fixture's `src` folder. */
  async function findings(job: Job, files: Record<string, string> = {}): Promise<string[]> {
    await fs.cp(FIXTURE, dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(dir, "src", name)), { recursive: true });
      await fs.writeFile(path.join(dir, "src", name), text);
    }
    const bundle = JSON.parse(readFileSync(path.join(FIXTURE, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, dir));
    const jobOf = new Map(graph.nodes.map((node) => [node.id, node.parentId]));
    return buildInspectorIssues(graph, bundle, [], dir)
      .filter((issue) => jobOf.get(issue.taskId ?? "") === `resources.jobs.${job}`)
      .filter((issue) => issue.kind.startsWith("task_value_") || issue.title.includes("may set value"))
      .map((issue) => `${issue.kind} ${issue.severity} ${issue.title}`);
  }

  /** The same with `code` as what task `count` runs. */
  function running(job: Job, code: string, files: Record<string, string> = {}): Promise<string[]> {
    const text = job === "jupyter"
      ? JSON.stringify({ cells: [{ cell_type: "code", metadata: {}, outputs: [], source: code.split(/(?<=\n)/) }], metadata: { language_info: { name: "python" } }, nbformat: 4, nbformat_minor: 5 })
      : (job === "script" ? "" : NOTEBOOK) + code;
    return findings(job, { [COUNT_FILE[job]]: text, ...files });
  }

  describe.each<Job>(["notebook", "jupyter", "script"])("job %s", (job) => {
    test.each<[string, string, Record<string, string>]>([
      ["a function of the file", CALLS_HELPER, { "helper.py": SETS_ROWS }],
      ["the file while it is imported", "import helper\n", { "helper.py": RUNTIME + setsKey("rows") }],
      ["a file in a package folder", "from lib.values import save\nsave()\n", { "lib/__init__.py": "", "lib/values.py": SETS_ROWS }],
      ["a file the imported file imports", CALLS_HELPER, { "helper.py": "from deeper import save\n", "deeper.py": SETS_ROWS }],
      ["every name of databricks.sdk.runtime", CALLS_HELPER, { "helper.py": `from databricks.sdk.runtime import *\ndef save():\n${setsKey("rows", "    ")}` }],
      ["a dbutils made in the file", CALLS_HELPER, { "helper.py": `from pyspark.dbutils import DBUtils\ndef save(spark):\n    dbutils = DBUtils(spark)\n${setsKey("rows", "    ")}` }],
    ])("near miss (task_value_key_not_set): set by %s", async (_what, code, files) => {
      expect(await running(job, code, files)).toEqual([]);
    });

    test("another key in the imported file still warns, and is suggested", async () => {
      expect(await findings(job, { "helper.py": SETS_ROWS.replace("rows", "rowz") })).toEqual([notSet(' Did you mean "rowz"?')]);
    });

    test("an imported file that sets nothing still warns", async () => {
      expect(await findings(job, { "helper.py": SETS_NOTHING })).toEqual([notSet()]);
    });
  });

  test.each<[string, string, Record<string, string>]>([
    ["the imported file builds the key's name", CALLS_HELPER, { "helper.py": `${RUNTIME}def save(name="ro"):\n    dbutils.jobs.taskValues.set(key=name + "ws", value=3)\n` }],
    ["the imported file hands dbutils on", CALLS_HELPER, { "helper.py": `${RUNTIME}import company_tools\ndef save():\n    company_tools.save(dbutils)\n` }],
    ["the code adds a folder to look in", FROM_SHARED, { "../shared/other.py": SETS_ROWS }],
    ["the imported file adds a folder to look in", CALLS_HELPER, { "helper.py": FROM_SHARED, "../shared/other.py": SETS_ROWS }],
  ])("not known, so a note and no warning: %s", async (_what, code, files) => {
    expect(await running("notebook", code, files)).toEqual([NOT_CHECKED]);
  });

  test.each<[string, string]>([
    ["reads the value with a default", 'dbutils.jobs.taskValues.get(taskKey="count", key="rows", default=0)'],
    ["reads no value", 'print("done")'],
  ])("no note when the other task %s", async (_what, read) => {
    expect(await running("notebook", FROM_SHARED, { "report.py": `${NOTEBOOK}${read}\n` })).toEqual([]);
  });

  test("a key the task sets itself needs no note, whatever it imports", async () => {
    expect(await running("notebook", FROM_SHARED + setsKey("rows"))).toEqual([]);
  });

  test.each<[string, string, Record<string, string>]>([
    ["an import that never runs", "if False:\n    from helper import save\n", {}],
    ["a set that never runs", CALLS_HELPER, { "helper.py": `${RUNTIME}def save():\n    if False:\n${setsKey("rows", "        ")}` }],
    ["an installed package", "import pandas\nfrom company_tools import save\nsave()\n", {}],
    ["a file nobody imports", 'print("done")\n', {}],
  ])("%s doesn't set the key", async (_what, code, files) => {
    expect(await running("notebook", code, files)).toEqual([notSet()]);
  });

  test("a task that reads its own value", async () => {
    expect(await findings("own_value")).toEqual([]);
    expect(await findings("own_value", { "helper.py": SETS_NOTHING })).toEqual(['task_value_key_not_set warning This task reads its own value "rows", which it may not set.']);
  });

  test("a value set by a loop's inner task", async () => {
    expect(await findings("loop")).toEqual([]);
    expect(await findings("loop", { "helper.py": SETS_NOTHING })).toEqual([notSet()]);
  });

  test("near miss (task_value_not_primitive): a condition on a list, when the imported file sets the key too", async () => {
    expect(await findings("condition")).toEqual([]);
    expect((await findings("condition", { "helper.py": SETS_NOTHING })).map((line) => line.split(" ")[0])).toEqual(["task_value_not_primitive"]);
  });
});
