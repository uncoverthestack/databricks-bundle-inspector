import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

// Every way a notebook can import a helper that reads a widget (#956), with what the run did,
// checked live: see the fixture's README.
const ROOT = path.resolve("src/test/fixtures/imported-widget-reads-cases");

describe("unused_parameter with imported helpers, case by case", () => {
  test("the note goes exactly where the helper reads the parameter at run time", async () => {
    const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
    const noted = new Set(
      buildInspectorIssues(graph, bundle, [], ROOT).filter((issue) => issue.kind === "unused_parameter").map((issue) => issue.taskName),
    );
    const expected = readFileSync(path.join(ROOT, "expected.txt"), "utf8").trim().split(/\r?\n/).map((line) => line.split("|"));
    expect(expected.map(([task]) => `${task}=${noted.has(task) ? "S" : "G"}`)).toEqual(expected.map(([task, want]) => `${task}=${want}`));
    expect(expected).toHaveLength(26);
  });
});
