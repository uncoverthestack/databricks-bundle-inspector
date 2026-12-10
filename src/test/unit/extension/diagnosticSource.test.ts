import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import * as vscode from "vscode";
import path from "node:path";
import * as inspector from "../../../bundle/inspectBundle.js";
import * as issues from "../../../bundle/issues.js";
import type * as validation from "../../../bundle/validateBundle.js";
import { CLI_SOURCE, INSPECTOR_SOURCE, forgetBundleDiagnostics, shownSource, updateBundleDiagnostics } from "../../../extension/diagnostics.js";

jest.mock("vscode", () => ({
  ...jest.requireActual<Record<string, unknown>>("../../__mocks__/vscode.ts"),
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Range: class {
    start: { line: number; character: number };
    end: { line: number; character: number };
    constructor(line: number, character: number, endLine: number, endCharacter: number) {
      this.start = { line, character }; this.end = { line: endLine, character: endCharacter };
    }
  },
  Diagnostic: class {
    constructor(public range: unknown, public message: string, public severity: number) {}
  },
}));

const alpha = path.resolve(path.sep, "test", "alpha");
const beta = path.resolve(path.sep, "test", "beta");
/** A file both bundles load, and one only alpha loads. */
const shared = path.resolve(path.sep, "test", "shared.yml");
const own = path.join(alpha, "databricks.yml");
const shown = new Map<string, vscode.Diagnostic[]>();
const collection = {
  set: (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => shown.set(uri.fsPath, diagnostics),
  delete: (uri: vscode.Uri) => shown.delete(uri.fsPath),
  get: (uri: vscode.Uri) => shown.get(uri.fsPath),
} as unknown as vscode.DiagnosticCollection;
const result = (name: string): Extract<validation.BundleResult, { ok: true }> => ({ ok: true, data: { bundle: { name }, include: [] } });
const finding = (file: string): issues.InspectorIssue => ({ id: file, kind: "missing_file", severity: "warning", title: "missing", file, line: 2 });
const sources = (file: string) => (shown.get(file) ?? []).map((d) => d.source);

beforeEach(() => {
  jest.spyOn(inspector, "checkedGraphOf").mockResolvedValue({ nodes: [], edges: [] });
  jest.spyOn(issues, "buildInspectorIssues").mockImplementation((_graph, data) =>
    data.bundle.name === "alpha" ? [finding(shared), finding(own)] : [finding(shared)]);
});
afterEach(() => {
  forgetBundleDiagnostics(alpha, collection);
  forgetBundleDiagnostics(beta, collection);
  shown.clear();
  jest.restoreAllMocks();
});

describe("the source after a finding in the Problems panel (#954)", () => {
  test("is short, and the Databricks CLI's own messages have a different one", () => {
    expect(INSPECTOR_SOURCE).toBe("Bundle Inspector");
    expect(CLI_SOURCE).toBe("Databricks CLI");
    expect(shownSource(INSPECTOR_SOURCE, ["alpha"], false)).toBe("Bundle Inspector");
    expect(shownSource(INSPECTOR_SOURCE, ["alpha", "beta"], true)).toBe("Bundle Inspector (alpha, beta)");
  });

  test("names no bundle while one bundle is checked", async () => {
    await updateBundleDiagnostics(result("alpha"), alpha, collection, new Map());
    expect(sources(own)).toEqual(["Bundle Inspector"]);
    expect(sources(shared)).toEqual(["Bundle Inspector"]);
  });

  test("names the bundles once a second one is checked, in files checked earlier too", async () => {
    await updateBundleDiagnostics(result("alpha"), alpha, collection, new Map());
    await updateBundleDiagnostics(result("beta"), beta, collection, new Map());
    expect(sources(own)).toEqual(["Bundle Inspector (alpha)"]);
    expect(sources(shared)).toEqual(["Bundle Inspector (alpha, beta)"]);
  });

  test("drops the names again when one bundle is left", async () => {
    await updateBundleDiagnostics(result("alpha"), alpha, collection, new Map());
    await updateBundleDiagnostics(result("beta"), beta, collection, new Map());
    forgetBundleDiagnostics(beta, collection);
    expect(sources(own)).toEqual(["Bundle Inspector"]);
    expect(sources(shared)).toEqual(["Bundle Inspector"]);
  });
});
