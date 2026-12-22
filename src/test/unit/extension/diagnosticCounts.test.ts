import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import * as vscode from "vscode";
import path from "node:path";
import * as inspector from "../../../bundle/inspectBundle.js";
import * as issues from "../../../bundle/issues.js";
import type * as validation from "../../../bundle/validateBundle.js";
import { splitNotes } from "../../../bundle/issueSeverity.js";
import { isNotChecked } from "../../../bundle/notCheckedFindings.js";
import { bundleNotChecked, bundleProblemCount, bundleProblems, folderProblemCount, forgetBundleDiagnostics, updateBundleDiagnostics } from "../../../extension/diagnostics.js";

jest.mock("vscode", () => ({
  ...jest.requireActual<Record<string, unknown>>("../../__mocks__/vscode.ts"),
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Range: class {
    start: { line: number; character: number; compareTo: (other: { line: number }) => number };
    end: { line: number; character: number };
    constructor(line: number, character: number, endLine: number, endCharacter: number) {
      this.start = { line, character, compareTo: (other) => line - other.line };
      this.end = { line: endLine, character: endCharacter };
    }
  },
  Diagnostic: class {
    constructor(public range: unknown, public message: string, public severity: number) {}
  },
}));

const root = path.resolve(path.sep, "test", "counts-bundle");
const file = path.join(root, "databricks.yml");
const shown = new Map<string, vscode.Diagnostic[]>();
const collection = {
  set: (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => shown.set(uri.fsPath, diagnostics),
  delete: (uri: vscode.Uri) => shown.delete(uri.fsPath),
  get: (uri: vscode.Uri) => shown.get(uri.fsPath),
} as unknown as vscode.DiagnosticCollection;
const result: Extract<validation.BundleResult, { ok: true }> = { ok: true, data: { bundle: { name: "counts" }, include: [] } };
const finding = (severity: issues.InspectorIssue["severity"], line: number, withFile = true): issues.InspectorIssue => ({
  id: `${severity}-${line}`, kind: "missing_file", severity, title: `${severity} ${line}`, line, ...(withFile ? { file } : {}),
});
const check = async (found: issues.InspectorIssue[]) => {
  jest.spyOn(issues, "buildInspectorIssues").mockReturnValue(found);
  await updateBundleDiagnostics(result, root, collection, new Map());
};

beforeEach(() => {
  jest.spyOn(inspector, "checkedGraphOf").mockResolvedValue({ nodes: [], edges: [] });
});
afterEach(() => {
  forgetBundleDiagnostics(root, collection);
  shown.clear();
  jest.restoreAllMocks();
});

describe("what a bundle's check found, by level (#957)", () => {
  test("lists problems by default and notes when asked, each without the other", async () => {
    await check([finding("info", 5), finding("warning", 3), finding("info", 2), finding("error", 9)]);
    expect(bundleProblems(root).inFiles.map((p) => p.message)).toEqual(["warning 3", "error 9"]);
    expect(bundleProblems(root, "notes").inFiles.map((p) => p.message)).toEqual(["info 2", "info 5"]);
  });

  test("counts findings with no file per level", async () => {
    await check([finding("info", 1, false), finding("info", 2, false), finding("warning", 3, false)]);
    expect(bundleProblems(root)).toEqual({ inFiles: [], graphOnly: 1 });
    expect(bundleProblems(root, "notes")).toEqual({ inFiles: [], graphOnly: 2 });
  });

  test("the folder count says how many of its problems are errors", async () => {
    await check([finding("error", 1), finding("warning", 2), finding("info", 3), finding("error", 4, false)]);
    expect(folderProblemCount([root], collection)).toEqual({ problems: 3, errors: 2, notes: 1, graphOnly: 1 });
  });
});

test("one mistake in a notebook three tasks use is one row and counts once (#935)", async () => {
  const typo = (task: string): issues.InspectorIssue => ({ ...finding("error", 2), id: `run-target:${task}`, kind: "run_target_not_found", title: "same words", taskId: task, taskName: task });
  await check([typo("a"), typo("b"), typo("c"), finding("warning", 5)]);
  expect(shown.get(file)?.map((diagnostic) => diagnostic.message)).toEqual(["same words", "warning 5"]);
  expect(bundleProblemCount(root)).toMatchObject({ problems: 2, errors: 1 });
});

describe("what wasn't checked is in no count and not in the Problems panel (#979)", () => {
  const notChecked = (kind: issues.InspectorIssue["kind"], line: number): issues.InspectorIssue => ({ ...finding("info", line), id: `${kind}-${line}`, kind });
  const codes = ["path_not_checked", "environments_not_checked", "parameters_not_checked", "check_incomplete", "unknown_task_type"] as const;

  test("each of the five codes has no row, and the bundle says how many weren't checked", async () => {
    await check([...codes.map((kind, index) => notChecked(kind, index + 1)), finding("warning", 9), finding("info", 10)]);
    expect(shown.get(file)?.map((diagnostic) => diagnostic.message)).toEqual(["warning 9", "info 10"]);
    expect(bundleProblemCount(root)).toMatchObject({ problems: 1, notes: 1, graphOnly: 0, notChecked: { pickTarget: 2, other: 3 } });
    expect(bundleProblems(root, "notes").inFiles).toHaveLength(1);
  });

  test("one with no file is not counted as a graph-only note", async () => {
    const { file: _file, ...noFile } = notChecked("check_incomplete", 1);
    await check([noFile]);
    expect(bundleProblemCount(root)).toMatchObject({ problems: 0, notes: 0, graphOnly: 0, notChecked: { pickTarget: 0, other: 1 } });
  });

  test("a job only a target writes counts as one a target would check", async () => {
    jest.spyOn(inspector, "checkedGraphOf").mockResolvedValue({ nodes: [], edges: [], targetOnlyJobs: [{ jobKey: "nightly", targets: ["prod"] }] });
    await check([]);
    expect(bundleNotChecked(root)).toEqual({ pickTarget: 1, other: 0 });
    expect(folderProblemCount([root], collection).notChecked).toEqual({ pickTarget: 1, other: 0 });
  });

  test("a fully read bundle has none, and a later clean check clears an earlier one", async () => {
    await check([notChecked("path_not_checked", 1)]);
    expect(bundleNotChecked(root)).toEqual({ pickTarget: 1, other: 0 });
    await check([finding("warning", 2)]);
    expect(bundleNotChecked(root)).toBeUndefined();
  });
});

describe("the status bar counts notes as the graph does (#1025)", () => {
  // What the graph's header counts: every finding but what wasn't checked, split by isNote.
  const graphCounts = (found: issues.InspectorIssue[]) => {
    const { issues: problems, notes } = splitNotes(found.filter((issue) => !isNotChecked(issue)));
    return { problems: problems.length, notes: notes.length };
  };

  test("every level, in a file or not, gives the same issue and note counts in both", async () => {
    const found = [
      finding("error", 1), finding("warning", 2), finding("info", 3),
      finding("error", 4, false), finding("warning", 5, false), finding("info", 6, false),
      { ...finding("info", 7), id: "unchecked", kind: "path_not_checked" as const },
    ];
    await check(found);
    expect(graphCounts(found)).toEqual({ problems: 4, notes: 2 });
    expect(bundleProblemCount(root)).toMatchObject(graphCounts(found));
    expect(folderProblemCount([root], collection)).toMatchObject(graphCounts(found));
  });

  test("a level neither knows is a warning in both, not a note in one and an issue in the other", async () => {
    const odd = { ...finding("info", 1), severity: "hint" } as unknown as issues.InspectorIssue;
    const oddNoFile = { ...finding("info", 2, false), severity: undefined } as unknown as issues.InspectorIssue;
    await check([odd, oddNoFile]);
    expect(graphCounts([odd, oddNoFile])).toEqual({ problems: 2, notes: 0 });
    expect(bundleProblemCount(root)).toMatchObject({ problems: 2, notes: 0 });
    expect(shown.get(file)?.map((diagnostic) => diagnostic.severity)).toEqual([vscode.DiagnosticSeverity.Warning]);
  });

  test("a failed check: a CLI recommendation with no file is a note, its error and warning are problems", async () => {
    await updateBundleDiagnostics({ ok: false, error: {
      bundleDir: root, bundleName: "counts", error: "Failed to validate Databricks bundle.", errorCode: "VALIDATION_FAILED",
      diagnostics: [
        { severity: "error", message: "broken" },
        { severity: "warning", message: "odd" },
        { severity: "info", message: "consider this" },
      ],
    } }, root, collection, new Map());
    expect(bundleProblemCount(root)).toMatchObject({ problems: 2, errors: 1, notes: 1, graphOnly: 3 });
    expect(bundleProblems(root, "notes").graphOnly).toBe(1);
  });
});
