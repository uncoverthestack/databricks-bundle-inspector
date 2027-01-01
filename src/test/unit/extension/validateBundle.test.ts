import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, test, expect, jest } from "@jest/globals";
import path from "node:path";
import {
  BUNDLE_PROBE_TARGET,
  validateBundleWithDependencies,
  MAX_CLI_OUTPUT_BYTES,
  PREVIEW_TIMEOUT_MS,
  REAL_TARGET_TIMEOUT_MS,
} from "../../../bundle/validateBundle.js";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { bundleTempDir } from "../../../databricksCli/restrictedExecution.js";

function createBundle(): ParsedBundleConfig {
  return {
    bundle: {
      name: "demo-bundle",
    },
    resources: {
      jobs: {
        sample_job: {
          name: "Sample Job",
          tasks: [],
        },
      },
    },
  };
}
describe("validateBundleWithDependencies", () => {
  test("leaves out the CLI version when it can't be read", async () => {
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => ({ stdout: JSON.stringify(createBundle()), stderr: "" }),
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("cliVersion" in result).toBe(false);
  });

  test("tells the CLI not to run code the bundle defines", async () => {
    let env: NodeJS.ProcessEnv | undefined;
    await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async (_file, _args, options) => {
        env = options?.env;
        return { stdout: JSON.stringify(createBundle()), stderr: "" };
      },
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
    });

    expect(env?.DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION).toBe("1");
    expect(env?.DATABRICKS_BUNDLE_ROOT).toBe(path.resolve("/workspace/demo"));
    expect(env?.BUNDLE_ROOT).toBe(path.resolve("/workspace/demo"));
    expect(env?.DATABRICKS_BUNDLE_TMP).toBe(bundleTempDir("/workspace/demo"));
    // Check pass-through without dumping the process environment if an assertion fails.
    // On Windows PATH is spelled "Path".
    const overridden = new Set([
      "DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION", "DATABRICKS_BUNDLE_TMP",
      "DATABRICKS_BUNDLE_ROOT", "BUNDLE_ROOT",
    ]);
    for (const key of Object.keys(process.env)) {
      if (!overridden.has(key)) expect(env?.[key] === process.env[key]).toBe(true);
    }
  });

  test("tells the CLI to keep its working files outside the bundle folder", async () => {
    const tempDirs: string[] = [];
    for (const bundleDir of ["/workspace/demo", "/workspace/demo", "/workspace/other"]) {
      await validateBundleWithDependencies(bundleDir, "dev", {
        execFileAsync: async (_file, _args, options) => {
          tempDirs.push(options?.env?.DATABRICKS_BUNDLE_TMP ?? "");
          return { stdout: JSON.stringify(createBundle()), stderr: "" };
        },
        resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
      });
    }

    const [first, again, other] = tempDirs;
    expect(first).toBeTruthy();
    // The same folder for the same bundle, another for another bundle.
    expect(again).toBe(first);
    expect(other).not.toBe(first);
    for (const dir of tempDirs) {
      const fromBundle = path.relative(path.resolve("/workspace/demo"), dir);
      expect(fromBundle.startsWith("..") || path.isAbsolute(fromBundle)).toBe(true);
    }
  });

  describe("--profile", () => {
    async function argsFor(target: string | undefined, profile: string | undefined) {
      let args: string[] = [];
      await validateBundleWithDependencies(
        "/workspace/demo",
        target,
        {
          execFileAsync: async (_file, callArgs) => {
            args = callArgs;
            return { stdout: JSON.stringify(createBundle()), stderr: "" };
          },
          resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
        },
        profile,
      );
      return args;
    }

    test("is passed for a real target when a profile is set", async () => {
      expect(await argsFor("prod", " WORK ")).toEqual([
        "bundle", "validate", "--output", "json", "--target", "prod", "--profile", "WORK",
      ]);
    });

    test("is never passed for the structural preview", async () => {
      expect(await argsFor(undefined, "WORK")).not.toContain("--profile");
      expect(await argsFor(BUNDLE_PROBE_TARGET, "WORK")).not.toContain("--profile");
    });

    test("is not passed when no profile is set", async () => {
      expect(await argsFor("prod", undefined)).not.toContain("--profile");
      expect(await argsFor("prod", "  ")).not.toContain("--profile");
    });
  });

  test("returns CLI_NOT_FOUND when no CLI is resolved", async () => {
    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => ({ stdout: "", stderr: "" }),
        resolveDatabricksCli: async () => ({ ok: false, problem: "not_installed" }),
      },
    );

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(result.error.errorCode).toBe("CLI_NOT_FOUND");
    expect(result.error.cliProblem).toBe("not_installed");
    expect(result.error.bundleName).toBe("demo");
  });

  test("names the cliPath setting when it is what failed", async () => {
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => ({ stdout: "", stderr: "" }),
      resolveDatabricksCli: async () => ({
        ok: false,
        problem: "configured_path_invalid",
        configuredPath: "/opt/wrong/databricks",
      }),
    });

    if (result.ok) throw new Error("expected failure");
    expect(result.error.cliProblem).toBe("configured_path_invalid");
    expect(result.error.error).toContain('cliPath setting ("/opt/wrong/databricks")');
  });

  test("says a slow CLI is slow, not missing (#1075)", async () => {
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => ({ stdout: "", stderr: "" }),
      resolveDatabricksCli: async () => ({ ok: false, problem: "no_answer", slowPath: "/usr/local/bin/databricks" }),
    });

    if (result.ok) throw new Error("expected failure");
    expect(result.error).toMatchObject({ errorCode: "CLI_NOT_FOUND", cliProblem: "no_answer" });
    expect(result.error.error).toBe(
      "This bundle hasn't been checked yet. The Databricks CLI took more than 15 seconds to start. Try again in a moment.",
    );
  });

  test("says when the databricks on the PATH is another program", async () => {
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => ({ stdout: "", stderr: "" }),
      resolveDatabricksCli: async () => ({
        ok: false,
        problem: "not_databricks_cli",
        versionOutput: "databricks 2.1.0",
      }),
    });

    if (result.ok) throw new Error("expected failure");
    expect(result.error.cliProblem).toBe("not_databricks_cli");
    expect(result.error.cliVersionOutput).toBe("databricks 2.1.0");
    expect(result.error.error).toBe(
      'The "databricks" command on your PATH is not the Databricks CLI (it printed "databricks 2.1.0"). Install the Databricks CLI.',
    );
  });

  test("names the legacy pip package when that is what answered", async () => {
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => ({ stdout: "", stderr: "" }),
      resolveDatabricksCli: async () => ({
        ok: false,
        problem: "not_databricks_cli",
        versionOutput: "Version 0.18.0",
      }),
    });

    if (result.ok) throw new Error("expected failure");
    expect(result.error.error).toBe(
      'The "databricks" command on your PATH is the legacy databricks-cli pip package (0.18.0), which can\'t check bundles. Install the Databricks CLI.',
    );
  });

  test("returns parsed bundle on successful validation", async () => {
    const bundle = createBundle();
    const calls: Array<{
      file: string;
      args: string[];
      cwd: string;
      timeout: number;
    }> = [];
    const probeTarget = `__bundle_inspector_probe__`;

    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      probeTarget,
      {
        execFileAsync: async (file, args, options) => {
          calls.push({
            file,
            args,
            cwd: options?.cwd ?? "",
            timeout: options?.timeout ?? 0,
          });

          return {
            stdout: JSON.stringify(bundle),
            stderr: "",
          };
        },
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data).toEqual(bundle);
    // The notebook header rule is picked from it.
    expect(result.cliVersion).toBe("v0.295.0");
    expect(calls).toEqual([
      {
        file: "databricks",
        args: [
          "bundle",
          "validate",
          "--output",
          "json",
          "--target",
          probeTarget,
        ],
        cwd: path.resolve("/workspace/demo"),
        timeout: 30_000,
      },
    ]);
  });

  test("surfaces stderr diagnostics as BUNDLE_DIAGNOSTICS on success", async () => {
    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => ({
          stdout: JSON.stringify(createBundle()),
          stderr: "Warning: unknown field: includ\n  in databricks.yml:4:1",
        }),
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.issues?.[0]?.code).toBe("BUNDLE_DIAGNOSTICS");
    expect(result.issues?.[0]?.diagnostics?.[0]).toMatchObject({
      severity: "warning",
      message: "unknown field: includ",
      path: "databricks.yml",
      line: 4,
      column: 1,
    });
  });

  test("a failed check logs how it failed, never the CLI's output or error text (#318)", async () => {
    // On a failed bundle validate the CLI can print the resolved bundle, variable values
    // and parameter defaults among them; VS Code keeps this log on disk.
    const secret = "pretend-secret-1f8a";
    const error = Object.assign(new Error(`Command failed: databricks bundle validate\n${secret}`), {
      code: 1,
      stdout: JSON.stringify({ variables: { token: { default: secret } } }),
      stderr: `Error: something went wrong near ${secret}`,
    });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await validateBundleWithDependencies("/workspace/demo", "dev", {
        execFileAsync: async () => {
          throw error;
        },
        resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: "v0.299.0" }),
      });
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain("command exited non-zero");
      expect(logged).not.toContain(secret);
      const entry = warn.mock.calls.find(([message]) => message === "[validateBundle] command exited non-zero")?.[1];
      expect(entry).toMatchObject({ target: "dev", exitCode: 1, stdoutBytes: Buffer.byteLength(error.stdout), stderrBytes: Buffer.byteLength(error.stderr) });
    } finally {
      warn.mockRestore();
    }
  });

  test("tolerates auth errors when stdout contains valid JSON", async () => {
    const error = Object.assign(new Error("auth failed"), {
      stderr: "Error: cannot configure default credentials",
      stdout: JSON.stringify(createBundle()),
    });

    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => {
          throw error;
        },
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.issues?.[0]?.code).toBe("AUTH_NOT_CONFIGURED");
    expect(result.issues?.[0]?.diagnostics?.[0]?.severity).toBe("warning");
  });

  test("treats an unexplained non-zero exit with valid JSON as a failed check", async () => {
    const error = Object.assign(new Error("warning exit"), {
      stderr: "partial warning",
      stdout: JSON.stringify(createBundle()),
    });

    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => {
          throw error;
        },
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.errorCode).toBe("VALIDATION_FAILED");
  });

  // The CLI stops at its first error and still prints the bundle, with the target only
  // half applied, so the caller falls back to the structural preview.
  describe("a real target the CLI could not finish", () => {
    const failWith = (stderr: string, printed: unknown = createBundle()) => {
      jest.spyOn(console, "warn").mockImplementation(() => {});
      return validateBundleWithDependencies("/workspace/demo", "dev", {
        execFileAsync: async () => {
          throw Object.assign(new Error("exit status 1"), {
            stderr,
            stdout: JSON.stringify(printed),
          });
        },
        resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: "v0.295.0" }),
      });
    };

    test("fails without a login, even though the CLI printed a bundle", async () => {
      const result = await failWith("Error: cannot configure default credentials, please check the docs");

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.errorCode).toBe("AUTH_NOT_CONFIGURED");
      expect(result.error.details).toContain("cannot configure default credentials");
    });

    test("fails on any other CLI error, with the CLI's message as the reason", async () => {
      const result = await failWith(
        "Error: cannot resolve bundle auth configuration: profile NO_SUCH_PROFILE_E2E not found",
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.errorCode).toBe("VALIDATION_FAILED");
      expect(result.error.details).toContain("profile NO_SUCH_PROFILE_E2E not found");
    });

    const pastLogin = (tasks: unknown[]) => ({
      ...createBundle(),
      workspace: { current_user: { userName: "someone@example.com" } },
      resources: { jobs: { sample_job: { name: "Sample Job", tasks } } },
    });

    test("is shown, with the error listed, when the CLI got past login and had nothing left to merge", async () => {
      const result = await failWith(
        "Error: notebook src/nope.py not found",
        pastLogin([{ task_key: "missing", notebook_task: { notebook_path: "src/nope.py" } }]),
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.issues?.[0]?.code).toBe("BUNDLE_DIAGNOSTICS");
      expect(result.issues?.[0]?.diagnostics?.[0]).toMatchObject({
        severity: "error",
        message: "notebook src/nope.py not found",
      });
    });

    test("is shown, with the Python note as a warning, when the CLI stopped at the bundle's Python code", async () => {
      const result = await failWith(
        "Error: Running Python code is not allowed when DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION is set",
        pastLogin([{ task_key: "t", notebook_task: { notebook_path: "src/nb.py" } }]),
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.issues?.[0]?.diagnostics?.[0]).toMatchObject({
        severity: "warning",
        message: expect.stringContaining("Python code (the python section) was not run"),
      });
    });

    test("still fails on a warning alone that isn't code left unrun", async () => {
      const result = await failWith(
        "Warning: something unusual\n",
        pastLogin([{ task_key: "t", notebook_task: { notebook_path: "src/nb.py" } }]),
      );

      expect(result.ok).toBe(false);
    });

    test("fails when the CLI stopped before merging the target's tasks into the base ones", async () => {
      const result = await failWith(
        "Error: no value assigned to required variable run_date.",
        pastLogin([{ task_key: "load" }, { task_key: "load", notebook_task: { notebook_path: "./src/load.py" } }]),
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.details).toContain("no value assigned to required variable run_date");
    });
  });

  test("does not warn for expected probe target failure with valid JSON", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    const debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});
    const error = Object.assign(new Error("probe target failed"), {
      stderr: `Error: ${BUNDLE_PROBE_TARGET}: no such target. Available targets: dev`,
      stdout: JSON.stringify(createBundle()),
    });

    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => {
          throw error;
        },
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.issues).toBeUndefined();
    expect(result.targetOptions).toEqual(["dev"]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledWith(
      "[validateBundle] probe target unavailable; parsing stdout",
      expect.objectContaining({
        cliPath: "databricks",
        bundleDir: path.resolve("/workspace/demo"),
        target: BUNDLE_PROBE_TARGET,
      }),
    );

    warnSpy.mockRestore();
    debugSpy.mockRestore();
  });

  test("maps ETIMEDOUT to a timeout error", async () => {
    const error = Object.assign(new Error("timed out"), {
      code: "ETIMEDOUT",
    });

    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => {
          throw error;
        },
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.errorCode).toBe("VALIDATION_TIMEOUT");
  });

  test("returns validation failure when stdout is not valid JSON", async () => {
    const error = Object.assign(new Error("bad output"), {
      stderr: "json parse failed",
      stdout: "not-json",
    });

    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => {
          throw error;
        },
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.errorCode).toBe("VALIDATION_FAILED");
    expect(result.error.details ?? "").toMatch(/json parse failed/);
  });

  test("does not surface raw command text for probe target only failures", async () => {
    const error = Object.assign(
      new Error(
        `Command failed: databricks bundle validate --output json --target ${BUNDLE_PROBE_TARGET}\nError: ${BUNDLE_PROBE_TARGET}: no such target. Available targets: dev, prod`,
      ),
      {
        stderr: `Error: ${BUNDLE_PROBE_TARGET}: no such target. Available targets: dev, prod`,
        stdout: "",
      },
    );

    const result = await validateBundleWithDependencies(
      "/workspace/demo",
      undefined,
      {
        execFileAsync: async () => {
          throw error;
        },
        resolveDatabricksCli: async () => ({
          ok: true,
          candidate: "databricks",
          versionOutput: "v0.295.0",
        }),
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.errorCode).toBe("VALIDATION_FAILED");
    expect(result.error.error).toBe("Failed to validate Databricks bundle.");
    expect(result.error.details).toBeUndefined();
  });
});

// What CLI v1.22.1 printed for each file in the structural preview (#340).
describe("validateBundleWithDependencies: a bundle with no name", () => {
  const preview = (stdout: string) =>
    validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => {
        throw Object.assign(new Error("probe target failed"), {
          stderr: `Error: ${BUNDLE_PROBE_TARGET}: no such target. Available targets: default`,
          stdout,
        });
      },
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
    });

  test.each([
    ["no bundle mapping", '{"targets":{"dev":{"default":true}},"resources":{"jobs":{"j":{"name":"j"}}}}'],
    ["an empty databricks.yml", '{"targets":{"default":{}}}'],
    ["only bundle:", '{"bundle":null,"targets":{"default":{}}}'],
  ])("is still read, with an empty bundle mapping: %s", async (_case, stdout) => {
    const result = await preview(stdout);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.bundle).toEqual({});
  });

  test("a config the CLI could not load still fails, with the CLI's error", async () => {
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => {
        throw Object.assign(new Error("load failed"), {
          stderr: "Error: failed to load /workspace/demo/databricks.yml: yaml: line 1: did not find expected key\n",
          stdout: "{}",
        });
      },
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.errorCode).toBe("VALIDATION_FAILED");
    expect(result.error.diagnostics?.[0]?.message).toContain("did not find expected key");
  });
});

// CLI v1.28.0 validate accepts these keys and prints each one (#510).
describe("validateBundleWithDependencies: keys that are also JavaScript object names", () => {
  test.each(["__proto__", "constructor", "toString"])("a job, variable and target with the key %s are kept", async (key) => {
    const stdout = JSON.stringify(
      JSON.parse(
        `{"bundle":{"name":"b"},"variables":{"${key}":{"default":"v"}},"targets":{"${key}":{}},"resources":{"jobs":{"${key}":{"name":"odd"},"normal":{"name":"normal"}}}}`,
      ),
    );
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => {
        throw Object.assign(new Error("probe target failed"), {
          stderr: `Error: ${BUNDLE_PROBE_TARGET}: no such target. Available targets: ${key}`,
          stdout,
        });
      },
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const jobs = result.data.resources?.jobs as Record<string, unknown>;
    expect(Object.keys(jobs)).toEqual([key, "normal"]);
    expect(Object.prototype.hasOwnProperty.call(jobs, key)).toBe(true);
    expect((jobs[key] as { name: string }).name).toBe("odd");
    expect(Object.keys(result.data.variables ?? {})).toEqual([key]);
    expect(Object.keys(result.data.targets ?? {})).toEqual([key]);
    // The key is stored as data: no prototype changes, here or on every object.
    expect(Object.getPrototypeOf(jobs)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(result.data.variables)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(result.data.targets)).toBe(Object.prototype);
    expect((Object.prototype as Record<string, unknown>).name).toBeUndefined();
    expect(({} as Record<string, unknown>).default).toBeUndefined();
  });

  // Zod skips a `__proto__` entry without checking it, so the inspector checks it itself.
  // `pipelines` is the control: Zod refuses it, and `__proto__` must be refused the same way.
  test.each(
    ["__proto__", "pipelines"].flatMap((group) => [`"str"`, "null", "[]", "1"].map((value) => [group, value])),
  )("a resource group %s that is %s is refused", async (group, value) => {
    const stdout = `{"bundle":{"name":"b"},"resources":{"${group}":${value},"jobs":{"normal":{"name":"normal"}}}}`;
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => {
        throw Object.assign(new Error("probe target failed"), {
          stderr: `Error: ${BUNDLE_PROBE_TARGET}: no such target. Available targets: default`,
          stdout,
        });
      },
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.errorCode).toBe("VALIDATION_FAILED");
  });

  test("a resource group __proto__ that is an object is kept", async () => {
    const stdout = `{"bundle":{"name":"b"},"resources":{"__proto__":{"x":{"name":"x"}},"jobs":{"normal":{"name":"normal"}}}}`;
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async () => {
        throw Object.assign(new Error("probe target failed"), {
          stderr: `Error: ${BUNDLE_PROBE_TARGET}: no such target. Available targets: default`,
          stdout,
        });
      },
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.data.resources ?? {})).toEqual(["__proto__", "jobs"]);
    expect(Object.getPrototypeOf(result.data.resources)).toBe(Object.prototype);
  });
});

describe("validateBundleWithDependencies: large output and time limits", () => {
  const cli = async () => ({ ok: true as const, candidate: "databricks", versionOutput: undefined });

  test("allows far more than Node's 1 MiB default, but a bounded amount", async () => {
    let maxBuffer: number | undefined;
    await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: async (_file, _args, options) => {
        maxBuffer = options?.maxBuffer;
        return { stdout: JSON.stringify(createBundle()), stderr: "" };
      },
      resolveDatabricksCli: cli,
    });
    expect(maxBuffer).toBe(MAX_CLI_OUTPUT_BYTES);
    expect(MAX_CLI_OUTPUT_BYTES).toBeGreaterThanOrEqual(16 * 1024 * 1024);
  });

  test("says the output was too large, instead of a generic failure", async () => {
    // A real child that prints more than the limit allows.
    const run = promisify(execFile);
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: (_file, _args, options) =>
        run(process.execPath, ["-e", "process.stdout.write('x'.repeat(4096))"], { ...options, cwd: undefined, maxBuffer: 1024 }),
      resolveDatabricksCli: cli,
    });
    expect(result.ok ? undefined : result.error.errorCode).toBe("VALIDATION_OUTPUT_TOO_LARGE");
  });

  test("a CLI stopped at the time limit is a timeout, not a generic failure", async () => {
    // execFile kills a child at its timeout: the error has `killed`, not ETIMEDOUT.
    const run = promisify(execFile);
    const result = await validateBundleWithDependencies("/workspace/demo", undefined, {
      execFileAsync: (_file, _args, options) =>
        run(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { ...options, cwd: undefined, timeout: 100 }),
      resolveDatabricksCli: cli,
    });
    expect(result.ok ? undefined : result.error.errorCode).toBe("VALIDATION_TIMEOUT");
  });
});

describe("validateBundleWithDependencies: time limit per mode", () => {
  const cli = async () => ({ ok: true as const, candidate: "databricks", versionOutput: undefined });

  test("a real target gets a shorter limit than the structural preview", async () => {
    const limits: Record<string, number | undefined> = {};
    for (const target of [undefined, "dev"]) {
      await validateBundleWithDependencies("/workspace/demo", target, {
        execFileAsync: async (_file, _args, options) => {
          limits[target ?? "preview"] = options?.timeout;
          return { stdout: JSON.stringify(createBundle()), stderr: "" };
        },
        resolveDatabricksCli: cli,
      });
    }
    expect(limits).toEqual({ preview: PREVIEW_TIMEOUT_MS, dev: REAL_TARGET_TIMEOUT_MS });
    expect(REAL_TARGET_TIMEOUT_MS).toBeLessThan(PREVIEW_TIMEOUT_MS);
  });

  // A short limit keeps the next test quick; the test above checks the extension uses 15 s.
  const LIMIT_MS = 1_500;
  test("a real target that hangs stops at its limit and says how long it waited", async () => {
    // A real child that never answers, stopped by the real limit passed to execFile.
    const run = promisify(execFile);
    const started = Date.now();
    const result = await validateBundleWithDependencies("/workspace/demo", "dev", {
      execFileAsync: (_file, _args, options) =>
        run(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { ...options, cwd: undefined }),
      resolveDatabricksCli: cli,
      realTargetTimeoutMs: LIMIT_MS,
    });
    const waited = Date.now() - started;
    expect(result.ok ? undefined : result.error.errorCode).toBe("VALIDATION_TIMEOUT");
    expect(result.ok ? undefined : result.error.error).toBe(
      `Databricks bundle validation timed out after ${LIMIT_MS / 1000} seconds.`,
    );
    expect(waited).toBeGreaterThanOrEqual(LIMIT_MS - 500);
    expect(waited).toBeLessThan(LIMIT_MS + 5_000);
  }, LIMIT_MS + 10_000);

  test("a real target the bundle doesn't have is reported, even after a warning (#348)", async () => {
    const stderr = [
      "Warning: expected sequence, found string",
      "  at targets.odd.resources.jobs.nightly.tasks",
      "  in databricks.yml:14:18",
      "",
      "Error: prdo: no such target. Available targets: dev, odd",
    ].join("\n");
    const error = Object.assign(new Error(`Command failed: databricks bundle validate\n${stderr}`), { stderr, stdout: JSON.stringify(createBundle()) });

    const result = await validateBundleWithDependencies("/workspace/demo", "prdo", {
      execFileAsync: async () => {
        throw error;
      },
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: "v1.27.0" }),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.diagnostics?.map((d) => `${d.severity}: ${d.message}`)).toEqual([
      "warning: expected sequence, found string",
      "error: prdo: no such target. Available targets: dev, odd",
    ]);
    expect(result.error.details).toContain("prdo: no such target");
  });
});

describe("a value the CLI prints in its own error", () => {
  const line = 'Error: cannot convert string field to dynamic type "map": src="[redacted]" ref=map[string]interface {}{"note":"two\\nlines", "password":"made-up-value"}';
  test.each([
    ["in what the CLI wrote", line, "Command failed"],
    ["beside another error, which stays", `${line}\nError: notebook ./gone.py not found\n`, "Command failed"],
    ["in the message of the failed command", "", `Command failed: databricks bundle validate\n${line}`],
  ])("is left out everywhere: %s", async (_, stderr, message) => {
    const result = await validateBundleWithDependencies("/workspace/demo", "dev", {
      resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: undefined }),
      execFileAsync: async () => { throw Object.assign(new Error(message), { code: 1, stdout: "", stderr }); },
    });
    expect(result.ok).toBe(false);
    const text = JSON.stringify(result);
    expect(text).toContain("cannot convert string field to dynamic type");
    expect(text).not.toContain("made-up-value");
    expect(text).not.toContain("password");
    expect(text.includes("./gone.py")).toBe(stderr.includes("./gone.py"));
  });
});
