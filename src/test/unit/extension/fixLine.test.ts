import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import * as vscode from "vscode";
import path from "node:path";
import * as inspector from "../../../bundle/inspectBundle.js";
import * as issues from "../../../bundle/issues.js";
import type * as validation from "../../../bundle/validateBundle.js";
import { GENERIC_FIX_HINT, messageWithFix } from "../../../bundle/issueMessage.js";
import { bundleProblems, forgetBundleDiagnostics, updateBundleDiagnostics } from "../../../extension/diagnostics.js";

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

const one = path.resolve(path.sep, "test", "one");
const two = path.resolve(path.sep, "test", "two");
const shared = path.resolve(path.sep, "test", "shared.yml");
const shown = new Map<string, vscode.Diagnostic[]>();
const collection = {
  set: (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => shown.set(uri.fsPath, diagnostics),
  delete: (uri: vscode.Uri) => shown.delete(uri.fsPath),
  get: (uri: vscode.Uri) => shown.get(uri.fsPath),
} as unknown as vscode.DiagnosticCollection;
const result: Extract<validation.BundleResult, { ok: true }> = { ok: true, data: { bundle: { name: "b" }, include: [] } };
const finding = (fixHint?: string, title = 'Job parameter "evn" may not exist.'): issues.InspectorIssue => ({
  id: "1", kind: "unknown_job_parameter", severity: "error", title, file: shared, line: 4, taskName: "load", ...(fixHint ? { fixHint } : {}),
});
const check = async (root: string, found: issues.InspectorIssue[], cliIssues: validation.BundleDiagnostic[] = []) => {
  jest.spyOn(issues, "buildInspectorIssues").mockReturnValue(found);
  const reported = cliIssues.length > 0 ? { issues: [{ code: "BUNDLE_DIAGNOSTICS", message: "warnings", diagnostics: cliIssues }] } : {};
  await updateBundleDiagnostics({ ...result, ...reported }, root, collection, new Map());
};
const messages = () => (shown.get(shared) ?? []).map((diagnostic) => diagnostic.message);

beforeEach(() => {
  jest.spyOn(inspector, "checkedGraphOf").mockResolvedValue({ nodes: [], edges: [] });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const root of [one, two]) forgetBundleDiagnostics(root, collection);
  shown.clear();
  jest.restoreAllMocks();
});

describe("the fix in the editor (#1189)", () => {
  test("is on a line of its own under the finding", async () => {
    await check(one, [finding("Add it to the job's parameters.")]);
    expect(messages()).toEqual(['Job parameter "evn" may not exist.\nFix: Add it to the job\'s parameters.']);
  });

  test("a finding without one, or with only the CLI's generic advice, stays one line", () => {
    expect(messageWithFix({ title: "t", detail: "d" })).toBe("t: d");
    expect(messageWithFix({ title: "t", fixHint: "  " })).toBe("t");
    expect(messageWithFix({ title: "t", fixHint: GENERIC_FIX_HINT })).toBe("t");
  });

  test("the sidebar's list of problems keeps to the finding, one line each", async () => {
    await check(one, [finding("Add it to the job's parameters.")]);
    expect(bundleProblems(one).inFiles).toEqual([expect.objectContaining({ message: 'Job parameter "evn" may not exist.', owner: "load" })]);
  });

  test("a finding two bundles share is listed once, though each would fix it with its own names", async () => {
    await check(one, [finding('Use one of "env".')]);
    await check(two, [finding('Use one of "region".')]);
    expect(messages()).toEqual(['Job parameter "evn" may not exist.\nFix: Use one of "env".']);
    // The other bundle's own copy, with its own fix, is what is left when the first one is gone.
    forgetBundleDiagnostics(one, collection);
    expect(messages()).toEqual(['Job parameter "evn" may not exist.\nFix: Use one of "region".']);
  });

  test("two different findings on one line stay two", async () => {
    await check(one, [finding("Add it."), finding("Add it.", 'Job parameter "rgn" may not exist.')]);
    expect(messages()).toHaveLength(2);
  });

  test("after a check that stopped part way, the old finding is marked once and still listed on one line", async () => {
    await check(one, [finding("Add it.")]);
    jest.spyOn(inspector, "checkedGraphOf").mockRejectedValue(new Error("failed"));
    await check(one, []);
    await check(one, []);
    expect(messages()).toEqual(['Out of date: Job parameter "evn" may not exist.\nFix: Add it.']);
    expect(bundleProblems(one).inFiles.map((problem) => problem.message)).toContain('Out of date: Job parameter "evn" may not exist.');
  });

  test("a CLI warning a stopped check still has replaces the old one, which had a fix line", async () => {
    const field: issues.InspectorIssue = {
      id: "f", kind: "unknown_or_deprecated_field", severity: "warning", title: "Unknown or deprecated field", detail: "bogus", file: shared, line: 4, column: 1, fixHint: "Remove the field.",
    };
    await check(one, [field]);
    expect(messages()).toEqual(["Unknown or deprecated field: bogus\nFix: Remove the field."]);
    jest.spyOn(inspector, "checkedGraphOf").mockRejectedValue(new Error("failed"));
    await check(one, [], [{ severity: "warning", message: "unknown field: bogus", path: path.relative(one, shared), line: 4, column: 1 }]);
    expect(messages()).toEqual(["unknown field: bogus"]);
  });
});
