import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { notebookViews } from "../../../bundle/code/notebookViews.js";

/**
 * The environment Databricks saves in a serverless notebook, between its header and first cell
 * (#1371). On serverless, Databricks CLI v1.34.0, 2026-12-30, two runs each: `%run` and `%sql`
 * right below it work as they do without it, also on a SQL warehouse, and code below that `%run`
 * in its cell fails.
 */
const FIXTURE = path.resolve("src/test/fixtures/notebook-environment-block");
const HEADER = "# Databricks notebook source\n";
const BLOCK = '# /// script\n# [tool.databricks.environment]\n# environment_version = "5"\n# ///\n';
const CELL = "\n# COMMAND ----------\n\n";
const READ = 'print(dbutils.widgets.get("env"))\n';
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "dbi-environment-block-"));
  await cp(FIXTURE, root, { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** The findings for this `main.py`, in one of the fixture's jobs. */
async function findings(notebook: string, job: "serverless" | "warehouse" = "serverless"): Promise<string[]> {
  await writeFile(path.join(root, "src", "main.py"), notebook);
  const bundle = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, root));
  return buildInspectorIssues(graph, bundle, [], root)
    .filter((issue) => issue.severity !== "info" && issue.taskId?.startsWith(`resources.jobs.${job}.`))
    .map((issue) => `${issue.kind}:${issue.line}`);
}

describe("a notebook's environment block (#1371)", () => {
  test.each([
    ["%run of a notebook that creates the widget", `# MAGIC %run ./setup\n${CELL}${READ}`],
    ["%sql that creates the widget", `# MAGIC %sql\n# MAGIC CREATE WIDGET TEXT env DEFAULT "dev"\n${CELL}${READ}`],
  ])("near miss (widget_not_set): the first cell is %s", async (_name, cells) => {
    expect(await findings(HEADER + BLOCK + cells)).toEqual([]);
    expect(await findings((HEADER + BLOCK + cells).replaceAll("\n", "\r\n"))).toEqual([]);
    // Without the block, and with a line of code in its place, which does lose the widget.
    expect(await findings(HEADER + cells)).toEqual([]);
    expect((await findings(`${HEADER}x = 1\n${cells}`)).map((found) => found.split(":")[0])).toEqual(["widget_not_set"]);
  });

  test("a first %sql cell that reads a parameter nothing sets is reported, on its own line", async () => {
    expect(await findings(`${HEADER}${BLOCK}# MAGIC %sql\n# MAGIC SELECT :env AS e\n`)).toEqual(["widget_not_set:7"]);
  });

  test("code below a first %run is reported, on its own line", async () => {
    expect(await findings(`${HEADER}${BLOCK}# MAGIC %run ./setup\nx = 1\n`)).toEqual(["run_shares_cell:7"]);
  });

  test("near miss (warehouse_notebook_not_sql): the block isn't a Python cell", async () => {
    expect(await findings(`${HEADER}${BLOCK}# MAGIC %sql\n# MAGIC SELECT 1\n`, "warehouse")).toEqual([]);
    expect(await findings(`${HEADER}# a comment\n# MAGIC %sql\n# MAGIC SELECT 1\n`, "warehouse")).toEqual(["warehouse_notebook_not_sql:2"]);
  });

  test("a SQL notebook has no such block: in `--` comments it is part of the first cell", () => {
    const content = `${HEADER}${BLOCK}# MAGIC %python\n# MAGIC x = 1\n`.replace(/^#/gm, "--");
    expect(notebookViews(content, { jupyter: false, fileLanguage: "sql" }).python.trim()).toBe("");
  });

  test.each([
    ["is never closed", `${HEADER}# /// script\n# MAGIC %run ./setup\n`],
    ["isn't right below the header", `${HEADER}x = 1\n${BLOCK}# MAGIC %run ./setup\n`],
  ])("a block that %s is read as the cell's own lines", (_name, content) => {
    expect(notebookViews(content, { jupyter: false, fileLanguage: "python" }).runs).toEqual([expect.objectContaining({ textAbove: true })]);
  });
});
