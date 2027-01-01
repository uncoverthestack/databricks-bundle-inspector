import { execFile } from "child_process";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { VERSION_TIMEOUT_MS } from "../databricksCli/processRunner.js";
import { resolveCurrentDatabricksCli } from "../databricksCli/validateDatabricksCli.js";
import { bundleCliEnv, explainCodeNotRun, isRestrictedExecutionError, privateBundleTempDir } from "../databricksCli/restrictedExecution.js";
import type {
  CliProblem,
  CliResolutionFailure,
  VerifiedDatabricksCli,
} from "../databricksCli/validateDatabricksCli.js";
import { legacyCliVersion } from "../databricksCli/parsing.js";
import {
  parseAvailableTargets,
  parseBundleDiagnostics,
} from "./parseBundleDiagnostics.js";
import { cliAppliedTarget } from "./targetApplied.js";
import { isAuthDiagnostic } from "./authDiagnostics.js";
export {
  extractBundleGraph,
  extractResourceNodes,
} from "./graph/bundleGraph.js";
export type { BundleDiagnostic } from "./parseBundleDiagnostics.js";

export const BUNDLE_PROBE_TARGET = "__bundle_inspector_probe__";

export const execFileAsync = promisify(execFile);

type ExecFileResult = {
  stdout: string;
  stderr: string;
};

type ExecFileLike = (
  file: string,
  args: string[],
  options?: {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    env?: NodeJS.ProcessEnv;
  },
) => Promise<ExecFileResult>;

/**
 * The most output `bundle validate` may print. Node's default is 1 MiB, which a bundle of
 * about 1,000 tasks with long descriptions already exceeds (1.3 MB, CLI 1.21.0); a
 * 10,000-task bundle prints about 13 MB. Bounded, so a runaway CLI can't use up memory.
 */
export const MAX_CLI_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * How long `bundle validate` may run. The structural preview needs no network and the
 * first run can be slow, so it gets longer. A real target normally answers in a few
 * seconds (under 3 in the e2e runs); one that hangs, such as behind a proxy or VPN that
 * drops the connection, falls back to the preview after this instead of after 30s. 15s leaves
 * room for a slow login or network without making a hang feel stuck.
 */
export const PREVIEW_TIMEOUT_MS = 30_000;
export const REAL_TARGET_TIMEOUT_MS = 15_000;

interface ValidateBundleDependencies {
  execFileAsync: ExecFileLike;
  resolveDatabricksCli: () => Promise<
    VerifiedDatabricksCli | CliResolutionFailure
  >;
  /** How long a real target may take: shorter in tests, longer for the command-line tool. */
  realTargetTimeoutMs?: number;
  /** The folder for the CLI's working files, when the caller made one of its own. */
  tempDir?: string;
}

export interface BundleError {
  bundleDir: string;
  bundleName: string;
  error: string;
  errorCode?: string;
  /** Set with `CLI_NOT_FOUND`: why no Databricks CLI could be used. */
  cliProblem?: CliProblem;
  /** With `not_databricks_cli`: what that other program printed for `--version`. */
  cliVersionOutput?: string;
  details?: string;
  diagnostics?: import("./parseBundleDiagnostics.js").BundleDiagnostic[];
}

export interface ValidationIssue {
  code: string;
  message: string;
  details?: string;
  diagnostics?: import("./parseBundleDiagnostics.js").BundleDiagnostic[];
}

export type BundleResult =
  | {
      ok: true;
      data: ParsedBundleConfig;
      issues?: ValidationIssue[];
      targetOptions?: string[];
      /** The version of the CLI that validated, such as `v1.24.0`, when it could be read. */
      cliVersion?: string;
    }
  | {
      ok: false;
      error: BundleError;
      data?: ParsedBundleConfig;
      targetOptions?: string[];
    };

// Fix #5: Runtime schema validation with Zod.
// JSON.parse produces `unknown` at runtime; the `as ParsedBundleConfig` cast
// is a compile-time fiction. This schema validates the minimum shape required
// before we pass data into the rest of the extension.
// Zod v4 requires both key and value schemas for z.record().
const ParsedBundleConfigSchema = z
  .object({
    // The CLI deploys without a name when a target sets workspace.root_path, and an
    // empty `bundle:` comes out as null (#340). buildInspectorIssues says when it fails.
    bundle: z
      .object({
        name: z.string().optional(),
      })
      .loose()
      .nullish()
      .transform((bundle) => bundle ?? {}),
    resources: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .optional(),
    variables: z.record(z.string(), z.unknown()).optional(),
    targets: z.record(z.string(), z.unknown()).optional(),
    sync: z.unknown().optional(),
    artifacts: z.unknown().optional(),
    include: z.array(z.string()).optional(),
    workspace: z.unknown().optional(),
  })
  .passthrough();

function parseBundleConfig(
  raw: unknown,
): { ok: true; data: ParsedBundleConfig } | { ok: false; error: string } {
  // A config the CLI could not load prints as `{}`. A loaded one has `bundle` for a target,
  // and `targets` in the structural preview, where the CLI adds `default` if there are none.
  const loaded = raw as { bundle?: unknown; targets?: unknown } | null;
  if (loaded?.bundle === undefined && loaded?.targets === undefined) {
    return { ok: false, error: "bundle: the Databricks CLI output has neither bundle nor targets" };
  }
  const result = ParsedBundleConfigSchema.safeParse(raw);
  if (!result.success) {
    return {
      ok: false,
      error: result.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    };
  }
  // Zod builds each record into a new object and skips a key named `__proto__`, on purpose,
  // so that key cannot change the new object's prototype. A job with that key vanished (#510).
  // Keep the CLI's own objects, where JSON.parse stores `__proto__` as an ordinary key;
  // `bundle` is the only field the schema changes. Zod never checked the skipped entry, so
  // check it here: a resource group must be an object like any other.
  const resources = (raw as { resources?: unknown }).resources;
  if (resources !== null && typeof resources === "object" && Object.hasOwn(resources, "__proto__")) {
    const group = (resources as Record<string, unknown>)["__proto__"];
    if (group === null || typeof group !== "object" || Array.isArray(group)) {
      return { ok: false, error: "resources.__proto__: expected record" };
    }
  }
  return { ok: true, data: { ...(raw as Record<string, unknown>), bundle: result.data.bundle } as ParsedBundleConfig };
}

export function cliNotFoundMessage(failure: CliResolutionFailure): string {
  switch (failure.problem) {
    case "configured_path_invalid":
      return `The databricksBundleInspector.cliPath setting ("${failure.configuredPath}") is not a working Databricks CLI, and none was found on your PATH. Fix the setting or install the Databricks CLI.`;
    case "not_databricks_cli": {
      const legacy = legacyCliVersion(failure.versionOutput ?? "");
      if (legacy) {
        return `The "databricks" command on your PATH is the legacy databricks-cli pip package (${legacy}), which can't check bundles. Install the Databricks CLI.`;
      }
      const printed = failure.versionOutput?.trim().slice(0, 60);
      return `The "databricks" command on your PATH is not the Databricks CLI${printed ? ` (it printed "${printed}")` : ""}. Install the Databricks CLI.`;
    }
    case "no_answer":
      return `This bundle hasn't been checked yet. The Databricks CLI took more than ${VERSION_TIMEOUT_MS / 1000} seconds to start. Try again in a moment.`;
    case "not_installed":
      return "Databricks CLI not found. Just installed it? Restart VS Code. Otherwise, locate it.";
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return withoutPrintedValue(error.message);
  }
  return String(error);
}

function wasKilled(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { killed?: unknown }).killed === true;
}

/** How a CLI run failed, without its output: exit code, Node error code, signal. */
function failureSummary(error: unknown): { exitCode?: number; errorCode?: string; signal?: string; killed?: boolean } {
  if (typeof error !== "object" || error === null) return {};
  const { code, signal, killed } = error as { code?: unknown; signal?: unknown; killed?: unknown };
  return {
    ...(typeof code === "number" ? { exitCode: code } : {}),
    ...(typeof code === "string" ? { errorCode: code } : {}),
    ...(typeof signal === "string" ? { signal } : {}),
    ...(killed === true ? { killed } : {}),
  };
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === code
  );
}

function extractStdout(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "stdout" in error &&
    typeof (error as { stdout?: unknown }).stdout === "string"
  ) {
    return (error as { stdout: string }).stdout;
  }
  return undefined;
}

/** The CLI's words without the value it couldn't write out, which it prints whole at the end of the line. */
const withoutPrintedValue = (text: string): string => text.replace(/(cannot convert string field to dynamic type "[^"\n]*")[^\r\n]*/g, "$1");

function extractStderr(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "stderr" in error &&
    typeof (error as { stderr?: unknown }).stderr === "string"
  ) {
    return withoutPrintedValue((error as { stderr: string }).stderr);
  }
  return undefined;
}

function isAuthError(stderr?: string): boolean {
  return Boolean(stderr?.includes("cannot configure default credentials"));
}

function isExpectedProbeTargetFailure(
  target: string | undefined,
  stderr?: string,
): boolean {
  const effectiveTarget = target ?? BUNDLE_PROBE_TARGET;
  return (
    effectiveTarget === BUNDLE_PROBE_TARGET &&
    Boolean(stderr?.includes(`${BUNDLE_PROBE_TARGET}: no such target`))
  );
}

/**
 * Validates a Databricks bundle by running `databricks bundle validate --output json`.
 *
 * Uses a synthetic probe target by default so the CLI produces bundle JSON without
 * requiring valid workspace authentication.
 *
 * @param bundleDir Absolute or relative path to the directory containing `databricks.yml`.
 * @param target Deployment target to validate against. Defaults to the probe target.
 * @param configuredCliPath Optional user-configured CLI path from extension settings.
 * @param profile Optional `~/.databrickscfg` profile from extension settings, used for real targets.
 * @param options `realTargetTimeoutMs`: how long a real target may take. The extension keeps
 *   {@link REAL_TARGET_TIMEOUT_MS} so the graph stays responsive; CI can wait longer.
 * @returns A {@link BundleResult} that is either `ok` with parsed bundle data and any
 *   diagnostics, or `!ok` with a structured error.
 */
export async function validateBundle(
  bundleDir: string,
  target?: string,
  configuredCliPath?: string,
  profile?: string,
  options: { realTargetTimeoutMs?: number } = {},
): Promise<BundleResult> {
  return validateBundleWithDependencies(
    bundleDir,
    target,
    {
      execFileAsync,
      // The version asked at each check, so an update in a terminal is seen (#855).
      resolveDatabricksCli: () => resolveCurrentDatabricksCli(configuredCliPath),
      ...(options.realTargetTimeoutMs !== undefined ? { realTargetTimeoutMs: options.realTargetTimeoutMs } : {}),
    },
    profile,
  );
}

/**
 * Testable core of {@link validateBundle} with injectable dependencies.
 *
 * @param bundleDir Absolute or relative path to the directory containing `databricks.yml`.
 * @param target Deployment target to validate against. Defaults to {@link BUNDLE_PROBE_TARGET}.
 * @param dependencies Injected `execFileAsync` and `resolveDatabricksCli` implementations.
 * @param profile Optional `~/.databrickscfg` profile, passed for real targets only.
 * @returns A {@link BundleResult} that is either `ok` with parsed bundle data and any
 *   diagnostics, or `!ok` with a structured error.
 */
export async function validateBundleWithDependencies(
  bundleDir: string,
  target: string | undefined = BUNDLE_PROBE_TARGET,
  dependencies: ValidateBundleDependencies,
  profile?: string,
): Promise<BundleResult> {
  const resolvedBundleDir = path.resolve(bundleDir);
  const bundleName = path.basename(resolvedBundleDir);

  console.log("[validateBundle] running preflight check");

  const cliResult = await dependencies.resolveDatabricksCli();

  if (!cliResult.ok) {
    return {
      ok: false,
      error: {
        bundleDir: resolvedBundleDir,
        bundleName,
        error: cliNotFoundMessage(cliResult),
        errorCode: "CLI_NOT_FOUND",
        cliProblem: cliResult.problem,
        ...(cliResult.versionOutput !== undefined ? { cliVersionOutput: cliResult.versionOutput } : {}),
      },
    };
  }
  const cliPath = cliResult.candidate;
  const cliVersion = cliResult.versionOutput;
  const versionField = cliVersion ? { cliVersion } : {};
  // Only the probe target's own "no such target" error is dropped. A real target that doesn't
  // exist is a real error, which the command-line tool's --target must report (#348).
  const readDiagnostics = (stderr: string, stdout?: string) =>
    explainCodeNotRun(parseBundleDiagnostics(stderr, BUNDLE_PROBE_TARGET), resolvedBundleDir, stdout);
  const args = ["bundle", "validate", "--output", "json"];
  // // TODO: revisit as we are hardcoding target, instead check if target was needed and then pass dev
  if (target) {
    args.push("--target", target);
  }
  // A real target may need a login. With several profiles for the same host the CLI
  // refuses to pick one, so the user can name it. The structural preview needs none.
  const trimmedProfile = profile?.trim();
  if (target && target !== BUNDLE_PROBE_TARGET && trimmedProfile) {
    args.push("--profile", trimmedProfile);
  }

  const timeout =
    target && target !== BUNDLE_PROBE_TARGET
      ? dependencies.realTargetTimeoutMs ?? REAL_TARGET_TIMEOUT_MS
      : PREVIEW_TIMEOUT_MS;

  try {
    const { stdout, stderr } = await dependencies.execFileAsync(cliPath, args, {
      cwd: resolvedBundleDir,
      timeout,
      maxBuffer: MAX_CLI_OUTPUT_BYTES,
      // Never let the CLI run scripts or Python that the bundle defines, or write
      // its working files into the bundle folder.
      env: bundleCliEnv(resolvedBundleDir, process.env, dependencies.tempDir ?? privateBundleTempDir(resolvedBundleDir)),
    });

    const parsed = parseBundleConfig(JSON.parse(stdout));
    if (!parsed.ok) {
      return {
        ok: false,
        error: {
          bundleDir: resolvedBundleDir,
          bundleName,
          error: "Databricks CLI returned an unexpected bundle shape.",
          errorCode: "INVALID_BUNDLE_SHAPE",
          details: parsed.error,
        },
      };
    }

    const diagnostics = await readDiagnostics(stderr ?? "", stdout);
    const targetOptions = parseAvailableTargets(stderr ?? "");
    const issues =
      diagnostics.length > 0
        ? [
            {
              code: "BUNDLE_DIAGNOSTICS",
              message: "Databricks CLI reported bundle diagnostics.",
              diagnostics,
            },
          ]
        : undefined;

    return {
      ok: true,
      data: parsed.data,
      ...versionField,
      ...(issues ? { issues } : {}),
      ...(targetOptions.length > 0 ? { targetOptions } : {}),
    };
  } catch (error: unknown) {
    const stdout = extractStdout(error);
    const stderr = extractStderr(error);
    const expectedProbeTargetFailure = isExpectedProbeTargetFailure(
      target,
      stderr,
    );

    if (expectedProbeTargetFailure) {
      console.debug("[validateBundle] probe target unavailable; parsing stdout", {
        cliPath,
        bundleDir: resolvedBundleDir,
        target,
      });
    } else {
      // Not the CLI's output or error text: on a failed check either can hold the resolved
      // bundle, variable values included, and VS Code keeps this log on disk (#318).
      console.warn("[validateBundle] command exited non-zero", {
        cliPath,
        bundleDir: resolvedBundleDir,
        target,
        ...failureSummary(error),
        stdoutBytes: Buffer.byteLength(stdout ?? ""),
        stderrBytes: Buffer.byteLength(stderr ?? ""),
      });
    }

    if (hasErrorCode(error, "ENOENT")) {
      return {
        ok: false,
        error: {
          bundleDir: resolvedBundleDir,
          bundleName,
          error: "Databricks CLI could not be executed from the resolved path.",
          errorCode: "CLI_NOT_EXECUTABLE",
          details: getErrorMessage(error),
        },
      };
    }

    // Node stops the CLI at the output limit; what was read is cut off, so not JSON.
    if (hasErrorCode(error, "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")) {
      return {
        ok: false,
        error: {
          bundleDir: resolvedBundleDir,
          bundleName,
          error: `The Databricks CLI's output for this bundle is larger than ${MAX_CLI_OUTPUT_BYTES / 1024 / 1024} MB, so the inspector can't read it.`,
          errorCode: "VALIDATION_OUTPUT_TOO_LARGE",
          details: getErrorMessage(error),
        },
      };
    }

    // execFile stops the CLI at the time limit by killing it: the error then has
    // `killed`, not the ETIMEDOUT code. Nothing else kills it.
    if (hasErrorCode(error, "ETIMEDOUT") || wasKilled(error)) {
      return {
        ok: false,
        error: {
          bundleDir: resolvedBundleDir,
          bundleName,
          error: `Databricks bundle validation timed out after ${timeout / 1000} seconds.`,
          errorCode: "VALIDATION_TIMEOUT",
          details: getErrorMessage(error),
        },
      };
    }

    // The CLI stops at its first error and still prints the bundle as far as it got. For a
    // real target that is shown only when the target was applied (see cliAppliedTarget), with
    // the error listed. Otherwise, as without a login, it counts as failed, so the caller falls
    // back to the structural preview with this error as the reason.
    const inspectsRealTarget = (target ?? BUNDLE_PROBE_TARGET) !== BUNDLE_PROBE_TARGET;

    const exitCode = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    const signalled = typeof error === "object" && error !== null && "signal" in error && !!error.signal;
    const ordinaryExit = !signalled && (exitCode === 1 || exitCode === undefined);
    if (ordinaryExit && !inspectsRealTarget && isAuthError(stderr) && stdout?.trim()) {
      try {
        const parsed = parseBundleConfig(JSON.parse(stdout));
        if (parsed.ok) {
          const diagnostics = (
            await readDiagnostics(stderr ?? "", stdout)
          ).map((diagnostic) => ({
            ...diagnostic,
            severity: isAuthDiagnostic(diagnostic) ? "warning" as const : diagnostic.severity,
          }));
          const targetOptions = parseAvailableTargets(stderr ?? "");
          return {
            ok: true,
            data: parsed.data,
            ...versionField,
            issues: [
              {
                code: "AUTH_NOT_CONFIGURED",
                message: "Databricks authentication is not configured.",
                details: stderr?.trim() ?? "",
                diagnostics,
              },
            ],
            ...(targetOptions.length > 0 ? { targetOptions } : {}),
          };
        }
      } catch {
        // fall through to failure
      }
    }

    // Preserve explicit preview coverage limits as warnings. Arbitrary nonzero exits
    // are not evidence of a completed check, even if stdout contains a bundle.
    const restrictedPreview = !inspectsRealTarget && isRestrictedExecutionError(stderr);
    if (ordinaryExit && stdout?.trim() && (expectedProbeTargetFailure || restrictedPreview || inspectsRealTarget)) {
      try {
        const raw: unknown = JSON.parse(stdout);
        const parsed = parseBundleConfig(raw);
        if (parsed.ok && (!inspectsRealTarget || cliAppliedTarget(raw))) {
          const diagnostics = await readDiagnostics(stderr ?? "", stdout);
          // Code the inspector didn't let the CLI run (a bundle's Python or scripts) is the
          // reason the CLI stopped, though it is shown as a warning: the target is still shown.
          const explained =
            isRestrictedExecutionError(stderr) || diagnostics.some((diagnostic) => diagnostic.severity === "error");
          if (inspectsRealTarget && !explained) {
            throw new Error("No diagnostic explains the failed target validation");
          }
          const targetOptions = parseAvailableTargets(stderr ?? "");
          const issues =
            diagnostics.length > 0
              ? [
                  {
                    code: "BUNDLE_DIAGNOSTICS",
                    message: "Databricks CLI reported bundle diagnostics.",
                    diagnostics,
                  },
                ]
              : undefined;
          return {
            ok: true,
            data: parsed.data,
            ...versionField,
            ...(issues ? { issues } : {}),
            ...(targetOptions.length > 0 ? { targetOptions } : {}),
          };
        }
      } catch {
        // stdout is not valid JSON, fall through to error
      }
    }

    const diagnostics = await readDiagnostics(stderr ?? "", stdout);
    const targetOptions = parseAvailableTargets(stderr ?? "");
    const filteredStderr = (stderr ?? "")
      .split("\n")
      .filter((line) => !line.includes(`${BUNDLE_PROBE_TARGET}: no such target`))
      .join("\n")
      .trim();
    const fallbackDetails = expectedProbeTargetFailure
      ? undefined
      : getErrorMessage(error);
    const details =
      diagnostics.length > 0
        ? diagnostics
            .map(
              (d) =>
                `${d.severity}: ${d.message}${d.path ? ` in ${d.path}:${d.line ?? 0}:${d.column ?? 0}` : ""}`,
            )
            .join("\n")
        : filteredStderr || fallbackDetails;
    const bundleError: BundleError = {
      bundleDir: resolvedBundleDir,
      bundleName,
      error: "Failed to validate Databricks bundle.",
      errorCode:
        inspectsRealTarget && isAuthError(stderr) ? "AUTH_NOT_CONFIGURED" : "VALIDATION_FAILED",
      ...(details ? { details } : {}),
    };
    if (diagnostics.length > 0) bundleError.diagnostics = diagnostics;
    return {
      ok: false,
      error: bundleError,
      ...(targetOptions.length > 0 ? { targetOptions } : {}),
    };
  }
}
