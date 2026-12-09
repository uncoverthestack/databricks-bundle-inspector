import { describe, test, expect, beforeAll } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";

// #956: a notebook imports a helper from its own folder. load_orders' helper reads the
// "env" widget by its literal name, so its "env" parameter is used. load_silent's helper
// doesn't read it, so that parameter is reported. See the fixture's databricks.yml.
const bundleRoot = path.resolve(__dirname, "../../fixtures/imported-widget-reads");

describe("a parameter read by a helper module in the bundle (#956)", () => {
  let unused: InspectorIssue[];

  beforeAll(async () => {
    const config: ParsedBundleConfig = parse(readFileSync(path.join(bundleRoot, "databricks.yml"), "utf8"));
    Object.assign(config, parse(readFileSync(path.join(bundleRoot, "resources/job.yml"), "utf8")));
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
    unused = buildInspectorIssues(graph, config, [], bundleRoot).filter((issue) => issue.kind === "unused_parameter");
  });

  test("is not reported when the helper reads it by its literal name", () => {
    expect(unused.filter((issue) => issue.taskName === "load_orders")).toEqual([]);
  });

  test("is still reported when the helper does not read it", () => {
    expect(unused.map((issue) => [issue.taskName, issue.title])).toEqual([
      ["load_silent", 'Parameter "env" may not be used: the notebook doesn\'t read a widget with that name.'],
    ]);
  });
});
