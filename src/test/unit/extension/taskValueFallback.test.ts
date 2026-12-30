import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

/**
 * A task value read whose failure the code handles (#1372). On serverless, Databricks CLI v1.34.0,
 * 2026-12-30, two runs each: a key that was never set and a task that isn't in the job both raise
 * `ValueError`, also for a read by a for-each task's key and for a task's own key.
 */
const FIXTURE = path.resolve("src/test/fixtures/task-value-fallback");
const HEADER = "# Databricks notebook source\n";
const read = (task: string, key: string) => `dbutils.jobs.taskValues.get(taskKey="${task}", key="${key}")`;
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "dbi-task-value-fallback-"));
  await cp(FIXTURE, root, { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** The findings on task values for a `report` notebook with this code, in one of the fixture's jobs. */
async function kinds(code: string, job: "waits" | "does_not_wait" = "waits"): Promise<string[]> {
  await writeFile(path.join(root, "src", "report.py"), HEADER + code);
  const bundle = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, root));
  return buildInspectorIssues(graph, bundle, [], root)
    .filter((issue) => issue.kind.startsWith("task_value_") && issue.taskId?.startsWith(`resources.jobs.${job}.`))
    .map((issue) => issue.kind);
}
const inTry = (value: string, handler: string) => `try:\n    rows = ${value}\n${handler}\n`;

describe("a task value read inside try/except (#1372)", () => {
  test.each([
    ["except Exception", "except Exception:\n    rows = 0"],
    ["except ValueError", "except ValueError:\n    rows = 0"],
    ["a bare except", "except:\n    rows = 0"],
    ["a tuple naming ValueError", "except (KeyError, ValueError) as e:\n    rows = 0"],
  ])("near miss (task_value_key_not_set, task_value_unknown_task): %s", async (_name, handler) => {
    expect(await kinds(inTry(read("ingest", "rows"), handler))).toEqual([]);
    expect(await kinds(inTry(read("nosuch", "rows"), handler))).toEqual([]);
  });

  test("near miss (task_value_key_not_set): contextlib.suppress, a helper called in a try, a for-each task's key and the task's own key", async () => {
    expect(await kinds(`import contextlib\nwith contextlib.suppress(ValueError):\n    rows = ${read("ingest", "rows")}\n`)).toEqual([]);
    expect(await kinds(`def load():\n    return ${read("ingest", "rows")}\n${inTry("load()", "except ValueError:\n    rows = 0")}`)).toEqual([]);
    expect(await kinds(inTry(read("loop", "other"), "except ValueError:\n    rows = 0"))).toEqual([]);
    expect(await kinds(inTry(read("report", "rows"), "except ValueError:\n    rows = 0"))).toEqual([]);
  });

  test.each([
    ["an except that doesn't catch ValueError", "except KeyError:\n    rows = 0"],
    ["the exception a widget raises", "except Py4JJavaError:\n    rows = 0"],
    ["an except that raises again", "except Exception:\n    raise"],
    ["only a finally", "finally:\n    print(1)"],
  ])("still warns with %s", async (_name, handler) => {
    expect(await kinds(inTry(read("ingest", "rows"), handler))).toEqual(["task_value_key_not_set"]);
    expect(await kinds(inTry(read("nosuch", "rows"), handler))).toEqual(["task_value_unknown_task"]);
  });

  test("still warns when ValueError is another class in this file", async () => {
    expect(await kinds(`class ValueError(Exception):\n    pass\n${inTry(read("ingest", "rows"), "except ValueError:\n    rows = 0")}`)).toEqual(["task_value_key_not_set"]);
  });

  test("a second read of the same key outside the try still warns, whichever comes first", async () => {
    const guarded = inTry(read("ingest", "rows"), "except ValueError:\n    rows = 0");
    const plain = `rows = ${read("ingest", "rows")}\n`;
    expect(await kinds(guarded + plain)).toEqual(["task_value_key_not_set"]);
    expect(await kinds(plain + guarded)).toEqual(["task_value_key_not_set"]);
  });

  test("a read that doesn't wait for its task still warns: the value may be missed without an error", async () => {
    expect(await kinds(inTry(read("ingest", "other"), "except ValueError:\n    rows = 0"), "does_not_wait")).toEqual(["task_value_not_upstream"]);
  });
});
