import { describe, expect, test } from "@jest/globals";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { inspectorFindings, inspectorFindingsAt } from "../../../bundle/inspectBundle.js";

const ROOT = path.resolve("src/test/fixtures/target-supplied");
// What the CLI prints for the structural preview.
const recorded = () => JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

async function findings(edit: (config: ParsedBundleConfig) => void = () => undefined, root = ROOT): Promise<string[]> {
  const data = recorded();
  edit(data);
  const { issues } = await inspectorFindings({ ok: true, data }, root);
  return issues
    // Neither notebook reads the parameters it is passed in these small jobs, which has its own note.
    .filter(({ kind }) => kind !== "unused_parameter")
    .map(({ kind, taskId }) => `${taskId?.replace(/^resources\.jobs\./, "")} ${kind}`)
    .sort();
}

describe("what targets add to a job, with no target picked (#1291)", () => {
  test("isn't reported as missing when every target adds it, and still is when one of them doesn't", async () => {
    expect(await findings()).toEqual([
      // Both targets set `day`, and neither sets `rows`.
      "half_supplied.tasks.load widget_not_set",
      // dev leaves this job as it is written.
      "not_in_dev.tasks.load unknown_job_parameter",
      // dev changes the job, but not this.
      "only_in_prod.tasks.load unknown_job_parameter",
      // Both targets only change its tags.
      "unrelated.tasks.moved missing_file",
    ]);
  });

  test("each kind of finding is there when no target adds anything", async () => {
    const without = await findings((config) => { config.targets = { dev: {}, prod: {} } as unknown as NonNullable<ParsedBundleConfig["targets"]>; });
    expect(without.filter((finding) => finding.startsWith("ok_"))).toEqual([
      "ok_order_supplied.tasks.load task_value_not_upstream",
      "ok_supplied.tasks.load unknown_job_parameter",
      "ok_supplied.tasks.load unknown_task_reference",
      "ok_supplied.tasks.load widget_not_set",
      "ok_supplied.tasks.moved missing_file",
      "ok_supplied.tasks.query sql_parameter_not_set",
      "ok_supplied.tasks.query unknown_task_dependency",
      "ok_supplied.tasks.script unknown_environment_key",
    ]);
  });

  test("every finding stays when the bundle's files can't be read again", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "dbi-supplied-"));
    try {
      cpSync(path.join(ROOT, "src"), path.join(root, "src"), { recursive: true });
      expect((await findings(undefined, root)).filter((finding) => finding.startsWith("ok_"))).toHaveLength(8);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a picked target is checked as before", async () => {
    const data = recorded();
    const { issues } = await inspectorFindingsAt({ ok: true, data }, ROOT, data, "dev");
    expect(issues.some(({ taskId, kind }) => taskId === "resources.jobs.ok_supplied.tasks.load" && kind === "unknown_job_parameter")).toBe(true);
  });
});
