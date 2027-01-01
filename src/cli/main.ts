/** The command-line tool's entry point (#348): arguments in, a report and an exit code out. */

import { accessSync, appendFileSync, constants, existsSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HELP, parseCliArgs, type ChangesOptions, type CheckOptions } from "./args.js";
import { changesIn, summaryFile } from "./changes.js";
import { changesMarkdown } from "../bundle/diff/words/changesMarkdown.js";
import { checkBundles, findDatabricksCli } from "./check.js";
import { discoverBundles, repositoryPath } from "./discover.js";
import { exitCodeFor, formatMarkdown, formatReport, neutraliseCommands } from "./formats.js";

export const EXIT = { ok: 0, findings: 1, usage: 2, setup: 3, failed: 4 } as const;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Whether stdout is a terminal, so colour is only used where it shows. */
  isTty: boolean;
}

declare const __CLI_VERSION__: string | undefined;
export const VERSION = typeof __CLI_VERSION__ === "string" ? __CLI_VERSION__ : "0.0.0-dev";

/**
 * The core logs progress with console.log for the extension's output channel. Here stdout is the
 * report, so those messages go nowhere.
 */
function silenceCoreLogs(): () => void {
  const saved = { log: console.log, info: console.info, debug: console.debug, warn: console.warn };
  console.log = console.info = console.debug = console.warn = () => {};
  return () => Object.assign(console, saved);
}

/** Why the report can't go where `--output` says, told before the check starts rather than after it. */
function outputProblem(output: string, cwd: string): string | undefined {
  const isFolder = (at: string): boolean => {
    try {
      return statSync(at).isDirectory();
    } catch {
      return false;
    }
  };
  const canWrite = (at: string): boolean => {
    try {
      accessSync(at, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };
  const file = path.resolve(cwd, output);
  if (isFolder(file)) return `--output ${output} is a folder. Add a file name to it.`;
  if (!isFolder(path.dirname(file))) return `Can't write the report to ${output}: there is no folder ${path.dirname(output)}. Create it first.`;
  if (existsSync(file)) return canWrite(file) ? undefined : `Can't write the report to ${output}: you don't have permission to change that file.`;
  if (!canWrite(path.dirname(file))) return `Can't write the report to ${output}: you don't have permission to add a file to ${path.dirname(output)}.`;
  return undefined;
}

async function check(options: CheckOptions, io: CliIo): Promise<number> {
  const discovery = discoverBundles(options.paths, io.cwd);
  if (!discovery.ok) {
    io.stderr(`${discovery.message}\n`);
    return EXIT.usage;
  }
  const cli = await findDatabricksCli(options.databricksCli, io.cwd);
  if (!cli.ok) {
    io.stderr(`${cli.message}\n`);
    return EXIT.setup;
  }
  const outcome = await checkBundles(discovery.roots, { path: cli.path, version: cli.version }, io.cwd, VERSION, {
    target: options.target,
    profile: options.profile,
  });
  if (!outcome.ok) {
    io.stderr(`${outcome.message}\n`);
    return outcome.kind === "usage" ? EXIT.usage : EXIT.setup;
  }
  const text = formatReport(outcome.report, options.format, options.failOn, options.color && !options.output && io.isTty, options.showIgnored, (file) => repositoryPath(file, io.cwd, io.env.GITHUB_WORKSPACE));
  if (options.output) writeFileSync(path.resolve(io.cwd, options.output), text);
  else io.stdout(text);
  // In GitHub Actions, the markdown report also goes on the run's summary page.
  if (options.format === "github" && io.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(io.env.GITHUB_STEP_SUMMARY, formatMarkdown(outcome.report));
  }
  return exitCodeFor(outcome.report, options.failOn);
}

async function changes(options: ChangesOptions, io: CliIo): Promise<number> {
  const discovery = discoverBundles(options.paths, io.cwd);
  if (!discovery.ok) {
    io.stderr(`${discovery.message}\n`);
    return EXIT.usage;
  }
  const cli = await findDatabricksCli(options.databricksCli, io.cwd);
  if (!cli.ok) {
    io.stderr(`${cli.message}\n`);
    return EXIT.setup;
  }
  const outcome = await changesIn(discovery.roots, { base: options.base, databricksCli: cli.path }, io.cwd, io.env, VERSION);
  if (!outcome.ok) {
    io.stderr(`${outcome.message}\n`);
    return EXIT.setup;
  }
  const text = neutraliseCommands(changesMarkdown(outcome.report));
  const summary = options.format === "github" ? summaryFile(io.env, io.cwd) : undefined;
  if (options.output) writeFileSync(path.resolve(io.cwd, options.output), text);
  if (summary !== undefined) appendFileSync(summary, text);
  // The report has names from the bundle in it, so it stays out of a CI log when it has another place.
  if (options.output || summary !== undefined) io.stdout(`Databricks Bundle Inspector: the report on ${outcome.report.bundles.length === 1 ? "1 bundle" : `${outcome.report.bundles.length} bundles`} is ${summary !== undefined ? "on the run's summary page" : "written"}.\n`);
  else io.stdout(text);
  // Also in the log: the report can be in a file, and the exit code needs its reason.
  if (outcome.noStart.length > 0) {
    io.stderr(`Not compared:\n${outcome.noStart.join("\n")}\n`);
    return EXIT.setup;
  }
  return outcome.isBroken ? EXIT.findings : EXIT.ok;
}

/** Runs one command. Returns the exit code; never throws. */
export async function runCli(argv: readonly string[], cliIo: CliIo): Promise<number> {
  // Error messages quote paths and names from the bundle's folder, so they get the same
  // protection as the report: no line of them is read as a workflow command in a CI log.
  const io: CliIo = { ...cliIo, stderr: (text) => cliIo.stderr(neutraliseCommands(text)) };
  const args = parseCliArgs(argv, io.env);
  switch (args.command) {
    case "help":
      io.stdout(HELP);
      return EXIT.ok;
    case "version":
      io.stdout(`${VERSION}\n`);
      return EXIT.ok;
    case "usage_error":
      io.stderr(`${args.message}\n\n${HELP}`);
      return EXIT.usage;
    case "check":
    case "changes": {
      const problem = args.output === undefined ? undefined : outputProblem(args.output, io.cwd);
      if (problem !== undefined) {
        io.stderr(`${problem}\n`);
        return EXIT.usage;
      }
      const restore = silenceCoreLogs();
      try {
        return await (args.command === "check" ? check(args, io) : changes(args, io));
      } catch (error) {
        io.stderr(`The inspector failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
        return EXIT.failed;
      } finally {
        restore();
      }
    }
  }
}
