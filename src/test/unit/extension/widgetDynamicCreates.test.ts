import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { notCheckedIn } from "../../../bundle/notChecked.js";

/**
 * Widgets created by a name that isn't a string literal (#767): in a helper function, a loop
 * or with `*args`. Any read may be of such a widget, so none is reported as unset, and the
 * file is listed as not checked instead. From the widget-dynamic-creates fixture's recorded
 * `bundle validate` output (Databricks CLI v1.30.0), one job per case.
 */
const ROOT = path.resolve("src/test/fixtures/widget-dynamic-creates");
const found = new Map<string, string[]>();
const notChecked = new Map<string, string[]>();

beforeAll(async () => {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  const jobOf = new Map(graph.nodes.map((node) => [node.id, String(node.parentId ?? "").replace(/^resources\.jobs\./, "")]));
  const add = (map: Map<string, string[]>, job: string, text: string) => map.set(job, [...(map.get(job) ?? []), text]);
  for (const issue of buildInspectorIssues(graph, bundle, [], ROOT)) {
    if (issue.kind === "widget_not_set" || issue.kind === "unused_parameter") add(found, jobOf.get(issue.taskId ?? "") ?? "", `${issue.kind}: ${issue.title}`);
  }
  for (const item of notCheckedIn(graph)) add(notChecked, jobOf.get(item.taskId ?? "") ?? "", item.reason);
});

const findings = (job: string) => found.get(job) ?? [];
const reasons = (job: string) => notChecked.get(job) ?? [];

describe("widgets created by a name that isn't a literal (#767)", () => {
  test("near miss (widget_not_set): a helper in the %run notebook creates the widgets it reads", () => {
    expect(findings("helper_in_run_child")).toEqual([]);
    // Said once per task that runs it. The helper's getAll() is a read by unknown names too.
    expect(reasons("helper_in_run_child")).toEqual(["dynamic_widget_names", "dynamic_widget_creates", "dynamic_widget_names", "dynamic_widget_creates"]);
  });

  test("near miss (widget_not_set): a loop in the %run notebook creates them", () => {
    expect(findings("loop_in_run_child")).toEqual([]);
    expect(reasons("loop_in_run_child")).toEqual(["dynamic_widget_creates"]);
  });

  test("near miss (widget_not_set): *args holds the name", () => {
    expect(findings("splat_args")).toEqual([]);
  });

  test("near miss (widget_not_set): a notebook two %run levels down creates the one the task's notebook reads", () => {
    expect(findings("grandchild_creates")).toEqual([]);
  });

  test("near miss (widget_not_set): a Scala notebook creating widgets in a loop", () => {
    expect(findings("scala_notebook")).toEqual([]);
    expect(reasons("scala_notebook")).toContain("dynamic_widget_creates");
  });

  test("a helper in the task's own notebook: no unset read, and a parameter it never reads is still reported", () => {
    expect(findings("helper_in_task_notebook")).toEqual([
      'unused_parameter: Parameter "unread_parameter" may not be used: the notebook doesn\'t read a widget with that name.',
    ]);
  });

  test("control: a widget created by a literal name doesn't stop a different unset read", () => {
    expect(findings("control_literal_create")).toEqual([
      'widget_not_set: Notebook "./child", run with %run, reads widget "needed", which may not be set.',
    ]);
    expect(reasons("control_literal_create")).toEqual([]);
  });

  test("control: .widgets.text(name) on an object that isn't dbutils creates no widget (#602)", () => {
    expect(findings("control_unknown_receiver")).toEqual(['widget_not_set: Notebook reads widget "needed", which this task may not pass.']);
  });
});
