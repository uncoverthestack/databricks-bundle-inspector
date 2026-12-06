/**
 * Extracts the Databricks CLI semantic version from command output.
 *
 * Expects output that may contain a version string such as `v0.295.0`.
 *
 * @param stdout Standard output produced by the Databricks CLI version command.
 * @returns The matched version string if found, otherwise `undefined`.
 */
export function extractDatabricksVersion(stdout: string): string | undefined {
  const match = stdout.match(/v\d+\.\d+\.\d+(?:-dev(?:[+.][\w.-]+)?)?/);
  return match ? match[0] : undefined;
}

/**
 * Checks whether version command output appears to come from the Databricks CLI.
 *
 * @param output Combined command output to inspect, usually stdout or stdout plus stderr.
 * @returns `true` if the output contains `Databricks CLI`; otherwise `false`.
 */
export function isDatabricksCliVersionOutput(output: string): boolean {
  return output.includes("Databricks CLI");
}

/**
 * The version of the legacy `databricks-cli` pip package, from what it prints for
 * `--version`: `Version 0.18.0` (`databricks_cli/version.py`, tag 0.18.0). Its versions
 * end at 0.18; the Databricks CLI started at 0.100 and prints "Databricks CLI".
 */
export function legacyCliVersion(output: string): string | undefined {
  const match = /^Version (0\.\d+\.\d+)\s*$/.exec(output.trim());
  if (!match) return undefined;
  const minor = Number(match[1]!.split(".")[1]);
  return minor <= 18 ? match[1] : undefined;
}

/**
 * A CLI version as telemetry sends it: `major.minor` only (`v1.21.0` is `1.21`), and
 * nothing for anything that isn't a plain version, so no other text is ever sent.
 */
export function telemetryCliVersion(version: string | undefined): string | undefined {
  const match = /^v?(\d{1,3})\.(\d{1,4})\.\d+$/.exec(version?.trim() ?? "");
  return match ? `${Number(match[1])}.${Number(match[2])}` : undefined;
}

/** The oldest Databricks CLI the inspector is tested with (see .github/workflows/cli-compat.yml). */
export const MIN_SUPPORTED_CLI_VERSION = "v0.299.0";

function versionParts(version: string): number[] | undefined {
  const match = version.match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1, 4).map(Number) : undefined;
}

/**
 * Whether `version` is `minimum` or newer, such as `v1.24.0` against `v1.24.0`.
 *
 * @returns `undefined` when either version can't be read.
 */
export function isAtLeastVersion(version: string, minimum: string): boolean | undefined {
  const parts = versionParts(version);
  const min = versionParts(minimum);
  if (!parts || !min) return undefined;
  for (let i = 0; i < 3; i += 1) {
    if (parts[i]! !== min[i]!) return parts[i]! > min[i]!;
  }
  return true;
}

/**
 * Whether a Databricks CLI version is older than {@link MIN_SUPPORTED_CLI_VERSION}.
 *
 * @param version A version such as `v0.250.0`, as returned by {@link extractDatabricksVersion}.
 * @returns `false` when the version is missing or can't be read, so nothing is claimed.
 */
export function isOlderThanSupported(version: string | undefined): boolean {
  if (/^v?0\.0\.0-dev(?:$|[+.])/.test(version ?? "")) return false;
  const parts = version ? versionParts(version) : undefined;
  const minimum = versionParts(MIN_SUPPORTED_CLI_VERSION)!;
  if (!parts) return false;
  for (let i = 0; i < 3; i++) {
    if (parts[i]! !== minimum[i]!) return parts[i]! < minimum[i]!;
  }
  return false;
}
