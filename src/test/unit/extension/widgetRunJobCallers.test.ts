import { describe, test, expect, beforeAll } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";

const bundleRoot = path.resolve(__dirname, "../../fixtures/run-job-widgets");

describe("widget_not_set on a job that a Run Job task calls (#943)", () => {
  let issues: InspectorIssue[];

  beforeAll(async () => {
    const config: ParsedBundleConfig = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8"));
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
    issues = buildInspectorIssues(graph, config, [], bundleRoot).filter((issue) => issue.kind === "widget_not_set");
  });

  const find = (task: string, widget: string) =>
    issues.find((issue) => issue.taskId?.endsWith(task) && issue.title.includes(`"${widget}"`));

  test.each([
    ["child.tasks.load", "env", 'Widget "env" may come only from job "parent": give it a default.'],
    ["child.tasks.load", "region", 'Widget "region" may come only from job "second": give it a default.'],
    ["child.tasks.load", "unpassed", 'Notebook reads widget "unpassed", which this task may not pass.'],
    ["declares.tasks.load", "env", 'Notebook reads widget "env", which this task may not pass.'],
  ])("%s %s", (task, widget, title) => {
    expect(find(task, widget)?.title).toBe(title);
  });

  test("shows the line that gives the widget a default, in the read's language", () => {
    expect(find("child.tasks.load", "env")?.fixHint).toBe(
      'Add this above the read:\ndbutils.widgets.text("env", "<value>")\nTask "p" in job "parent" can still pass its own value.',
    );
    expect(find("child.tasks.report", "env")?.fixHint).toContain("\nCREATE WIDGET TEXT env DEFAULT '<value>';\n");
  });
});
