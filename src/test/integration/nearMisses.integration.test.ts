import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CHECKS, type CheckStops } from "../../bundle/checkList.js";
import { runCli, type CliIo } from "../../cli/main.js";
import { PAIRS } from "../nearMisses.js";
import { cliIsAtLeast } from "./cliVersion.js";
import { startFakeWorkspace, type FakeWorkspace } from "./fakeWorkspace.js";

/**
 * Each pair of src/test/nearMisses.ts (#648): the mistake must be found. The closest thing that is
 * right must get no error or warning, and the Databricks CLI must accept it.
 */

const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
/** The oldest release that knows every setting used here. */
const isTested = cliIsAtLeast(1, 28, 0);

interface Finding {
  code: string;
  severity: string;
  message: string;
}
interface Checked {
  path: string;
  findings: Finding[];
}

const environmentBefore = { ...process.env };
let folder: string;
let workspace: FakeWorkspace;
const found = new Map<string, Finding[]>();

async function run(argv: string[]): Promise<Checked[]> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text), cwd: folder, env: {}, isTty: false };
  await runCli([...argv, "--format", "json", "--databricks-cli", cli], io);
  if (stderr) throw new Error(stderr);
  return (JSON.parse(stdout) as { bundles: Checked[] }).bundles;
}

/** What the Databricks CLI itself says of a bundle, with its target, from a pretend workspace. */
function validate(bundle: string): Promise<{ passes: boolean; output: string }> {
  // The CLI refuses a variable without a value; this one is given when deploying.
  const env = { ...process.env, DATABRICKS_HOST: workspace.host, DATABRICKS_TOKEN: "not-a-real-token", BUNDLE_VAR_api_key: "given" };
  return new Promise((resolve) => execFile(cli, ["bundle", "validate", "-t", "dev"], { cwd: path.join(folder, bundle), env, timeout: 60_000 }, (error, stdout, stderr) => resolve({ passes: !error, output: `${stdout}${stderr}` })));
}

(isTested ? describe : describe.skip)(`the mistake is found and its near miss is not (${cli})`, () => {
  const codes = Object.keys(PAIRS) as (keyof typeof CHECKS)[];

  beforeAll(async () => {
    for (const name of ["log", "info", "debug", "warn"] as const) jest.spyOn(console, name).mockImplementation(() => {});
    folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-near-miss-")));
    workspace = await startFakeWorkspace();
    for (const name of Object.keys(process.env)) if (/^(DATABRICKS_|BUNDLE_VAR_)/.test(name)) delete process.env[name];
    process.env.DATABRICKS_CONFIG_FILE = path.join(folder, "no-config");
    for (const [code, pair] of Object.entries(PAIRS)) {
      for (const [kind, files] of Object.entries(pair) as [string, Record<string, string>][]) {
        for (const [file, text] of Object.entries(files)) {
          await mkdir(path.dirname(path.join(folder, code, kind, file)), { recursive: true });
          await writeFile(path.join(folder, code, kind, file), text);
        }
      }
    }
    const groups = Math.min(8, os.availableParallelism());
    await Promise.all(
      Array.from({ length: groups }, async (_, group) => {
        for (const { path: bundle, findings } of await run(["check", ...codes.filter((__, index) => index % groups === group)])) found.set(bundle, findings);
      }),
    );
  }, 120_000);
  afterAll(async () => {
    process.env = environmentBefore;
    await workspace.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  test.concurrent.each(codes)("near miss (%s)", async (code) => {
    const mistake = found.get(`${code}/mistake`)!;
    const nearMiss = found.get(`${code}/nearMiss`)!;
    expect(mistake.map((finding) => finding.code)).toContain(code);
    expect(nearMiss.filter((finding) => finding.code === code || finding.severity !== "info")).toEqual([]);

    const said = await validate(`${code}/nearMiss`);
    expect({ passes: said.passes, output: said.passes ? "" : said.output }).toEqual({ passes: true, output: "" });
    const stops: CheckStops | undefined = (CHECKS[code] as { stops?: CheckStops }).stops;
    if (stops === "validate") expect((await validate(`${code}/mistake`)).passes).toBe(false);
  });

  // The mistake is a type newer than the inspector, so only a unit test can make one (issues.test.ts).
  test("near miss (unknown_task_type): every task type in the fixtures is known", async () => {
    const fixtures = path.resolve(__dirname, "../fixtures");
    const checked = await run(["check", path.join(fixtures, "all-task-types"), path.join(fixtures, "newer-task-types")]);
    expect(checked).toHaveLength(2);
    expect(checked.flatMap(({ findings }) => findings.filter(({ code }) => code === "unknown_task_type"))).toEqual([]);
  });
});
