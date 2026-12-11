import { afterAll, describe, expect, test } from "@jest/globals";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  RESTRICTED_EXECUTION_VARIABLE,
  BUNDLE_ROOT_VARIABLE,
  bundleCliEnv,
  explainCodeNotRun,
  pythonNotRunMessage,
  restrictedCliEnv,
} from "../../../databricksCli/restrictedExecution.js";

const SCRIPTS_ERROR =
  "failed to execute script: running scripts is not allowed when DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION is set";
const PYTHON_ERROR =
  "Running Python code is not allowed when DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION is set";
const created: string[] = [];

async function bundleDir(fileName: string, text: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-restricted-"));
  created.push(dir);
  await writeFile(path.join(dir, fileName), text);
  return dir;
}

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("restrictedCliEnv", () => {
  test("adds the flag and keeps the rest of the environment", () => {
    expect(restrictedCliEnv({ PATH: "/bin", DATABRICKS_CONFIG_PROFILE: "dev" })).toEqual({
      PATH: "/bin",
      DATABRICKS_CONFIG_PROFILE: "dev",
      [RESTRICTED_EXECUTION_VARIABLE]: "1",
    });
  });

  test("cannot be switched off from outside", () => {
    expect(restrictedCliEnv({ [RESTRICTED_EXECUTION_VARIABLE]: "" })[RESTRICTED_EXECUTION_VARIABLE]).toBe("1");
  });
});

describe("bundleCliEnv", () => {
  test("selects the requested bundle even when the environment points at another root", () => {
    const base = {
      PATH: "/bin",
      [BUNDLE_ROOT_VARIABLE]: "/another/bundle",
      BUNDLE_ROOT: "/legacy/bundle",
    };
    const selected = path.resolve("nested", "bundle");
    const env = bundleCliEnv(selected, base);
    expect(env[BUNDLE_ROOT_VARIABLE]).toBe(selected);
    expect(env.BUNDLE_ROOT).toBe(selected);
    expect(env.PATH).toBe(base.PATH);
    expect(env[RESTRICTED_EXECUTION_VARIABLE]).toBe("1");
    expect(base[BUNDLE_ROOT_VARIABLE]).toBe("/another/bundle");
  });
});

describe("explainCodeNotRun", () => {
  test("turns the CLI's script error into a warning on the scripts line", async () => {
    const dir = await bundleDir(
      "databricks.yml",
      "bundle:\n  name: demo\n\nexperimental:\n  scripts:\n    preinit: ./setup.sh\n",
    );
    const [diagnostic] = await explainCodeNotRun([{ severity: "error", message: SCRIPTS_ERROR }], dir);

    expect(diagnostic).toEqual({
      severity: "warning",
      message: expect.stringContaining("scripts (experimental.scripts) were not run"),
      path: "databricks.yml",
      line: 5,
      column: 3,
    });
    expect(diagnostic?.message).not.toContain("DATABRICKS_BUNDLE");
  });

  test("does the same for Python, in a databricks.yaml", async () => {
    const dir = await bundleDir("databricks.yaml", "bundle:\n  name: demo\npython:\n  venv_path: .venv\n");
    const [diagnostic] = await explainCodeNotRun([{ severity: "error", message: PYTHON_ERROR }], dir);

    expect(diagnostic).toMatchObject({
      severity: "warning",
      message: expect.stringContaining("Python code (the python section) was not run"),
      path: "databricks.yaml",
      line: 3,
      column: 1,
    });
  });

  test("points at the first line when the bundle file does not hold the section", async () => {
    const dir = await bundleDir("databricks.yml", "bundle:\n  name: demo\ninclude:\n  - scripts.yml\n");
    const [diagnostic] = await explainCodeNotRun([{ severity: "error", message: SCRIPTS_ERROR }], dir);

    expect(diagnostic).toMatchObject({ path: "databricks.yml", line: 1, column: 1 });
  });

  test("leaves every other diagnostic exactly as it was", async () => {
    const dir = await bundleDir("databricks.yml", "bundle:\n  name: demo\n");
    const others = [
      { severity: "error" as const, message: "failed to execute script: exit status 1" },
      { severity: "warning" as const, message: "unknown field: foo", path: "databricks.yml", line: 2, column: 3 },
    ];

    expect(await explainCodeNotRun(others, dir)).toBe(others);
  });
});

// What the CLI prints in restricted mode for each kind of python section (CLI v1.31.0, #907):
// the section itself, also mirrored under experimental.python.
describe("the Python warning says what the skipped step would have done (#907)", () => {
  const STEP = "This bundle's Python code (the python section) was not run. The inspector never runs code from a bundle";

  test.each([
    ["resources", { python: { resources: ["resources:load_resources"] } }, `${STEP}, so resources defined in Python may be missing here.`],
    ["mutators only", { python: { mutators: ["mutators:add_tag"] } }, `${STEP}, so changes its mutators make to resources may be missing here.`],
    [
      "resources and mutators",
      { python: { mutators: ["mutators:add_tag"], resources: ["resources:load_resources"] } },
      `${STEP}, so resources defined in Python, and changes its mutators make, may be missing here.`,
    ],
    ["venv_path only", { python: { venv_path: ".venv" } }, `${STEP}.`],
    ["the older experimental.python", { experimental: { python: { resources: ["r:f"] } } }, `${STEP}, so resources defined in Python may be missing here.`],
    ["empty lists", { python: { resources: [], mutators: [], venv_path: ".venv" } }, `${STEP}.`],
    ["no bundle output", undefined, `${STEP}, so what it shows may differ from a deploy.`],
  ])("%s", (_case, bundle, message) => {
    expect(pythonNotRunMessage(bundle)).toBe(message);
  });

  test("explainCodeNotRun reads the CLI's output", async () => {
    const dir = await bundleDir("databricks.yml", "bundle:\n  name: demo\npython:\n  mutators:\n    - m:f\n");
    const stdout = JSON.stringify({ bundle: { name: "demo" }, python: { mutators: ["m:f"] } });
    const [diagnostic] = await explainCodeNotRun([{ severity: "error", message: PYTHON_ERROR }], dir, stdout);
    expect(diagnostic?.message).toBe(`${STEP}, so changes its mutators make to resources may be missing here.`);
    const [unreadable] = await explainCodeNotRun([{ severity: "error", message: PYTHON_ERROR }], dir, "not json");
    expect(unreadable?.message).toBe(`${STEP}, so what it shows may differ from a deploy.`);
  });

  test("no wording says running bundle commands elsewhere is safe", () => {
    for (const bundle of [undefined, { python: { venv_path: ".venv" } }, { python: { mutators: ["m"] } }]) {
      const message = pythonNotRunMessage(bundle);
      expect(message).toContain("was not run");
      expect(message).not.toMatch(/safe|nothing|no code/i);
    }
  });
});
