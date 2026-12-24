import {
  cliOnPath,
  lookupPathFiles,
  realLookupEnvironment,
  storedWindowsPath,
  type CliLookupEnvironment,
} from "../databricksCli/cliCandidates.js";
import { resolveDatabricksCli } from "../databricksCli/validateDatabricksCli.js";
import { cliCandidates, type CliCandidate, type SidebarCli } from "./sidebar.js";
import type { CliIssue } from "./statusBar.js";

/** Which Databricks CLI the checks use, for the sidebar's Settings. The newest answer always wins. */
export class CliInUse {
  private shown: SidebarCli;
  /** Counts each answer and each lookup started, so a lookup that a newer one overtook is dropped. */
  private writes = 0;

  constructor(
    private readonly ports: {
      /** The `cliPath` setting. */
      configuredPath: () => string | undefined;
      /** A lookup changed {@link current}. */
      changed: () => void;
      /** Both replaced in tests. */
      resolve?: (configuredPath: string | undefined) => ReturnType<typeof resolveDatabricksCli>;
      environment?: () => CliLookupEnvironment;
    },
  ) {}

  /** Undefined until the first lookup ends, or when a lookup failed. */
  get current(): SidebarCli {
    return this.shown;
  }

  /** A check already said why the CLI can't be used: a lookup of a missing CLI isn't cached and would run again. */
  cannotRun(issue: CliIssue): void {
    this.writes++;
    this.shown = { ok: false, issue };
  }

  /**
   * Every place a CLI could come from, in the order the lookup tries them. With
   * `withWindowsPath`, also the Path Windows has stored, which runs `reg query`.
   */
  async candidates(withWindowsPath: boolean): Promise<CliCandidate[]> {
    const lookup = this.environment();
    return cliCandidates({
      setting: this.ports.configuredPath(),
      onPath: lookupPathFiles(lookup),
      windowsPath:
        withWindowsPath && lookup.platform === "win32"
          ? lookupPathFiles(lookup, await storedWindowsPath(lookup))
          : [],
      databricksExtension: lookup.extraCandidates().filter((file) => lookup.isFile(file)),
      ignoreCase: lookup.platform === "win32",
    });
  }

  /** Finds the CLI the checks use. Cached once found, so this runs nothing again. */
  async lookUp(): Promise<void> {
    const write = ++this.writes;
    let found: SidebarCli;
    try {
      found = await this.find();
    } catch (error) {
      console.warn("[BundleInspector] looking up the CLI for the sidebar failed:", error);
      found = undefined;
    }
    // A lookup started later, or a check that said why the CLI can't be used, wins.
    if (write !== this.writes) return;
    this.shown = found;
    this.ports.changed();
  }

  private async find(): Promise<SidebarCli> {
    const cli = await (this.ports.resolve ?? resolveDatabricksCli)(this.ports.configuredPath());
    if (!cli.ok) {
      return {
        ok: false,
        issue: { problem: cli.problem, ...(cli.versionOutput !== undefined ? { versionOutput: cli.versionOutput } : {}) },
      };
    }
    // Say which file the checks run, and where it is from. Only a cliPath setting of just
    // `databricks` is still a name.
    const candidates = await this.candidates(false);
    const lookup = this.environment();
    const windows = lookup.platform === "win32";
    const byName = !cli.candidate.includes("/") && !cli.candidate.includes("\\");
    const file = byName ? (cliOnPath(lookup) ?? cli.candidate) : cli.candidate;
    const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
    // A cliPath setting of just `databricks` still runs it by name, but from the setting.
    const fromSetting = cli.candidate === this.ports.configuredPath();
    const source = fromSetting
      ? "setting"
      : (candidates.find((candidate) => same(candidate.path, file))?.source ?? (byName || !windows ? "path" : "windowsPath"));
    return { ok: true, path: file, version: cli.versionOutput, source };
  }

  private environment(): CliLookupEnvironment {
    return (this.ports.environment ?? realLookupEnvironment)();
  }
}
