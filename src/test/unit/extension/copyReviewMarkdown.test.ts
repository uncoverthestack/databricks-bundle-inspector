import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { bundleReviewReport } from "../../../bundle/bundleReviewReport.js";
import { buildBundleReviewSummary, REVIEW_SUMMARY_FLOW_LIMIT } from "../../../bundle/bundleReviewSummary.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { escapeMarkdown, withoutDevUser, withoutIssueReferences } from "../../../bundle/markdownText.js";
import type { ParameterFlow } from "../../../bundle/parameterFlows.js";
import { jobReviewReport, type ReviewReportContext } from "../../../bundle/reviewReport.js";
import { buildPipelineView, pipelineReviewSummary } from "../../../webview/lib/pipelineView.js";

/** The Copy review problems found by the stress test in #1040. */
const context: ReviewReportContext = {
  bundleRoot: "/repo",
  targetLabel: "dev",
  structuralPreview: false,
  extensionVersion: "0.0.0",
  checkedAt: new Date("2026-12-11T10:00:00Z"),
};
const ROOT = path.resolve("src/test/fixtures/copy-review-markdown");
// Recorded CLI output (see the fixture's README): the structural preview, and `-t dev`.
const preview = () => JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
const dev = () => JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.dev.json"), "utf8")) as ParsedBundleConfig;

describe("escaping (#1040)", () => {
  // Checked with GitHub POST /markdown (gfm) on 2026-12-11: `\~` stays a tilde, and a
  // zero-width space after `#` stops the issue link that a backslash doesn't.
  test("tildes never strike text through", () => {
    expect(escapeMarkdown("~~gone~~ ~one~")).toBe("\\~\\~gone\\~\\~ \\~one\\~");
  });

  test("#12 never links to an issue, and a # before a letter stays as written", () => {
    expect(withoutIssueReferences("#12 (#3) a #45")).toBe("#​12 (#​3) a #​45");
    // GitHub links these two when the user or the repository exists.
    expect(withoutIssueReferences("run#12 a/b#3 #main")).toBe("run#\u200b12 a/b#\u200b3 #main");
    expect(escapeMarkdown("Batch #7")).toBe("Batch #​7");
  });

  test("the development prefix hides the user name, and only that", () => {
    expect(withoutDevUser("[dev jane_doe] nightly")).toBe("[development] nightly");
    expect(withoutDevUser("[prod] nightly [dev]")).toBe("[prod] nightly [dev]");
  });

  test("the development prefix is found in linear time", () => {
    // The first pattern took about 3 seconds here; CodeQL flagged it as polynomial.
    const start = Date.now();
    withoutDevUser("[dev ".repeat(40_000));
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe("a pipeline's copied review (#1040)", () => {
  test("says what is wrong, and hides the development user name", async () => {
    const parsed = dev();
    expect(parsed.resources?.pipelines?.silver).toMatchObject({ name: "[dev jane_doe] Silver" });
    const graph = await extractBundleGraph(parsed, ROOT);
    const view = buildPipelineView(graph, parsed, "silver", [
      { id: "1", severity: "error", kind: "k", title: "Pipeline source file not found", detail: "./src/missing.py", resourceId: "resources.pipelines.silver", file: path.join(ROOT, "databricks.yml"), line: 36 },
      { id: "2", severity: "warning", kind: "k", title: "Unknown or deprecated field", detail: "bogus_field", resourceId: "resources.pipelines.silver" },
    ])!;
    const text = pipelineReviewSummary(view, { bundleName: "b", targetLabel: "dev", bundleRoot: ROOT });
    expect(text).toContain("- **Error** · Pipeline source file not found: ./src/missing.py (databricks.yml:36)");
    expect(text).toContain("- **Warning** · Unknown or deprecated field: bogus\\_field");
    expect(text).toContain("Pipeline: \\[development\\] Silver");
    expect(text).toContain("- \\[development\\] Daily (task refresh)");
    expect(text).not.toContain("jane");
  });
});

describe("a job's copied review (#1040)", () => {
  test("the full report and the summary hide the development user name", async () => {
    const parsed = dev();
    expect(parsed.resources?.jobs?.daily).toMatchObject({ name: "[dev jane_doe] Daily" });
    const graph = await extractBundleGraph(parsed, ROOT);
    const jobNode = graph.nodes.find((node) => node.nodeType === "job")!;
    const report = jobReviewReport(parsed, graph, "daily", [], { ...context, bundleRoot: ROOT });
    expect(report).toContain("## Databricks Bundle Review: \\[development\\] Daily");
    expect(report).not.toContain("jane");
    const summary = buildBundleReviewSummary({
      parsedBundle: parsed, graph, jobNode, targetLabel: "dev", headerPanelItems: { issues: [] }, parameterFlows: [],
    });
    expect(summary).toContain("Job: \\[development\\] Daily");
    expect(summary).not.toContain("jane");
  });

  test("the summary says how many findings a comment hides (#760)", () => {
    const summary = (ignoredCount?: number) =>
      buildBundleReviewSummary({ targetLabel: "dev", headerPanelItems: { issues: [] }, ignoredCount });
    expect(summary(2)).toContain("- No issues detected in this job.\n- 2 ignored by a `dabi-ignore` comment.\n");
    expect(summary()).not.toContain("ignored");
  });

  test("a summary from a graph that is out of date says so first", () => {
    const summary = (outOfDate?: "gone") => buildBundleReviewSummary({ targetLabel: "dev", headerPanelItems: { issues: [] }, outOfDate });
    expect(summary("gone")).toMatch(/^## Databricks Bundle Review\n\n\*\*Out of date:\*\* its databricks\.yml was moved or deleted\. This is the last version that could be checked\.\n\nBundle: /);
    expect(summary()).toMatch(/^## Databricks Bundle Review\n\nBundle: /);
  });

  test("the summary lists at most REVIEW_SUMMARY_FLOW_LIMIT parameter flows, then how many more", () => {
    const flows: ParameterFlow[] = Array.from({ length: 2_400 }, (_, i) => ({
      name: `param_${i}`, taskName: "t", segments: [{ label: "JOB" }, { label: "NOTEBOOK" }],
    }) as ParameterFlow);
    const summary = buildBundleReviewSummary({ parsedBundle: { bundle: { name: "b" } }, targetLabel: "dev", headerPanelItems: { issues: [] }, parameterFlows: flows });
    expect(summary.split("\n").filter((line) => line.startsWith("- `param_"))).toHaveLength(REVIEW_SUMMARY_FLOW_LIMIT);
    expect(summary).toContain(`- ...and ${2_400 - REVIEW_SUMMARY_FLOW_LIMIT} more.`);
    expect(summary.length).toBeLessThan(65_536);
  });
});

describe("the bundle report (#1040)", () => {
  const report = async (issues: Parameters<typeof bundleReviewReport>[2] = []) => {
    const parsed = preview();
    return bundleReviewReport(parsed, await extractBundleGraph(parsed, ROOT), issues, { ...context, bundleRoot: ROOT, structuralPreview: true });
  };

  test("the Starts column is escaped once", async () => {
    const row = (await report()).split("\n").find((line) => line.startsWith("| daily |"))!;
    expect(row).toContain("| Every day at 02:00 (America/New\\_York), cron 0 0 2 \\* \\* ? |");
  });

  test("a folded table's line has no Markdown escapes, and counts resources by the right word", async () => {
    const markdown = await report();
    expect(markdown).toContain("#### Other resources: registered\\_models (1)");
    expect(markdown).toContain("<summary>1 resource with no reported problems</summary>");
    expect(markdown).toContain("<summary>2 resources with no reported problems</summary>");
    expect(markdown).toContain("<summary>1 job with no reported problems</summary>");
    expect(markdown).not.toMatch(/<summary>[^<]*\\/);
  });

  test("one error or warning is singular", async () => {
    const markdown = await report([{ id: "1", kind: "missing_file", severity: "warning", title: "W", resourceId: "resources.jobs.daily" }]);
    expect(markdown).toContain("**0 errors, 1 warning**, 5 resources");
  });
});
