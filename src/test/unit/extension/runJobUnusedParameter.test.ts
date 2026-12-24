import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";

// Live, CLI v1.33.0, serverless, 2026-12-24, two runs each (probe unused_parameter_run_job):
// `colour: red` and `Color: red` leave the child's `color` at its default, and a key the child
// reads without declaring it arrives. Every run of the caller deploys and starts.
const ROOT = path.resolve("src/test/fixtures/run-job-unused-parameter");
const recorded = () => JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

async function notes(bundle: ParsedBundleConfig): Promise<InspectorIssue[]> {
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  return buildInspectorIssues(graph, bundle, [], ROOT)
    .filter((issue) => issue.kind === "unused_parameter" && issue.taskId?.startsWith("resources.jobs.caller."));
}

describe("unused_parameter on a Run Job task (#640)", () => {
  let found: InspectorIssue[];
  beforeAll(async () => {
    found = await notes(recorded());
  });

  test("a key the called job neither declares nor reads gets a note, on its own line", () => {
    expect(found.map((issue) => {
      const at = readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!.trim();
      return `${issue.taskName} | ${issue.severity} | ${at} | ${issue.title}`;
    })).toEqual([
      'typo | info | colour: red | Parameter "colour" may not be used: job "child" doesn\'t declare or read it. Did you mean "color"?',
      'letter_case | info | Color: red | Parameter "Color" may not be used: job "child" doesn\'t declare or read it. Did you mean "color"?',
      'leftover | info | owner: data | Parameter "owner" may not be used: job "child" doesn\'t declare or read it.',
      'in_loop | info | modes: fast | Parameter "modes" may not be used: job "child_default" doesn\'t declare or read it. Did you mean "mode"?',
    ]);
  });

  test("near miss (unused_parameter): a key the called job declares, reads or gives a default gets no note", () => {
    const tasks = found.map((issue) => issue.taskName);
    for (const task of ["declared", "read_not_declared", "has_default", "read_in_helper", "read_in_run"]) expect(tasks).not.toContain(task);
  });

  test("near miss (unused_parameter): nothing is said when what the called job reads can't be known", () => {
    const tasks = found.map((issue) => issue.taskName);
    for (const task of ["dynamic", "unfollowed", "script", "loop", "git", "in_target", "reference", "outside"]) expect(tasks).not.toContain(task);
  });

  test("with a target picked, the target's own parameter counts", async () => {
    const resolved = recorded();
    delete (resolved as { targets?: unknown }).targets;
    const job = resolved.resources!.jobs!.child_in_target as Record<string, unknown>;
    const without = await notes(resolved);
    expect(without.map((issue) => issue.taskName)).toContain("in_target");
    job.parameters = [{ name: "extra", default: "y" }];
    expect((await notes(resolved)).map((issue) => issue.taskName)).not.toContain("in_target");
  });

  test("parameters that come from a variable are unknown, so nothing is said", async () => {
    const bundle = recorded();
    (bundle.resources!.jobs!.child as Record<string, unknown>).parameters = "${var.parameters}";
    expect((await notes(bundle)).map((issue) => issue.taskName)).toEqual(["in_loop"]);
    (bundle.resources!.jobs!.child as Record<string, unknown>).parameters = [{ name: "${var.name}", default: "x" }];
    expect((await notes(bundle)).map((issue) => issue.taskName)).toEqual(["in_loop"]);
  });
});
