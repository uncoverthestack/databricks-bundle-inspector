import { afterEach, describe, expect, jest, test } from "@jest/globals";
import fs, { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipelineUploadCheck } from "../../../bundle/uploadChecks.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import type { BundleGraphNode, ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { findingFromIssue, type CheckReport } from "../../../cli/check.js";
import { formatJson, formatMarkdown, formatText } from "../../../cli/formats.js";
import { bundleReviewReport } from "../../../bundle/bundleReviewReport.js";

const root = fs.mkdtempSync(path.join(tmpdir(), "dbi-upload-coverage-"));
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

function pipeline(): BundleGraphNode {
  fs.mkdirSync(root, { recursive: true });
  return {
    id: "resources.pipelines.p", kind: "pipeline", nodeType: "resource", displayName: "p", data: {},
    pipelineLibraries: [{
      kind: "glob", path: "./src/**", yamlPath: "libraries[0].glob.include",
      resolvedPath: root, checked: true, exists: true,
      sourceFile: path.join(root, "databricks.yml"), sourceLine: 8, sourceColumn: 12,
    }],
  };
}

function files(count: number) {
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(root, `${i}.sql`), "SELECT 1");
}

describe("upload check completeness", () => {
  test("near miss (check_incomplete): exactly 2,000 files can be checked", () => {
    const node = pipeline();
    files(2000);
    expect(pipelineUploadCheck(node, node.pipelineLibraries![0]!, () => undefined, root)).toEqual({ value: undefined, limitations: [] });
  });

  test("over the limit is explicitly incomplete, even when every visited file is excluded", () => {
    const node = pipeline();
    files(2001);
    const result = pipelineUploadCheck(node, node.pipelineLibraries![0]!, () => ({ rule: "sync_exclude" }), root);
    expect(result.value).toBeUndefined();
    expect(result.limitations).toEqual([{ reason: "file_limit", file: root, detail: "The upload checks stop after 2,000 files." }]);
  });

  test("an unreadable child does not establish that every file is excluded", () => {
    const node = pipeline();
    fs.mkdirSync(path.join(root, "denied"));
    fs.writeFileSync(path.join(root, "ok.sql"), "SELECT 1");
    const read = fs.readdirSync;
    jest.spyOn(fs, "readdirSync").mockImplementation(((folder: fs.PathLike, options: unknown) => {
      if (String(folder) === path.join(root, "denied")) throw new Error("private exception details");
      return read(folder, options as never);
    }) as typeof fs.readdirSync);
    const result = pipelineUploadCheck(node, node.pipelineLibraries![0]!, () => ({ rule: "sync_exclude" }), root);
    expect(result.value).toBeUndefined();
    expect(result.limitations).toEqual([{ reason: "unreadable_directory", file: path.join(root, "denied"), detail: "The folder could not be read." }]);
    expect(JSON.stringify(result)).not.toContain("private exception");
  });

  test("a limitation becomes a located editor finding and survives every report format", () => {
    const node = pipeline();
    files(2001);
    const config = JSON.parse(readFileSync("src/test/fixtures/sql-parameter-names/validated-bundle.json", "utf8")) as ParsedBundleConfig;
    const issues = buildInspectorIssues({ nodes: [node], edges: [] }, config, [], root).filter(issue => issue.kind === "check_incomplete");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "info", resourceId: node.id, file: path.join(root, "databricks.yml"), line: 8, column: 12 });
    const report: CheckReport = {
      version: "test", databricksCli: { path: "databricks", version: "v1.30.0" },
      bundles: [{ path: ".", validated: true, findings: issues.map(issue => findingFromIssue(issue, root, "test")), notChecked: [] }],
    };
    for (const output of [formatJson(report, "error"), formatText(report, false), formatMarkdown(report)]) {
      expect(output).toContain("check_incomplete");
      expect(output).toContain("2,000 files");
      expect(output).not.toContain("no problems");
    }
    // Full reviews deliberately omit ordinary informational findings from their problem
    // list. Coverage notes must still survive in the protected Not checked section.
    const review = bundleReviewReport(config, { nodes: [node], edges: [] }, issues, {
      extensionVersion: "test", targetLabel: "structural preview", structuralPreview: true,
      checkedAt: new Date("2026-12-05T00:00:00Z"), bundleRoot: root,
    });
    expect(review.slice(review.indexOf("### Not checked"))).toContain("2,000 files");
    // Rechecking is deterministic and does not accumulate mutable graph state.
    expect(buildInspectorIssues({ nodes: [node], edges: [] }, config, [], root).filter(issue => issue.kind === "check_incomplete")).toEqual(issues);
  });
});
