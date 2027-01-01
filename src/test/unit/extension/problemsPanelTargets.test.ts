import { afterEach, describe, expect, jest, test } from "@jest/globals";
import * as vscode from "vscode";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { inspectorFindings } from "../../../bundle/inspectBundle.js";
import type { InspectorIssue } from "../../../bundle/issues.js";
import { completeCheckFindings, forgetBundleDiagnostics, updateBundleDiagnostics } from "../../../extension/diagnostics.js";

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

const root = path.resolve("src/test/fixtures/target-supplied");
const shown = new Map<string, vscode.Diagnostic[]>();
const collection = {
  set: (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => shown.set(uri.fsPath, diagnostics),
  delete: (uri: vscode.Uri) => shown.delete(uri.fsPath),
  get: (uri: vscode.Uri) => shown.get(uri.fsPath),
} as unknown as vscode.DiagnosticCollection;
const ids = (issues: readonly InspectorIssue[] | undefined) => issues?.map(({ id }) => id).sort();

afterEach(() => {
  forgetBundleDiagnostics(root, collection);
  shown.clear();
});

/** What the panel and the command-line tool find in the same bundle. */
async function bothFind(section: object = {}) {
  const data = { ...JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")), ...section } as ParsedBundleConfig;
  await updateBundleDiagnostics({ ok: true, data }, root, collection);
  const panel = completeCheckFindings(root);
  return { panel, commandLine: (await inspectorFindings({ ok: true, data }, root)).issues };
}

describe("the Problems panel lists what the command-line tool lists", () => {
  test("nothing about what every target adds to a job", async () => {
    const { panel, commandLine } = await bothFind();
    expect(ids(panel)).toEqual(ids(commandLine));
    expect(panel?.some(({ kind }) => kind === "unknown_job_parameter")).toBe(true);
    // A note, as elsewhere: a parameter the notebook doesn't read.
    expect(panel?.filter(({ kind, taskId }) => kind !== "unused_parameter" && taskId?.startsWith("resources.jobs.ok_"))).toEqual([]);
    expect([...shown.values()].flat().map(({ message }) => message).join("\n")).not.toContain('Environment "packages" may not exist');
  });

  test("one note per job for names that Python mutators may add", async () => {
    const { panel, commandLine } = await bothFind({ targets: { dev: {}, prod: {} }, python: { mutators: ["mutators:add"] } });
    expect(ids(panel)).toEqual(ids(commandLine));
    expect(panel?.some(({ kind }) => kind === "check_incomplete")).toBe(true);
    expect(panel?.some(({ kind }) => kind === "unknown_job_parameter")).toBe(false);
  });
});
