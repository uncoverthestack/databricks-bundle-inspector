import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import * as vscode from "vscode";
import path from "node:path";
import * as inspector from "../../../bundle/inspectBundle.js";
import * as issues from "../../../bundle/issues.js";
import type * as validation from "../../../bundle/validateBundle.js";
import { bundleProblems, folderProblemCount, forgetBundleDiagnostics, updateBundleDiagnostics } from "../../../extension/diagnostics.js";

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
