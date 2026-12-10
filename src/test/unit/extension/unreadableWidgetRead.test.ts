import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pythonFacts } from "../../../bundle/code/pythonFacts.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import type { InspectorIssue } from "../../../bundle/analysis/findings.js";
import { NOT_CHECKED_STEP_TEXT, notCheckedStep } from "../../../bundle/notCheckedFindings.js";
import { detectWidgetUsageInFile } from "../../../bundle/taskFileDetections.js";
import { taskNotChecked } from "../../../webview/lib/notCheckedItems.js";

// A widget read whose own call doesn't parse (#1020) is "can't be read", not a read by a name
// known only at runtime. Tree-sitter's hasError on the call node decides; Python errors
// elsewhere are not judged. Each "Python" note below is what CPython 3.15 said.
const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const readOf = async (line: string) => {
  const facts = await pythonFacts(`${line}\n`);
  const call = facts.calls.find((c) => c.module === "widgets");
  return call && { unreadable: call.unreadable === true, name: call.args[0]?.value ?? null };
};

describe("which reads are unreadable", () => {
  test.each([
    ['v = dbutils.widgets.get("a)', "unclosed quote"],
    [`v = dbutils.widgets.get('a")`, "mismatched quotes"],
    ["v = dbutils.widgets.get(“a”)", "curly quotes"],
    ["v = dbutils.widgets.get(name=)", "keyword with no value"],
    ['v = dbutils.widgets.get("a" +)', "dangling operator"],
    ['v = dbutils.widgets.get("a" "b" 1)', "missing commas"],
  ])("%s (%s; Python: SyntaxError) is unreadable", async (line) => {
    expect((await readOf(line))?.unreadable).toBe(true);
  });

  test.each([
    ['v = dbutils.widgets.get("a")', "a"],
    ['v = dbutils.widgets.get("a",)', "a"],
    // Python errors outside the read are not judged: the read is as today.
    ['v = dbutils.widgets.get("a"))', "a"],
    ['print dbutils.widgets.get("a")', "a"],
  ])("near miss: %s is read as before", async (line, name) => {
    expect(await readOf(line)).toEqual({ unreadable: false, name });
  });

  test("near miss: a real runtime name stays dynamic, not unreadable", async () => {
    expect(await readOf('v = dbutils.widgets.get(f"{p}_x")')).toEqual({ unreadable: false, name: null });
  });
});

/** One job per case in the unreadable-widget-reads fixture; each passes `table_name`. */
const ROOT = path.resolve("src/test/fixtures/unreadable-widget-reads");
let byJob: Map<string, InspectorIssue[]>;

beforeAll(async () => {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  const jobOf = new Map(graph.nodes.map((node) => [node.id, node.parentId]));
  byJob = new Map();
  for (const issue of buildInspectorIssues(graph, bundle, [], ROOT)) {
    const job = String(jobOf.get(issue.taskId ?? "") ?? "").replace(/^resources\.jobs\./, "");
    byJob.set(job, [...(byJob.get(job) ?? []), issue]);
  }
});

const issuesOf = (job: string) => byJob.get(job) ?? [];
const cardOf = (job: string) => issuesOf(job).find((issue) => issue.kind === "parameters_not_checked");

describe("what the task shows", () => {
  test("the issue's notebook: the true reason, on the read's line, with a step to fix it", () => {
    const card = cardOf("issue_case")!;
    expect(card.title).toBe('Not checked whether the notebook uses "table_name": line 3 can\'t be read.');
    expect(card.file).toBe(path.join(ROOT, "src/issue_case/nb.py"));
    expect(card.line).toBe(3);
    // No guessed name: nothing is said about "catalog_name", and "table_name" isn't called unused.
    expect(issuesOf("issue_case").filter((issue) => issue.kind === "widget_not_set" || issue.kind === "unused_parameter")).toEqual([]);
    const [row] = taskNotChecked(card.taskId!, [card], false);
    expect(row?.step).toBe("Fix this line to check it");
  });

  test("a read in a notebook run with %run names that file", () => {
    const card = cardOf("run_child")!;
    expect(card.title).toBe('Not checked whether the notebook uses "table_name": line 3 of child.py can\'t be read.');
    expect(card.file).toBe(path.join(ROOT, "src/run_child/child.py"));
  });

  test("near miss: a read by a runtime name keeps today's card and step", () => {
    const card = cardOf("runtime_name")!;
    expect(card.title).toContain("names only known at runtime");
    expect(NOT_CHECKED_STEP_TEXT[notCheckedStep(card.kind, false, card.id)!]).toBe("Nothing to do; only a run shows this");
  });

  test("near miss: a readable read with an error elsewhere is checked as before", () => {
    expect(issuesOf("error_elsewhere").map((issue) => issue.kind).sort()).toEqual(["unused_parameter", "widget_not_set"]);
  });
});

test("the usage records the first unreadable read and no dynamic read", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "dbi-unreadable-usage-"));
  roots.push(root);
  const file = path.join(root, "nb.py");
  writeFileSync(file, `# Databricks notebook source\ndbutils.widgets.get("ok")\ndbutils.widgets.get("a)\n`);
  const usage = await detectWidgetUsageInFile(file);
  expect(usage.hasDynamicReads).toBe(false);
  expect(usage.unreadableRead).toEqual({ file, line: 3 });
  expect(usage.reads.map((read) => read.name)).toEqual(["ok"]);
});
