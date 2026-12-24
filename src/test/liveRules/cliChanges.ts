/**
 * What `bundle validate` says about each probe on two Databricks CLI versions (#744). A check
 * exists because the CLI doesn't catch the mistake; when a release starts to, this shows it.
 */

/** One probe variant on one CLI version. */
export interface Validated {
  stops: boolean;
  /** Its errors, warnings and recommendations, each as `Error: ...`, in order. */
  messages: string[];
}

export interface CliChange {
  check: string;
  /** `<probe>/<variant>`. */
  bundle: string;
  before: Validated;
  after: Validated;
}

/** The messages in the CLI's output, without the folder the bundle was copied to. */
export function messagesOf(output: string, folders: readonly string[]): string[] {
  const text = folders.reduce((all, folder) => all.replaceAll(folder, "."), output.replaceAll("\\", "/"));
  return text.split(/\r?\n/).filter((line) => /^(?:Error|Warning|Recommendation): /.test(line)).map((line) => line.trimEnd());
}

export function cliChanges(results: readonly CliChange[]): CliChange[] {
  return results.filter(({ before, after }) => before.stops !== after.stops || before.messages.join("\n") !== after.messages.join("\n"));
}

const cell = (text: string) => text.replaceAll("|", "\\|");

function outcome({ stops, messages }: Validated, other: Validated): string {
  // Only what the other version doesn't say, so a long list of shared warnings isn't repeated.
  const own = messages.filter((message) => !other.messages.includes(message));
  const said = own.map((message) => `\`${cell(message)}\``).join("<br>");
  return `${stops ? "Stops" : "Passes"}${said ? `<br>${said}` : ""}`;
}

/** The report as Markdown, or an empty string when nothing changed. */
export function changesReport(changes: readonly CliChange[], versions: { before: string; after: string }): string {
  if (changes.length === 0) return "";
  // A bundle validate newly stops comes first: our check may now repeat the CLI.
  const weight = (change: CliChange) => (change.after.stops && !change.before.stops ? 0 : 1);
  const rows = [...changes].sort((a, b) => weight(a) - weight(b) || a.bundle.localeCompare(b.bundle));
  return [
    `\`databricks bundle validate\` answers differently on ${rows.length} of the bundles in \`src/test/liveRules/probes\` with Databricks CLI v${versions.after} than with v${versions.before}, the last version reviewed.`,
    "",
    `| Check | Bundle | v${versions.before} | v${versions.after} |`,
    "| --- | --- | --- | --- |",
    ...rows.map(({ check, bundle, before, after }) => `| \`${check}\` | ${bundle} | ${outcome(before, after)} | ${outcome(after, before)} |`),
    "",
    "For each row:",
    "",
    "- If the CLI now names the mistake, drop the check or let the CLI's message stand in for it.",
    "- If a `working` bundle now stops, the rule behind the check may have changed: run its live probe.",
    `- Then set \`.github/databricks-cli-version\` to \`${versions.after}\`.`,
    "",
  ].join("\n");
}
