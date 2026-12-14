import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { RESTRICTED_EXECUTION_VARIABLE } from "../../databricksCli/restrictedExecution.js";
import { BUNDLE_PROBE_TARGET, validateBundle } from "../../bundle/validateBundle.js";
import { missingJobsReason } from "../../webview/lib/missingJobsReason.js";

const execFileAsync = promisify(execFile);
const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
const MARKER = "PREINIT_RAN.txt";
const created: string[] = [];

/** A bundle whose `preinit` script leaves a file behind when the CLI runs it. */
async function bundleWithTripwire(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-tripwire-"));
  created.push(dir);
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src", "load.py"), "# Databricks notebook source\nprint(1)\n");
  await writeFile(
    path.join(dir, "databricks.yml"),
    [
      "bundle:",
      "  name: tripwire",
      "",
      "experimental:",
      "  scripts:",
      `    preinit: "echo ran > ${MARKER}"`,
      "",
      "resources:",
      "  jobs:",
      "    nightly:",
      "      name: nightly",
      "      tasks:",
      "        - task_key: load",
      "          notebook_task:",
      "            notebook_path: ./src/load.py",
      "",
    ].join("\n"),
  );
  return dir;
}

const PYTHON_MARKER = "PYTHON_RAN.txt";

/**
 * A bundle whose `python:` section makes the CLI start the bundle's Python step. Its
 * virtual environment is a real one made with Python's own `venv` module, with a stub of
 * `databricks.bundles.build`, the module the CLI runs, in place of the databricks-bundles
 * package: the stub only leaves a file behind and exits, so nothing is downloaded.
 * `extra` adds lines under `python:` after `venv_path`.
 */
async function bundleWithPythonStub(extra: string[] = []): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-python-stub-"));
  created.push(dir);
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src", "load.py"), "# Databricks notebook source\nprint(1)\n");
  await execFileAsync("python3", ["-m", "venv", "--without-pip", path.join(dir, "venv")], { timeout: 60_000 });
  const { stdout } = await execFileAsync(path.join(dir, "venv", "bin", "python3"), [
    "-c",
    "import sysconfig; print(sysconfig.get_paths()['purelib'])",
  ]);
  const bundles = path.join(stdout.trim(), "databricks", "bundles");
  await mkdir(bundles, { recursive: true });
  await writeFile(path.join(bundles, "..", "__init__.py"), "");
  await writeFile(path.join(bundles, "__init__.py"), "");
  await writeFile(
    path.join(bundles, "build.py"),
    `import pathlib\npathlib.Path(${JSON.stringify(path.join(dir, PYTHON_MARKER))}).write_text("ran")\nraise SystemExit(1)\n`,
  );
  await writeFile(
    path.join(dir, "databricks.yml"),
    [
      "bundle:",
      "  name: python_stub",
      "",
      "python:",
      "  venv_path: venv",
      ...extra,
      "",
      "targets:",
      "  dev:",
      "    default: true",
      "",
      "resources:",
      "  jobs:",
      "    nightly:",
      "      name: nightly",
      "      tasks:",
      "        - task_key: load",
      "          notebook_task:",
      "            notebook_path: ./src/load.py",
      "",
    ].join("\n"),
  );
  return dir;
}

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * SECURITY.md promises the extension does not run code from a bundle. The Databricks
 * CLI runs a bundle's `experimental.scripts.preinit` during `bundle validate`, so that
 * promise holds only because the extension asks the CLI not to. This runs against every
 * CLI version in the matrix.
 */
describe(`a bundle's scripts are not run by the inspector (${cli})`, () => {
  test("the tripwire works: the CLI alone runs the script on validate", async () => {
    const dir = await bundleWithTripwire();
    const env = { ...process.env };
    delete env[RESTRICTED_EXECUTION_VARIABLE];

    await execFileAsync(cli, ["bundle", "validate", "--target", BUNDLE_PROBE_TARGET, "--output", "json"], {
      cwd: dir,
      env,
      timeout: 30_000,
    }).catch(() => undefined); // The made-up target makes the CLI exit non-zero.

    // If this ever fails, the CLI stopped running scripts on validate and the test below proves nothing.
    expect(existsSync(path.join(dir, MARKER))).toBe(true);
  });

  test("the inspector's validation does not run it, still reads the bundle, and says so", async () => {
    const dir = await bundleWithTripwire();

    const result = await validateBundle(dir, undefined, cli);

    expect(existsSync(path.join(dir, MARKER))).toBe(false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.data.resources?.jobs ?? {})).toEqual(["nightly"]);
    const diagnostics = (result.issues ?? []).flatMap((issue) => issue.diagnostics ?? []);
    expect(diagnostics).toEqual([
      {
        severity: "warning",
        message:
          "This bundle's scripts (experimental.scripts) were not run. The inspector never runs code from a bundle, so what it shows may differ from a deploy.",
        path: "databricks.yml",
        line: 5,
        column: 3,
      },
    ]);
  });
});

/** A bundle folder with the given databricks.yml lines, cleaned up after the run. */
async function bundleWith(lines: string[]): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-missing-jobs-"));
  created.push(dir);
  await writeFile(path.join(dir, "databricks.yml"), [...lines, ""].join("\n"));
  return dir;
}

/**
 * Issue 549: the preview's empty panel says why jobs may be missing. That depends on the
 * CLI's preview output keeping the python section and each target's resources, though it
 * merges no target and never runs the Python.
 */
describe(`the preview's output says why jobs may be missing (${cli})`, () => {
  test("jobs defined in Python", async () => {
    const dir = await bundleWith([
      "bundle:",
      "  name: python_jobs",
      "python:",
      "  venv_path: .venv",
      "  resources:",
      '    - "resources:load_resources"',
      "targets:",
      "  dev:",
      "    default: true",
    ]);
    const result = await validateBundle(dir, undefined, cli);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.data.resources?.jobs ?? {})).toEqual([]);
    expect(missingJobsReason(result.data as never)).toBe(
      "Jobs defined in Python may be missing: the inspector doesn't run bundle code.",
    );
  });

  test("jobs set only inside targets", async () => {
    const job = (name: string) => [`          ${name}:`, `            name: ${name}`];
    const dir = await bundleWith([
      "bundle:",
      "  name: target_jobs",
      "targets:",
      "  dev:",
      "    default: true",
      "    resources:",
      "      jobs:",
      ...job("dev_job"),
      "  prod:",
      "    resources:",
      "      jobs:",
      ...job("prod_job"),
    ]);
    const result = await validateBundle(dir, undefined, cli);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.data.resources?.jobs ?? {})).toEqual([]);
    expect(missingJobsReason(result.data as never)).toBe(
      "Jobs set inside the dev and prod targets may be missing until you pick one.",
    );
  });
});

/**
 * Issue 908: the same promise for the CLI's Python step, which starts whenever the
 * `python:` section has any field set, `venv_path` alone included. With a target the CLI
 * looks up the signed-in user before that step, so a local fake workspace answers that
 * call and nothing reaches a real one (as in targetOverrideLocation.integration). The
 * helper finds the venv's Python in `bin`, which Windows calls `Scripts`, so this runs on
 * Linux and macOS; the CLI matrix runs on Linux.
 */
const onPosix = process.platform === "win32" ? describe.skip : describe;
const NOT_RUN = "This bundle's Python code (the python section) was not run. The inspector never runs code from a bundle";
// The warning says what the skipped step would have done, from what the CLI prints (#907).
const PYTHON_SECTIONS: { name: string; extra: string[]; message: string }[] = [
  { name: "venv_path only", extra: [], message: `${NOT_RUN}.` },
  {
    name: "resources",
    extra: ["  resources:", '    - "resources:load_resources"'],
    message: `${NOT_RUN}, so resources defined in Python may be missing here.`,
  },
  {
    name: "mutators",
    extra: ["  mutators:", '    - "mutators:add_tag"'],
    message: `${NOT_RUN}, so changes its mutators make to resources may be missing here.`,
  },
  {
    name: "resources and mutators",
    extra: ["  resources:", '    - "resources:load_resources"', "  mutators:", '    - "mutators:add_tag"'],
    message: `${NOT_RUN}, so resources defined in Python, and changes its mutators make, may be missing here.`,
  },
];
const SIGN_IN_ENV = ["DATABRICKS_HOST", "DATABRICKS_TOKEN", "DATABRICKS_CONFIG_FILE", "DATABRICKS_CONFIG_PROFILE"] as const;

onPosix(`a bundle's Python step is not started by the inspector (${cli})`, () => {
  const savedEnv: Partial<Record<(typeof SIGN_IN_ENV)[number], string | undefined>> = {};
  let server: Server;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = request.url?.split("?")[0] ?? "";
      const body = url.endsWith("/scim/v2/Me") ? { id: "1", userName: "tester@example.com", active: true } : {};
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const config = await mkdtemp(path.join(os.tmpdir(), "dbi-python-config-"));
    created.push(config);
    await writeFile(path.join(config, "empty.databrickscfg"), "");
    for (const name of SIGN_IN_ENV) savedEnv[name] = process.env[name];
    process.env.DATABRICKS_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.DATABRICKS_TOKEN = "fake-token";
    process.env.DATABRICKS_CONFIG_FILE = path.join(config, "empty.databrickscfg");
    delete process.env.DATABRICKS_CONFIG_PROFILE;
  });

  afterAll(async () => {
    for (const name of SIGN_IN_ENV) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  for (const section of PYTHON_SECTIONS) {
    describe(section.name, () => {
      test("the tripwire works: the CLI alone starts the Python step on validate", async () => {
        const dir = await bundleWithPythonStub(section.extra);
        const env = { ...process.env };
        delete env[RESTRICTED_EXECUTION_VARIABLE];

        await execFileAsync(cli, ["bundle", "validate", "--target", "dev", "--output", "json"], {
          cwd: dir,
          env,
          timeout: 30_000,
        }).catch(() => undefined); // The stub exits 1, so the CLI does too.

        // If this ever fails, the CLI stopped starting Python here and the tests below prove nothing.
        expect(existsSync(path.join(dir, PYTHON_MARKER))).toBe(true);
      });

      // Today the CLI stops at the preview's made-up target before this step, so this
      // guards the day it no longer does; the picked-target test below is the live one.
      test("the preview without a picked target does not start it and still reads the bundle", async () => {
        const dir = await bundleWithPythonStub(section.extra);

        const result = await validateBundle(dir, undefined, cli);

        expect(existsSync(path.join(dir, PYTHON_MARKER))).toBe(false);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(Object.keys(result.data.resources?.jobs ?? {})).toEqual(["nightly"]);
      });

      test("validation with a picked target does not start it, still reads the bundle, and says so", async () => {
        const dir = await bundleWithPythonStub(section.extra);

        const result = await validateBundle(dir, "dev", cli);

        expect(existsSync(path.join(dir, PYTHON_MARKER))).toBe(false);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(Object.keys(result.data.resources?.jobs ?? {})).toEqual(["nightly"]);
        const diagnostics = (result.issues ?? []).flatMap((issue) => issue.diagnostics ?? []);
        expect(diagnostics).toEqual([
          {
            severity: "warning",
            message: section.message,
            path: "databricks.yml",
            line: 4,
            column: 1,
          },
        ]);
      });
    });
  }
});
