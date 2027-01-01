import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCli, type CliIo } from "../../cli/main.js";
import { cliIsAtLeast } from "./cliVersion.js";
import { startFakeWorkspace, type FakeWorkspace } from "./fakeWorkspace.js";

/**
 * With a target, the Databricks CLI counts paths from the folder it uploads from, which `sync.paths`
 * can put above the bundle (#1464), or gives them as a workspace path (#1465). Each case has the bundle
 * in `sales/`, next to a folder `common/`. `bundle deploy` against a pretend workspace says what is
 * right: it stops at a library that isn't there. The library cases were also
 * deployed to a real workspace, and the wheels ran (CLI v0.299.0 and v1.34.0, 2027-01-01).
 */

const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
/** Older ones ask a workspace for more than the pretend one has. */
const canDeploy = cliIsAtLeast(1, 28, 0);

const WHEEL = "a-1.0-py3-none-any.whl";
const NOTEBOOK = '# Databricks notebook source\nday = dbutils.widgets.get("day")\n';
const OUTSIDE = 'sync:\n  paths: [".", "../common"]\n';
const VARIABLES = `variables:\n  libs:\n    type: complex\n    default:\n      - whl: ./dist/${WHEEL}\n  deps:\n    type: complex\n    default:\n      - ./dist/${WHEEL}\n`;

const libraryJob = (libraries: string, dependencies: string) => `resources:
  jobs:
    j:
      tasks:
        - task_key: wheel
          existing_cluster_id: 0101-000000-abcdefgh
          python_wheel_task: { package_name: a, entry_point: main }
          libraries: ${libraries}
        - task_key: env
          environment_key: e
          python_wheel_task: { package_name: a, entry_point: main }
      environments:
        - environment_key: e
          spec: { environment_version: "4", dependencies: ${dependencies} }
`;
const writtenIn = (folder: string) => libraryJob(`[{ whl: ${folder}/${WHEEL} }]`, `[${folder}/${WHEEL}]`);
const FROM_VARIABLES = libraryJob("${var.libs}", '"${var.deps}"');
const notebookJob = (notebook: string) => `resources:
  jobs:
    j:
      tasks:
        - task_key: t
          notebook_task: { notebook_path: "${notebook}" }
`;

interface Case {
  /** Goes into sales/databricks.yml, after the bundle's name and target. */
  settings?: string;
  job: string;
  files?: Record<string, string>;
  /** Codes of the errors and warnings, one for each place. */
  findings: string[];
}
const BOTH = ["missing_library", "missing_library"];
const CASES: Record<string, Case> = {
  "a wheel of the bundle, with another folder uploaded too": { settings: OUTSIDE, job: writtenIn("../dist"), files: { [`sales/dist/${WHEEL}`]: "" }, findings: [] },
  "the same wheel, not there": { settings: OUTSIDE, job: writtenIn("../dist"), findings: BOTH },
  "a wheel in the other folder": { settings: OUTSIDE, job: writtenIn("../../common"), files: { [`common/${WHEEL}`]: "" }, findings: [] },
  "a wheel that a variable holds": { settings: VARIABLES, job: FROM_VARIABLES, files: { [`sales/dist/${WHEEL}`]: "" }, findings: [] },
  "the same variable, not there": { settings: VARIABLES, job: FROM_VARIABLES, findings: BOTH },
  "a wheel that a variable holds, with another folder uploaded too": { settings: OUTSIDE + VARIABLES, job: FROM_VARIABLES, files: { [`sales/dist/${WHEEL}`]: "" }, findings: [] },
  "a notebook from ${workspace.file_path}": { job: notebookJob("${workspace.file_path}/src/nb"), files: { "sales/src/nb.py": NOTEBOOK }, findings: ["widget_not_set"] },
  "the same, with another folder uploaded too": { settings: OUTSIDE, job: notebookJob("${workspace.file_path}/sales/src/nb"), files: { "sales/src/nb.py": NOTEBOOK }, findings: ["widget_not_set"] },
  "a notebook from ${workspace.file_path} that isn't there": { job: notebookJob("${workspace.file_path}/src/gone"), files: { "sales/src/nb.py": NOTEBOOK }, findings: ["missing_file"] },
};

const environmentBefore = { ...process.env };
let folder: string;
let workspace: FakeWorkspace;
const found = new Map<string, { code: string; message: string }[]>();
const bundleOf = (name: string) => `${Object.keys(CASES).indexOf(name)}/sales`;

function deploy(bundle: string): Promise<string> {
  const env = { ...process.env, DATABRICKS_HOST: workspace.host, DATABRICKS_TOKEN: "not-a-real-token" };
  return new Promise((resolve) => execFile(cli, ["bundle", "deploy", "-t", "dev", "--auto-approve"], { cwd: path.join(folder, bundle), env, timeout: 60_000 }, (_error, stdout, stderr) => resolve(`${stdout}${stderr}`)));
}

describe(`paths counted from the folder deploy uploads from (${cli})`, () => {
  beforeAll(async () => {
    for (const name of ["log", "info", "debug", "warn"] as const) jest.spyOn(console, name).mockImplementation(() => {});
    folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-upload-folder-")));
    workspace = await startFakeWorkspace();
    for (const name of Object.keys(process.env)) if (/^(DATABRICKS_|BUNDLE_VAR_)/.test(name)) delete process.env[name];
    Object.assign(process.env, { DATABRICKS_CONFIG_FILE: path.join(folder, "no-config"), DATABRICKS_HOST: workspace.host, DATABRICKS_TOKEN: "not-a-real-token" });
    for (const [name, { settings = "", job, files = {} }] of Object.entries(CASES)) {
      const all = {
        "common/readme.txt": "",
        "sales/databricks.yml": `bundle:\n  name: sales\ninclude: [resources/*.yml]\ntargets:\n  dev: { default: true }\n${settings}`,
        "sales/resources/job.yml": job,
        ...files,
      };
      for (const [file, text] of Object.entries(all)) {
        const to = path.join(folder, path.dirname(bundleOf(name)), file);
        await mkdir(path.dirname(to), { recursive: true });
        await writeFile(to, text);
      }
    }
    let stdout = "";
    let stderr = "";
    const io: CliIo = { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text), cwd: folder, env: {}, isTty: false };
    await runCli(["check", ...Object.keys(CASES).map(bundleOf), "--target", "dev", "--format", "json", "--databricks-cli", cli], io);
    if (stderr) throw new Error(stderr);
    const { bundles } = JSON.parse(stdout) as { bundles: { path: string; validated: boolean; findings: { code: string; severity: string; message: string }[] }[] };
    for (const bundle of bundles) {
      // Without the target the paths would be as written, and nothing here would be tested.
      expect(bundle).toMatchObject({ validated: true });
      found.set(bundle.path, bundle.findings.filter(({ severity }) => severity !== "info"));
    }
  }, 120_000);

  afterAll(async () => {
    process.env = environmentBefore;
    await workspace.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  test.concurrent.each(Object.keys(CASES))("%s", async (name) => {
    expect(found.get(bundleOf(name))!.map(({ code }) => code)).toEqual(CASES[name]!.findings);
    if (!canDeploy) return;
    const missing = (await deploy(bundleOf(name))).match(/file doesn't exist/g) ?? [];
    expect(missing).toHaveLength(CASES[name]!.findings.filter((code) => code === "missing_library").length);
  });
});
