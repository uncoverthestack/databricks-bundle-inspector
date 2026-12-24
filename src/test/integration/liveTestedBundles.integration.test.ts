import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCli, type CliIo } from "../../cli/main.js";
import { loadProbes, STEPS, writeVariant } from "../liveRules/probes.js";
import { cliIsAtLeast } from "./cliVersion.js";
import { startFakeWorkspace, type FakeWorkspace } from "./fakeWorkspace.js";

/**
 * The inspector's answer on every bundle whose fate is known (#648). Each bundle in
 * src/test/liveRules/probes was deployed and run on a real workspace, and its rule.json says what
 * happened. So a finding here is right or wrong by what Databricks did, not by what we expect:
 *
 * - a bundle that ran, or was only deployed and deployed well, must get no error: that is a false alarm;
 * - a bundle that failed must get the finding its rule backs, or be listed below with the reason.
 *
 * Both without a target, and with one that a pretend workspace on this computer answers for. With a
 * target the Databricks CLI reports more itself, and a new release may report more still
 * (cli-now-catches.yml follows that). What it says is shown, so the inspector needn't say it too.
 */

const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
/** The oldest release the bundles were deployed with. */
const isTested = cliIsAtLeast(1, 28, 0);

type Mode = "preview" | "target";

/** Failed on a workspace, and the inspector doesn't say so. A new line here needs a reason a user would accept. */
const NOT_FOUND: Record<Mode, Record<string, string>> = {
  preview: {
    "environments_from_variable/broken": "says it isn't checked: the environments are in a variable",
    "multiple_task_types/broken": "the second type is only in the target",
    "run_target_outside_bundle/broken": "says it isn't followed: the notebook is outside the bundle, and one that ran looks the same",
    "run_text_above_loses_widgets/broken_ipynb_variable": "a Python variable, not a widget: the inspector doesn't check those",
    "unresolved_variable/broken": "a variable without a value: one can be given when deploying",
    "widget_dynamic_create/broken": "says it isn't checked: the names of its widgets are only known when it runs",
  },
  target: {
    "run_target_outside_bundle/broken": "as in the preview",
    "run_text_above_loses_widgets/broken_ipynb_variable": "as in the preview",
    "widget_dynamic_create/broken": "as in the preview",
  },
};

/** Worked on a workspace, and gets a warning all the same. Not errors: those have no exceptions. */
const WARNED: Record<string, string> = {
  // In all four, the job that was run passes the widget to another job. Run on its own, that one fails.
  "run_job_notebook_params_reference/literal_braces": "widget_not_set",
  "run_job_notebook_params_reference/working": "widget_not_set",
  "run_job_notebook_params_rejected/working": "widget_not_set",
  "unused_parameter_run_job/working_read_not_declared": "widget_not_set",
};

const probes = loadProbes(path.resolve(__dirname, "../liveRules/probes"));
const bundles = probes.flatMap((probe) =>
  Object.entries(probe.variants).map(([variant, expected]) => {
    // A silent mistake deploys and runs, and is known by its name.
    const isBroken = STEPS.some((step) => expected[step] === "fail") || variant.startsWith("broken");
    return { id: `${probe.id}/${variant}`, check: probe.check, isBroken, works: !isBroken && STEPS.every((step) => expected[step] !== "unknown") };
  }),
);

const FROM_THE_CLI = ["cli_diagnostic", "unknown_or_deprecated_field"];

interface Finding {
  code: string;
  severity: string;
  message: string;
}

const environmentBefore = { ...process.env };
let folder: string;
let workspace: FakeWorkspace;

beforeAll(async () => {
  for (const name of ["log", "info", "debug", "warn"] as const) jest.spyOn(console, name).mockImplementation(() => {});
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-live-tested-")));
  for (const probe of probes) {
    for (const variant of Object.keys(probe.variants)) writeVariant(probe, variant, path.join(folder, probe.id, variant), { name: `dbi-probe-${probe.id}`.replaceAll("_", "-"), id: "abc123" });
  }
  // The warehouse some of them look up by its name.
  workspace = await startFakeWorkspace(["Serverless Starter Warehouse"]);
  for (const name of Object.keys(process.env)) if (/^(DATABRICKS_|BUNDLE_VAR_)/.test(name)) delete process.env[name];
  Object.assign(process.env, { DATABRICKS_CONFIG_FILE: path.join(folder, "no-config"), DATABRICKS_HOST: workspace.host, DATABRICKS_TOKEN: "not-a-real-token" });
});
afterAll(async () => {
  process.env = environmentBefore;
  await workspace?.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** The findings of each bundle, by its id. */
async function findingsOf(mode: Mode): Promise<Map<string, Finding[]>> {
  const groups = Math.min(8, os.availableParallelism());
  const found = new Map<string, Finding[]>();
  await Promise.all(
    Array.from({ length: groups }, async (_, group) => {
      const paths = probes.filter((__, index) => index % groups === group).map((probe) => probe.id);
      let stdout = "";
      let stderr = "";
      const io: CliIo = { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text), cwd: folder, env: {}, isTty: false };
      await runCli(["check", ...paths, "--format", "json", "--databricks-cli", cli, ...(mode === "target" ? ["--target", "probe"] : [])], io);
      if (stderr) throw new Error(stderr);
      for (const bundle of (JSON.parse(stdout) as { bundles: { path: string; findings: Finding[] }[] }).bundles) found.set(bundle.path, bundle.findings);
    }),
  );
  return found;
}

(isTested ? describe : describe.skip).each(["preview", "target"] as const)(`bundles that were deployed and run (${cli}), %s`, (mode) => {
  let found: Map<string, Finding[]>;
  const working = bundles.filter(({ works }) => works);

  beforeAll(async () => {
    found = await findingsOf(mode);
  }, 180_000);

  test("every one of them was checked", () => {
    expect([...found.keys()].sort()).toEqual(bundles.map(({ id }) => id).sort());
    expect(working.length).toBeGreaterThan(140);
  });

  test("one that worked gets no error, and not the finding its rule is about", () => {
    const falseAlarms = working.flatMap(({ id, check }) => found.get(id)!.filter(({ severity, code }) => severity === "error" || code === check).map(({ severity, code, message }) => `${id}: ${severity} ${code}: ${message}`));
    expect(falseAlarms).toEqual([]);
  });

  test("one that worked gets a warning of the inspector's own only where one is listed above", () => {
    const warned = working.flatMap(({ id }) => found.get(id)!.filter(({ severity, code }) => severity === "warning" && !FROM_THE_CLI.includes(code)).map(({ code }) => [id, code]));
    expect(Object.fromEntries(warned)).toEqual(WARNED);
  });

  test("one that failed gets the finding its rule is about, or is listed above with the reason", () => {
    const says = mode === "target" ? FROM_THE_CLI : [];
    const missed = bundles.filter(({ id, check, isBroken }) => isBroken && !found.get(id)!.some(({ code }) => code === check || says.includes(code))).map(({ id }) => id);
    expect(missed.sort()).toEqual(Object.keys(NOT_FOUND[mode]).sort());
  });
});
