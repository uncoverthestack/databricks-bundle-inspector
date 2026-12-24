/** The command line: its commands, `check` (#348) and `changes` (#104), and their options. */

import { parseArgs } from "node:util";

export const FORMATS = ["text", "json", "markdown", "github"] as const;
export type Format = (typeof FORMATS)[number];

export const FAIL_ON = ["error", "warning", "note", "never"] as const;
export type FailOn = (typeof FAIL_ON)[number];

export interface CheckOptions {
  command: "check";
  paths: string[];
  format: Format;
  failOn: FailOn;
  output: string | undefined;
  color: boolean;
  /** List what `# dabi-ignore` comments hide, not only how many. For the text format; JSON and Markdown always do. */
  showIgnored: boolean;
  databricksCli: string | undefined;
  /** A real target to check instead of the structural preview. Needs a sign-in. */
  target: string | undefined;
  /** The `~/.databrickscfg` profile for `target`. */
  profile: string | undefined;
}

export const CHANGES_FORMATS = ["markdown", "github"] as const;
export type ChangesFormat = (typeof CHANGES_FORMATS)[number];

export interface ChangesOptions {
  command: "changes";
  paths: string[];
  format: ChangesFormat;
  /** A branch, tag or commit to compare with. Without one, the start of the pull request or the branch. */
  base: string | undefined;
  output: string | undefined;
  databricksCli: string | undefined;
}

export type ParsedArgs =
  | CheckOptions
  | ChangesOptions
  | { command: "help" }
  | { command: "version" }
  | { command: "usage_error"; message: string };

export const HELP = `Usage: databricks-bundle-inspector check [paths...] [options]
       databricks-bundle-inspector changes [paths...] [options]

check    Finds problems in every Databricks bundle (databricks.yml or databricks.yaml) under
         the paths, or under the current folder.
changes  Reports what the current branch, or a pull request, changes in those bundles.
         Needs Git and Databricks CLI v1.26.0 or newer.

Both run only \`databricks bundle validate\`, with the bundle's own scripts and Python turned
off. Nothing is deployed, planned or run, and nothing is written into the bundle folders.

Options of check:
  --format <text|json|markdown|github>   How to print the findings (default: text)
  --fail-on <error|warning|note|never>   Exit with 1 when a finding is at least this
                                         severe (default: error)
  --output <file>                        Write the report to a file instead of the terminal
  --databricks-cli <path>                The Databricks CLI to run (default: databricks
                                         on PATH)
  -t, --target <name>                    Check this target as the Databricks CLI resolves it
                                         (default: the structural preview, no sign-in).
                                         Needs a sign-in to the target's workspace
  -p, --profile <name>                   The ~/.databrickscfg profile for --target
  --show-ignored                         List the warnings a # dabi-ignore comment hides,
                                         not only how many
  --no-color                             Plain text, no colours

Options of changes:
  --base <branch|commit>                 Compare with where this branch left another one
                                         (default: the base of the pull request in GitHub
                                         Actions, or the branch Git says this one was made
                                         from)
  --format <markdown|github>             github puts the report on the run's summary page
                                         and one line in the log (default: markdown)
  --output <file>                        Write the report to a file instead of the terminal
  --databricks-cli <path>                The Databricks CLI to run (default: databricks
                                         on PATH)

  -h, --help                             Show this help
  -v, --version                          Show the version

Exit codes:
  0  check: nothing at or above --fail-on. changes: the report is written
  1  check: findings at or above --fail-on, including errors the Databricks CLI reports.
     changes: a bundle doesn't load, so its changes aren't known
  2  wrong usage
  3  setup problem: no Databricks CLI or one that is too old, no working sign-in for
     --target, or no commit to compare with
  4  the inspector itself failed
`;

const OPTIONS_OF: Readonly<Record<"check" | "changes", readonly string[]>> = {
  check: ["format", "fail-on", "output", "databricks-cli", "target", "profile", "show-ignored", "no-color"],
  changes: ["format", "base", "output", "databricks-cli", "no-color"],
};

function oneOf<T extends string>(value: string, allowed: readonly T[]): value is T {
  return (allowed as readonly string[]).includes(value);
}

/** Reads the arguments after the program name. Never throws: wrong usage comes back as `usage_error`. */
export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): ParsedArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        format: { type: "string" },
        "fail-on": { type: "string" },
        output: { type: "string" },
        "databricks-cli": { type: "string" },
        target: { type: "string", short: "t" },
        profile: { type: "string", short: "p" },
        base: { type: "string" },
        "show-ignored": { type: "boolean" },
        "no-color": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    return { command: "usage_error", message: error instanceof Error ? error.message : String(error) };
  }
  const { values, positionals } = parsed;
  if (values.help) return { command: "help" };
  if (values.version) return { command: "version" };

  const [command, ...paths] = positionals;
  if (command === undefined) return { command: "usage_error", message: "Missing a command. Try: databricks-bundle-inspector check" };
  if (command === "help") return { command: "help" };
  if (command !== "check" && command !== "changes") return { command: "usage_error", message: `Unknown command "${command}". The commands are: check, changes` };
  const foreign = Object.keys(values).find((name) => !OPTIONS_OF[command].includes(name));
  if (foreign !== undefined) return { command: "usage_error", message: `--${foreign} is not an option of ${command}` };
  for (const name of ["output", "databricks-cli", "target", "profile", "base"] as const) {
    if (values[name] !== undefined && values[name].trim() === "") return { command: "usage_error", message: `--${name} needs a value` };
  }

  if (command === "changes") {
    const format = values.format ?? "markdown";
    if (!oneOf(format, CHANGES_FORMATS)) return { command: "usage_error", message: `--format of changes must be one of: ${CHANGES_FORMATS.join(", ")}` };
    // Git would read it as an option of its own.
    if (values.base?.trim().startsWith("-")) return { command: "usage_error", message: "--base must be a branch, a tag or a commit" };
    return { command: "changes", paths: paths.length > 0 ? paths : ["."], format, base: values.base?.trim(), output: values.output, databricksCli: values["databricks-cli"] };
  }

  const format = values.format ?? "text";
  if (!oneOf(format, FORMATS)) return { command: "usage_error", message: `--format must be one of: ${FORMATS.join(", ")}` };
  const failOn = values["fail-on"] ?? "error";
  if (!oneOf(failOn, FAIL_ON)) return { command: "usage_error", message: `--fail-on must be one of: ${FAIL_ON.join(", ")}` };
  if (values.profile !== undefined && values.target === undefined) {
    return { command: "usage_error", message: "--profile is for --target: the structural preview needs no sign-in" };
  }

  // https://no-color.org: any non-empty NO_COLOR turns colour off.
  const color = !values["no-color"] && !env.NO_COLOR;
  return {
    command: "check",
    paths: paths.length > 0 ? paths : ["."],
    format,
    failOn,
    output: values.output,
    color,
    showIgnored: values["show-ignored"] === true,
    databricksCli: values["databricks-cli"],
    target: values.target?.trim(),
    profile: values.profile?.trim(),
  };
}
