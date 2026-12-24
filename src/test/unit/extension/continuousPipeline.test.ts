import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

// A job task that runs a continuous pipeline (#540): live, CLI v1.33.0, 2026-12-23. The fixture's
// JSON is what the CLI prints for the structural preview.
const bundleRoot = path.resolve(__dirname, "../../fixtures/continuous-pipeline");

async function findings(edit: (bundle: ParsedBundleConfig) => void = () => undefined, target?: string) {
  const bundle = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  edit(bundle);
  const graph = await extractBundleGraph(bundle, bundleRoot);
  return buildInspectorIssues(graph, bundle, [], bundleRoot, target).filter((issue) => issue.kind === "continuous_pipeline_in_job");
}

const names = (issues: Awaited<ReturnType<typeof findings>>) => issues.map((issue) => issue.taskName).sort();
/** A bundle's targets as the CLI prints them, replaced for one test. */
const withTargets = (targets: Record<string, unknown>) => (bundle: ParsedBundleConfig) => {
  bundle.targets = targets as NonNullable<ParsedBundleConfig["targets"]>;
};

describe("a job task that runs a continuous pipeline", () => {
  test("is a warning at the task's pipeline_id, with the targets it holds for", async () => {
    const issues = await findings();
    expect(issues.map((issue) => `${issue.taskName}:${issue.line} ${issue.title}`)).toEqual([
      'live:95 This task may fail: pipeline "live" is always running (continuous: true), so the job can\'t start it again. Affects all targets except "dev".',
      'only_in_prod:104 This task may fail: pipeline "only_in_prod" is always running (continuous: true), so the job can\'t start it again. Affects target "prod".',
      'off_outside_staging:107 This task may fail: pipeline "off_outside_staging" is always running (continuous: true), so the job can\'t start it again. Affects target "staging".',
      'from_variable:110 This task may fail: pipeline "from_variable" is always running (continuous: true), so the job can\'t start it again. Affects all targets except "dev".',
      'loop:120 This task may fail: pipeline "live" is always running (continuous: true), so the job can\'t start it again. Affects all targets except "dev".',
    ]);
    expect(new Set(issues.map((issue) => issue.severity))).toEqual(new Set(["warning"]));
    expect(issues[0]!.fixHint).toContain('Remove continuous: true from pipeline "live" so the job can start it.');
  });

  test("near miss (continuous_pipeline_in_job): a triggered pipeline, one with no setting, one outside the bundle and an unknown value get no warning", async () => {
    const warned = names(await findings());
    for (const quiet of ["triggered", "no_setting", "outside_the_bundle", "unknown_variable"]) expect(warned).not.toContain(quiet);
  });

  test("near miss: development mode turns continuous off, so a bundle with only development targets gets none", async () => {
    expect(await findings(withTargets({ dev: { mode: "development" }, me: { mode: "development" } }))).toEqual([]);
  });

  test("a paused preset turns it off too, and an unpaused one keeps it on in development mode", async () => {
    expect(await findings(withTargets({ prod: { presets: { trigger_pause_status: "PAUSED" } } }))).toEqual([]);
    expect(names(await findings(withTargets({ dev: { mode: "development", presets: { trigger_pause_status: "UNPAUSED" } } })))).toContain("live");
    // A target's preset replaces the bundle's.
    const rootPaused = (targets: Record<string, unknown>) => (bundle: ParsedBundleConfig) => {
      Object.assign(bundle, { presets: { trigger_pause_status: "PAUSED" } });
      withTargets(targets)(bundle);
    };
    expect(await findings(rootPaused({ prod: {} }))).toEqual([]);
    expect(names(await findings(rootPaused({ prod: { presets: { trigger_pause_status: "UNPAUSED" } } })))).toContain("live");
  });

  test("a bundle with no targets, or where every target agrees, names none", async () => {
    for (const targets of [{}, { a: {}, b: { mode: "production" } }]) {
      const [first] = await findings(withTargets(targets));
      expect(first!.title).toBe('This task may fail: pipeline "live" is always running (continuous: true), so the job can\'t start it again.');
    }
  });

  test("the shorter list of targets is named, and a target the files don't settle is never called an exception", async () => {
    const affects = async (targets: Record<string, unknown>) => (await findings(withTargets(targets)))[0]!.title.split("again.")[1];
    const dev = { mode: "development" };
    const unknown = { presets: { trigger_pause_status: "${var.sometimes_on}" } };
    expect(await affects({ a: {}, b: {}, c: {}, dev })).toBe(' Affects all targets except "dev".');
    expect(await affects({ a: {}, dev })).toBe(' Affects target "a".');
    expect(await affects({ a: {}, b: {}, dev, me: dev })).toBe(' Affects targets "a", "b".');
    expect(await affects({ a: {}, b: {}, c: {}, unknown })).toBe(' Affects targets "a", "b", "c".');
    expect(await affects({ a: {}, b: {}, c: {}, dev, unknown })).toBe(' Affects targets "a", "b", "c".');
  });

  test("with a target, only what the CLI resolved for it counts", async () => {
    // With -t dev the CLI prints continuous: false for every pipeline; with -t prod it keeps true.
    const resolved = (continuous: boolean) => (bundle: ParsedBundleConfig) => {
      for (const pipeline of Object.values(bundle.resources?.pipelines ?? {})) Object.assign(pipeline!, { continuous });
    };
    expect(await findings(resolved(false), "dev")).toEqual([]);
    const [first] = await findings(resolved(true), "prod");
    expect(first!.title).toBe('This task may fail: pipeline "live" is always running (continuous: true), so the job can\'t start it again.');
  });
});
