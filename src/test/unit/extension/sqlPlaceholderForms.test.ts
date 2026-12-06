import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

// Every `form_*` case was run live (Databricks CLI v1.30.0, 2026-12-05, 2 runs, issue 831):
// the inspector warns exactly where Databricks failed or returned other rows than the control.
type Case = { name: string; variant: string; parameters?: Record<string, string>; recorded: { variant: { result: string } } };
const recorded = JSON.parse(readFileSync(path.resolve("scripts/stress-sql-parameters.cases.json"), "utf8")) as { cases: Case[] };
const forms = recorded.cases.filter((c) => c.name.startsWith("form_"));

const ROOT = path.resolve("src/test/fixtures/sql-placeholder-forms");
const byTask = new Map<string, string[]>();

beforeAll(async () => {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  for (const issue of buildInspectorIssues(graph, bundle, [], ROOT)) {
    if (issue.kind.startsWith("sql_parameter")) byTask.set(issue.taskName!, [...(byTask.get(issue.taskName!) ?? []), issue.title]);
  }
});

const findings = (task: string) => byTask.get(task) ?? [];

describe("{{name}} forms run live", () => {
  const broke = forms.filter((c) => c.recorded.variant.result === "breaks");
  const ran = forms.filter((c) => c.recorded.variant.result === "works");

  test.each(broke.map((c) => c.name))("%s warns", (name) => {
    expect(findings(name)).not.toEqual([]);
  });

  test.each(ran.map((c) => c.name))("near miss (sql_parameter_quoted): %s ran, so stays quiet", (name) => {
    expect(findings(name)).toEqual([]);
  });

  test("a dotted name that isn't a Databricks reference reads as a missing parameter", () => {
    expect(findings("form_nm_dot_unpassed")).toEqual(['Pass "a.b" to this task: without it, the run may fail.']);
  });
});

describe("a reference written where SQL needs a name", () => {
  test("gets one warning, with a fix that works", () => {
    expect(findings("reference_as_name")).toEqual([
      "Pass \"{{job.parameters.source_table}}\" through a task parameter: written in a SQL file it isn't filled, so the run may fail.",
    ]);
  });
});
