import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

// An alert step that names an alert file (#1175): the run fails until something has read that
// alert once, also when the alert is defined in the bundle too (live, CLI v1.33.0, 2026-12-24).
const ROOT = path.resolve(__dirname, "../../fixtures/alert-file-in-job");
const KIND = "alert_file_in_job";

async function notes(edit: (bundle: ParsedBundleConfig) => void = () => undefined, target?: string) {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, target ? "validated-bundle.dev.json" : "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  edit(bundle);
  const graph = await extractBundleGraph(bundle, ROOT, target ? { target } : {});
  return buildInspectorIssues(graph, bundle, [], ROOT, target).filter((issue) => issue.kind === KIND);
}
type Notes = Awaited<ReturnType<typeof notes>>;
const about = (issues: Notes, step: string) => issues.find((issue) => issue.taskName === step);
/** The line each note points at, as it is written in job.yml. */
const lines = (issues: Notes) => issues.map((issue) => `${issue.taskName} | ${readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!.trim()}`).sort();

const NAMED_AS_FILES = [
  "also_defined | workspace_path: ../src/stock.dbalert.json",
  "file_only | workspace_path: ../src/sales.dbalert.json",
  "loop | workspace_path: ../src/in_loop.dbalert.json",
  "same_name_as_the_job | workspace_path: ../src/nightly.dbalert.json",
];

describe("a job step that names an alert file", () => {
  test("gets a note at its workspace_path, in a for_each task too", async () => {
    const found = await notes();
    expect(lines(found)).toEqual(NAMED_AS_FILES);
    expect(new Set(found.map((issue) => issue.severity))).toEqual(new Set(["info"]));
  });

  test("the note says what goes wrong first, then gives the lines to write", async () => {
    const note = about(await notes(), "loop")!;
    expect(note.title).toBe('This task may fail: the job may not find "in_loop.dbalert.json".');
    expect(note.fixHint).toBe(
      'Add an alert "in_loop" under resources.alerts in this file, with display_name, warehouse_id and file_path: ../src/in_loop.dbalert.json. ' +
        "Then set alert_id: ${resources.alerts.in_loop.id} on this task, in place of workspace_path.",
    );
  });

  test("an alert the bundle already makes from that file only needs its ID", async () => {
    const note = about(await notes(), "also_defined")!;
    expect(note.title).toBe('This task may fail: the job may not find "stock.dbalert.json".');
    expect(note.fixHint).toBe("Set alert_id: ${resources.alerts.stock.id} on this task, in place of workspace_path.");
  });

  test("the suggested key is one no other resource uses", async () => {
    const found = await notes();
    // An alert called sales is made from another file, and the job is called nightly.
    expect(about(found, "file_only")!.fixHint).toContain('Add an alert "sales_alert"');
    expect(about(found, "same_name_as_the_job")!.fixHint).toContain('Add an alert "nightly_alert"');
    // Also not one that only a target adds.
    const taken = await notes((bundle) => {
      bundle.targets = { prod: { resources: { jobs: { in_loop: {}, in_loop_alert: {} } } } } as NonNullable<ParsedBundleConfig["targets"]>;
    });
    expect(about(taken, "loop")!.fixHint).toContain('Add an alert "in_loop_alert_2"');
  });

  test("near miss (alert_file_in_job): an ID, a workspace path, a missing file, a job with a git_source and an unknown path get no note", async () => {
    const steps = (await notes()).map((issue) => issue.taskName);
    for (const quiet of ["by_id", "elsewhere", "missing", "git_step", "by_variable", "by_upload_path"]) expect(steps).not.toContain(quiet);
  });

  test("with a target picked the same steps get it, and the paths it fills in", async () => {
    const found = await notes(undefined, "dev");
    expect(lines(found)).toEqual(
      [...NAMED_AS_FILES, "by_variable | workspace_path: ${var.alert_file}", "by_upload_path | workspace_path: ${workspace.file_path}/src/by_upload.dbalert.json"].sort(),
    );
    expect(about(found, "also_defined")!.fixHint).toBe("Set alert_id: ${resources.alerts.stock.id} on this task, in place of workspace_path.");
    expect(about(found, "file_only")!.fixHint).toContain("file_path: ../src/sales.dbalert.json.");
  });
});
