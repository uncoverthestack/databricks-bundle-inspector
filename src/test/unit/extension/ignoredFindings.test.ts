import { describe, expect, test } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BundleGraph, ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { applyIgnoreComments, canBeIgnored, type IgnoreContext } from "../../../bundle/ignoredFindings.js";
import { inspectorFindings, inspectorFindingsAt } from "../../../bundle/inspectBundle.js";
import type { InspectorIssue, InspectorIssueKind } from "../../../bundle/issues.js";

const bundleRoot = path.resolve("src/test/fixtures/ignore-comments");
const recorded = () => JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
const at = (issues: readonly InspectorIssue[]) =>
  issues.map((issue) => `${path.relative(bundleRoot, issue.file ?? "").split(path.sep).join("/")}:${issue.line} ${issue.kind}`).sort();

describe("a bundle with ignore comments (#760)", () => {
  test("hides the lines they cover, in YAML, Python, Jupyter and SQL, and nothing else", async () => {
    const { issues, ignored } = await inspectorFindings({ ok: true, data: recorded() }, bundleRoot);
    expect(at(ignored)).toEqual([
      "resources/orders.job.yml:12 missing_file",
      "resources/orders.job.yml:9 missing_file",
      "src/read_jupyter.ipynb:10 widget_not_set",
      "src/read_widgets.py:3 widget_not_set",
      "src/totals.sql:4 sql_parameter_not_set",
    ]);
    expect(at(issues)).toEqual([
      // What wasn't checked stays: hidden, the file would look checked.
      "resources/by_variable.job.yml:9 path_not_checked",
      "resources/orders.job.yml:15 missing_file",
      "resources/orders.job.yml:27 unused_ignore_comment",
      "src/read_jupyter.ipynb:11 widget_not_set",
      "src/read_widgets.py:7 widget_not_set",
      "src/totals.sql:5 sql_parameter_not_set",
    ]);
  });

  test("near miss (unused_ignore_comment): with a real target no comment is called unneeded, as another target may need it", async () => {
    const { issues, ignored } = await inspectorFindingsAt({ ok: true, data: recorded() }, bundleRoot, recorded(), "prod");
    expect(issues.map((issue) => issue.kind)).not.toContain("unused_ignore_comment");
    expect(ignored).toHaveLength(5);
  });
});

describe("what a comment can hide", () => {
  const finding = (kind: InspectorIssueKind) => ({ kind, file: "/b/databricks.yml", line: 3 });

  test.each(["cli_diagnostic", "inspector_check_failed", "file_scan_failed", "path_not_checked", "parameters_not_checked", "check_incomplete"] as const)(
    "never %s",
    (kind) => {
      expect(canBeIgnored(finding(kind))).toBe(false);
    },
  );

  test("only a finding with a line", () => {
    expect(canBeIgnored(finding("missing_file"))).toBe(true);
    expect(canBeIgnored({ kind: "missing_file", file: "/b/databricks.yml" })).toBe(false);
    expect(canBeIgnored({ kind: "missing_file" })).toBe(false);
  });
});

describe("comments and findings in files written for the test", () => {
  async function apply(
    files: Record<string, string>,
    findings: Array<Partial<InspectorIssue> & { file: string }>,
    context: Partial<IgnoreContext> & { taskFile?: string } = {},
  ) {
    const root = mkdtempSync(path.join(os.tmpdir(), "dabi-ignore-"));
    try {
      for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
      const issues = findings.map((issue, index): InspectorIssue => ({
        id: `finding:${index}`, severity: "warning", kind: "missing_file", title: "t", ...issue, file: path.join(root, issue.file),
      }));
      const graph = {
        nodes: context.taskFile
          ? [
              { id: "t", kind: "task", nodeType: "task", displayName: "t", data: {}, parentId: "j" },
              { id: "j", kind: "job", nodeType: "job", displayName: "j", data: {}, sourceFile: path.join(root, "databricks.yml") },
              { id: "f", kind: "file", nodeType: "file", displayName: "f", location: "local", data: { exists: true, resolvedPath: path.join(root, context.taskFile) } },
            ]
          : [],
        edges: context.taskFile ? [{ id: "e", source: "t", target: "f", kind: "references" }] : [],
      } as unknown as BundleGraph;
      const { taskFile: _taskFile, ...rest } = context;
      const result = await applyIgnoreComments(issues, { bundleRoot: root, graph, bundle: {}, ...rest });
      return { kept: result.issues.map((issue) => `${issue.kind}:${issue.line}`), ignored: result.ignored.map((issue) => `${issue.kind}:${issue.line}`) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const UNUSED = { kept: ["unused_ignore_comment:1"], ignored: [] };
  const NOTHING = { kept: [], ignored: [] };

  test("a comment hides every finding on its line, errors too", async () => {
    const both = [{ file: "databricks.yml", line: 2 }, { file: "databricks.yml", line: 2, severity: "error" as const, kind: "unknown_task_dependency" as const }];
    expect(await apply({ "databricks.yml": "# dabi-ignore\na: 1\n" }, both)).toEqual({ kept: [], ignored: ["missing_file:2", "unknown_task_dependency:2"] });
  });

  test("a finding with no line stays, even with a comment on the first line", async () => {
    expect((await apply({ "databricks.yml": "a: 1 # dabi-ignore\n" }, [{ file: "databricks.yml" }])).ignored).toEqual([]);
  });

  test("a comment on the CLI's own message hides nothing, and isn't called unneeded", async () => {
    expect(await apply({ "databricks.yml": "# dabi-ignore\na: 1\n" }, [{ file: "databricks.yml", line: 2, kind: "cli_diagnostic" }])).toEqual({
      kept: ["cli_diagnostic:2"], ignored: [],
    });
  });

  test("a module that isn't uploaded: ignored where it is listed, it doesn't come back at its next import", async () => {
    const findings = [1, 2].map((n) => ({ id: `import-not-uploaded:${n}`, file: `${n}.py`, line: 1, title: "helpers isn't uploaded" }));
    const first = { "1.py": "import helpers  # dabi-ignore\n", "2.py": "import helpers\n" };
    expect((await apply(first, findings)).ignored).toHaveLength(2);
    // Only the second import is marked: the first still says it.
    const second = { "1.py": "import helpers\n", "2.py": "import helpers  # dabi-ignore\n" };
    expect((await apply(second, findings)).ignored).toHaveLength(1);
  });

  // Development mode in one target, a preset or a variable can take away the warning that another
  // target still has (#1445): what a target needs can't be listed, so it is never a warning.
  test("near miss (unused_ignore_comment): it is a note that says a target may still need the comment, and nothing stops on it", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "dabi-ignore-"));
    try {
      writeFileSync(path.join(root, "databricks.yml"), "# dabi-ignore\na: 1\n");
      const { issues } = await applyIgnoreComments([], { bundleRoot: root, graph: { nodes: [], edges: [] }, bundle: { targets: { dev: { mode: "development" }, prod: {} } } });
      expect(issues).toMatchObject([{ kind: "unused_ignore_comment", severity: "info", title: "Nothing to ignore here. A target may still need this comment." }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a comment that hides nothing is said, in the bundle's YAML and in a task's file", async () => {
    expect(await apply({ "databricks.yml": "# dabi-ignore\na: 1\n" }, [])).toEqual(UNUSED);
    expect(await apply({ "databricks.yml": "a: 1\n", "a.py": "# dabi-ignore\nx = 1\n" }, [], { taskFile: "a.py" })).toEqual(UNUSED);
  });

  test.each([
    ["a file no task runs", { "databricks.yml": "a: 1\n", "a.py": "# dabi-ignore\nx = 1\n" }, {}],
    ["a line that uses a variable", { "databricks.yml": "# dabi-ignore\na: ${var.x}\n" }, {}],
    ["the targets section", { "databricks.yml": "targets:\n  # dabi-ignore\n  dev: {}\nb: 1\n" }, {}],
    ["a target that brings its own resources", { "databricks.yml": "# dabi-ignore\na: 1\n" }, { bundle: { targets: { dev: { resources: {} } } } }],
    ["a picked target", { "databricks.yml": "# dabi-ignore\na: 1\n" }, { target: "dev" }],
  ])("near miss (unused_ignore_comment): not for %s", async (_name, files, context) => {
    expect(await apply(files as Record<string, string>, [], context as Partial<IgnoreContext>)).toEqual(NOTHING);
  });

  test("near miss (unused_ignore_comment): not when part of the task wasn't checked, in its file or its job's YAML", async () => {
    const files = { "databricks.yml": "# dabi-ignore\na: 1\nb: 1\n", "a.py": "# dabi-ignore\nx = 1\n" };
    const unchecked = { file: "databricks.yml", line: 3, kind: "parameters_not_checked" as const, taskId: "t" };
    expect(await apply(files, [unchecked], { taskFile: "a.py" })).toEqual({ kept: ["parameters_not_checked:3"], ignored: [] });
  });
});
