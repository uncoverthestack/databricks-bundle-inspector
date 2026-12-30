/**
 * `info` is the CLI's `Recommendation:` (`diag.Recommendation` in `libs/diag/severity.go`):
 * advice, not a fault, which the inspector shows as a note.
 */
export interface BundleDiagnostic {
  severity: "warning" | "error" | "info";
  message: string;
  path?: string;
  line?: number;
  column?: number;
  /** Bundle config path the diagnostic applies to, e.g. `resources.jobs.my_job`. */
  yamlPath?: string;
}

const YAML_PATH_RE = /^\s+at (\S+)$/;
const LOCATION_RE = /^\s+in (.+):(\d+):(\d+)$/;
const FAILED_LOAD_YAML_LOC_RE = /^failed to load (.+?): yaml \((.+?):(\d+):(\d+)\):/;
const FAILED_LOAD_YAML_LINE_RE = /^failed to load (.+?): yaml: line (\d+):/;
/**
 * A YAML error with no line of its own, such as `invalid leading UTF-8 octet` for a file saved as
 * Windows-1252 (#1423), or `unmarshal errors:`, whose lines come below it.
 */
const FAILED_LOAD_YAML_RE = /^failed to load (.+?): yaml: /;
/** The one message that ends with its place, with no `in` line of its own (bundle/config/mutator/environments_compat.go, #1358). */
const ENVIRONMENTS_AND_TARGETS_RE = /^(both 'environments' and 'targets' are specified; only 'targets' should be used): (.+):(\d+):(\d+)$/;
const DETAIL_LINE_RE = /^\s+line (\d+):/;
/** `define a single job in a file with the .job.yml extension.` (bundle/config/loader/process_include.go) */
const SINGLE_RESOURCE_RE = /^define a single (.+) in a file with the \.(\w+)\.ya?ml extension\.$/;
const RESOURCE_LIST_HEADER = "The following resources are defined or configured in this file:";
const RESOURCE_LIST_LINE_RE = /^\s+- .+ \((\w*)\)$/;
/**
 * The CLI's note about its own age, printed as a warning by every command once the build is six
 * months old (cmd/root/stale_version.go, CLI v1.20.0 and later). It isn't about the bundle (#1383).
 */
const OLD_CLI_RE = /^this version of the Databricks CLI was built on \S+ and is more than \d+ months old\b/;
const AVAILABLE_TARGETS_RE = /Available targets:\s*(.+)$/i;

export function parseAvailableTargets(stderr: string): string[] {
  const targets = new Set<string>();

  for (const line of stderr.split("\n")) {
    const match = AVAILABLE_TARGETS_RE.exec(line);
    if (!match?.[1]) continue;

    for (const target of match[1].split(",")) {
      const normalized = target.trim();
      if (normalized) targets.add(normalized);
    }
  }

  return [...targets];
}

/**
 * The CLI's advice on a file named for one resource, with what it found put first. The CLI
 * gives the same advice for two jobs in a `.job.yml` file, a job next to a pipeline, and a
 * job in a `.pipeline.yml` file, so the list it prints below decides which is said. Without
 * that list the CLI's text stays as it is.
 */
function explainSingleResource(message: string, following: string[]): string {
  const match = SINGLE_RESOURCE_RE.exec(message);
  if (!match) return message;
  const start = following.findIndex((line) => line.trim() !== "");
  if (following[start]?.trim() !== RESOURCE_LIST_HEADER) return message;

  const types: string[] = [];
  for (const line of following.slice(start + 1)) {
    const type = RESOURCE_LIST_LINE_RE.exec(line)?.[1];
    if (type === undefined) break;
    types.push(type);
  }

  const advice = `D${message.slice(1)}`;
  if (types.filter((type) => type === match[2]).length > 1) {
    return `You have defined more than one ${match[1]} in this file. ${advice}`;
  }
  if (types.some((type) => type !== match[2])) {
    return `You have defined another type of resource in this file. ${advice}`;
  }
  return message;
}

/**
 * Parses the stderr output of `databricks bundle validate` into structured
 * diagnostics, filtering out the expected probe-target error.
 *
 * Each diagnostic is an `Error:`, `Warning:` or `Recommendation:` line followed by
 * indented detail lines:
 *   Warning: unknown field: bogus_field
 *     at resources.jobs.my_job
 *     in resources/jobs.yml:5:7
 *        resources/other.yml:4:7
 *
 * The `at` line is only present for diagnostics scoped to a config path.
 * When several locations are listed, the first one is used.
 *
 * The probe target produces a "no such target" error that is not a real
 * bundle problem and is always filtered out.
 *
 * @param stderr The full stderr string from `databricks bundle validate`.
 * @param probeTarget The synthetic target name used to trigger validate without auth
 *   (e.g. `"__bundle_inspector_probe__"`). Lines referencing this target are filtered out.
 * @returns Structured diagnostics with severity, message, and optional file location.
 */
export function parseBundleDiagnostics(
  stderr: string,
  probeTarget: string,
): BundleDiagnostic[] {
  const lines = stderr.split("\n");
  const diagnostics: BundleDiagnostic[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    let severity: BundleDiagnostic["severity"] | undefined;
    let message: string | undefined;

    if (trimmed.startsWith("Warning: ")) {
      severity = "warning";
      message = trimmed.slice("Warning: ".length);
    } else if (trimmed.startsWith("Error: ")) {
      severity = "error";
      message = trimmed.slice("Error: ".length);
    } else if (trimmed.startsWith("Recommendation: ")) {
      // Printed in the same run as warnings and errors, including the structural preview's
      // (checked on CLI v1.28.0: a .job.yml file defining two jobs).
      severity = "info";
      message = trimmed.slice("Recommendation: ".length);
    } else {
      continue;
    }

    if (severity === "error" && message.includes(`${probeTarget}: no such target`)) {
      continue;
    }
    if (severity === "warning" && OLD_CLI_RE.test(message)) continue;

    const diagnostic: BundleDiagnostic = { severity, message };

    const yamlLocMatch = FAILED_LOAD_YAML_LOC_RE.exec(message);
    const bothMatch = ENVIRONMENTS_AND_TARGETS_RE.exec(message);
    if (bothMatch?.[1] !== undefined && bothMatch[2] !== undefined) {
      diagnostic.message = bothMatch[1];
      diagnostic.path = bothMatch[2];
      diagnostic.line = parseInt(bothMatch[3] ?? "0", 10);
      diagnostic.column = parseInt(bothMatch[4] ?? "0", 10);
    } else if (yamlLocMatch?.[2] !== undefined) {
      diagnostic.path = yamlLocMatch[2];
      diagnostic.line = parseInt(yamlLocMatch[3] ?? "0", 10);
      diagnostic.column = parseInt(yamlLocMatch[4] ?? "0", 10);
    } else {
      const yamlLineMatch = FAILED_LOAD_YAML_LINE_RE.exec(message);
      if (yamlLineMatch?.[1] !== undefined) {
        diagnostic.path = yamlLineMatch[1];
        diagnostic.line = parseInt(yamlLineMatch[2] ?? "0", 10);
      } else {
        const yamlFile = FAILED_LOAD_YAML_RE.exec(message)?.[1];
        if (yamlFile !== undefined) diagnostic.path = yamlFile;
      }
    }

    // Consume the indented detail block that belongs to this diagnostic.
    while (/^\s+\S/.test(lines[i + 1] ?? "")) {
      const detail = lines[++i] ?? "";
      const yamlPathMatch = YAML_PATH_RE.exec(detail);
      if (yamlPathMatch?.[1] !== undefined && diagnostic.yamlPath === undefined) {
        diagnostic.yamlPath = yamlPathMatch[1];
        continue;
      }
      const locationMatch = LOCATION_RE.exec(detail);
      if (locationMatch?.[1] !== undefined && diagnostic.path === undefined) {
        diagnostic.path = locationMatch[1];
        diagnostic.line = parseInt(locationMatch[2] ?? "0", 10);
        diagnostic.column = parseInt(locationMatch[3] ?? "0", 10);
        continue;
      }
      const detailLineMatch = DETAIL_LINE_RE.exec(detail);
      if (detailLineMatch?.[1] !== undefined && diagnostic.line === undefined) {
        diagnostic.line = parseInt(detailLineMatch[1], 10);
      }
    }

    if (severity === "info") {
      diagnostic.message = explainSingleResource(message, lines.slice(i + 1));
    }

    diagnostics.push(diagnostic);
  }

  return diagnostics;
}
