import * as vscode from "vscode";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SIGN_IN_CODES, type FallbackCode } from "../bundle/fallbackReason.js";
import {
  isSafeHost,
  otherProfileSignedIn,
  planSignIn,
  profileUpdated,
  randomNameEnding,
  signInCommand,
  signsInAs,
  targetWorkspace,
  terminalCli,
  type ConfigSections,
  type ProfileSource,
  type SignInPlan,
} from "../databricksCli/signIn.js";

export type { SignInBanner, SignInStage } from "../shared/webviewMessages.js";
import type { SignInBanner, SignInStage } from "../shared/webviewMessages.js";

interface Flow {
  root: string;
  target: string;
  stage: SignInStage;
  blockedReason?: string;
  signsInAs?: { profile: string; source: ProfileSource };
  /** Between a click and the terminal opening, so a second click opens no second terminal. */
  opening?: boolean;
  /** Set once the terminal is open: stops waiting for the CLI to save the profile. */
  watch?: { stop(): void };
  /** The latest planning of a sign-in still to be clicked. */
  planning?: Promise<void>;
  /** The terminal the command was typed into, so closing it ends the wait. */
  terminal?: vscode.Terminal;
  /** The profile typed into that terminal, to match its `auth login` when it ends. */
  typedProfile?: string;
  /** The ending of a made-up profile name, kept for this sign-in so the banner and terminal agree. */
  nameEnding: string;
}

export interface SignInDeps {
  /** The files of the bundle that can define its targets: the bundle file, then what `include` loads. */
  bundleFiles(root: string): string[];
  /** The `databricksBundleInspector.profile` setting, which the checks of a real target use. */
  configuredProfile(): string | undefined;
  /** The CLI file the checks run, for the terminal's PATH. Undefined when it is found by name. */
  cliFile(): Promise<string | undefined>;
  /** The banner changed: post it to the graph and refresh the sidebar. */
  changed(root: string, banner: SignInBanner | undefined): void;
  telemetry(step: "terminal_opened" | "profile_updated", from?: "graph" | "sidebar"): void;
  /**
   * The profiles in the config file, as `databricks auth profiles` lists them: the extension
   * never opens the file, which holds tokens and secrets. A reason when the CLI can't read it.
   */
  profiles(configFile: string): Promise<{ sections: ConfigSections } | { reason: string }>;
  /** The ending of a made-up profile name; random unless a test fixes it. */
  nameEnding?: () => string;
  /** How often the config file's change times are checked while the sign-in terminal is open (250 ms: two saves a second apart are two changes). Tests shorten it. */
  pollMs?: number;
}

/** After this long with the terminal open, the change times are no longer checked; Check again still works. */
const WATCH_LIMIT_MS = 10 * 60_000;

/**
 * The file `auth login` saves profiles in: `DATABRICKS_CONFIG_FILE`, else `~/.databrickscfg`.
 * A relative path is from `folder`, as the CLI reads it from the folder it runs in, and the
 * checks and the sign-in terminal both run it in the bundle's folder (CLI 0.299.0 and 1.21.0).
 */
export function configFilePath(folder: string, env: NodeJS.ProcessEnv = process.env): string {
  const set = env.DATABRICKS_CONFIG_FILE?.trim();
  if (!set) return path.join(os.homedir(), ".databrickscfg");
  return set.startsWith("~/") ? path.join(os.homedir(), set.slice(2)) : path.resolve(folder, set);
}

/** `DATABRICKS_CONFIG_PROFILE`, which the CLI uses before the bundle's `workspace.profile` (CLI 0.299.0 and 1.21.0). */
function environmentProfile(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.DATABRICKS_CONFIG_PROFILE?.trim() || undefined;
}

/**
 * The sign-in terminal's additions to its environment. A CLI found by name gets its folder
 * first on PATH. On Windows, cmd.exe looks in the folder it runs in, the bundle folder, before
 * PATH; `NoDefaultCurrentDirectoryInExePath` tells it not to, so a `databricks` file that came
 * with the repo can't stand in for the CLI (#459). PowerShell never looks there.
 */
export function terminalEnv(
  cli: { command: string; folder?: string },
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  return {
    ...(cli.folder !== undefined
      ? { [key]: `${cli.folder}${platform === "win32" ? ";" : ":"}${env[key] ?? ""}` }
      : {}),
    ...(platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {}),
  };
}

/** The sign-in for the target the graph shows; one at a time, as there is one graph. */
export class SignInFlow implements vscode.Disposable {
  private flow: Flow | undefined;
  private readonly terminalClosed: vscode.Disposable;
  private readonly commandEnded: vscode.Disposable | undefined;

  constructor(private readonly deps: SignInDeps) {
    // Closing the terminal ends any sign-in running in it: the banner starts over, unless the CLI saved one first.
    this.terminalClosed = vscode.window.onDidCloseTerminal((terminal) => {
      const flow = this.flow;
      if (!flow || flow.stage !== "terminal" || flow.terminal !== terminal) return;
      flow.watch?.stop();
      delete flow.watch;
      delete flow.terminal;
      flow.stage = "needed";
      void this.planNeeded(flow);
      this.deps.changed(flow.root, this.banner());
    });
    // Signing in again to a profile that already signs in through the browser changes nothing
    // the CLI lists. The terminal's shell integration says when the typed `auth login` ended
    // and how: exit code 0 is this sign-in saved. Without shell integration, Check again (#1060).
    this.commandEnded = vscode.window.onDidEndTerminalShellExecution?.((event) => {
      const flow = this.flow;
      if (!flow || flow.stage !== "terminal" || event.terminal !== flow.terminal || event.exitCode !== 0) return;
      const line = event.execution.commandLine.value;
      if (!/\bauth\s+login\b/.test(line) || !line.includes(`--profile "${flow.typedProfile}"`)) return;
      this.signedIn(flow);
    });
  }

  /** The CLI saved this sign-in: no more waiting, and the banner says so. */
  private signedIn(flow: Flow): void {
    flow.watch?.stop();
    delete flow.watch;
    flow.stage = "updated";
    this.deps.telemetry("profile_updated");
    this.deps.changed(flow.root, this.banner());
  }

  /**
   * The banner for a target that fell back, or undefined when signing in can't fix the
   * reason. The same target keeps its stage across refreshes; a new target, or a check
   * asked for that failed again, starts over. Before the terminal opens, each refresh
   * plans again, so a fixed config file or bundle unblocks it.
   */
  bannerFor(root: string, target: string, code: FallbackCode | undefined): SignInBanner | undefined {
    if (!code || !SIGN_IN_CODES.has(code)) {
      this.reset();
      return undefined;
    }
    const same = this.flow && this.flow.root === root && this.flow.target === target;
    if (!same || this.flow!.stage === "checking") {
      this.reset();
      this.flow = { root, target, stage: "needed", nameEnding: this.deps.nameEnding?.() ?? randomNameEnding() };
    }
    if (this.flow!.stage === "needed") void this.planNeeded(this.flow!);
    return this.banner();
  }

  /**
   * Plans a sign-in that is still to be clicked: whether it is blocked, and the name it would
   * use. The CLI lists the profiles, so the banner is updated through `changed` once it has.
   */
  private planNeeded(flow: Flow): Promise<void> {
    let planning: Promise<void> | undefined = undefined;
    planning = (async () => {
      const { root, target } = flow;
      let plan: SignInPlan;
      try {
        ({ plan } = await this.plan(root, target, flow.nameEnding));
      } catch {
        plan = { kind: "blocked", reason: "the Databricks CLI couldn't list the sign-in profiles" };
      }
      // A newer plan, a click, or another target took over meanwhile.
      if (this.flow !== flow || flow.stage !== "needed" || flow.planning !== planning) return;
      const shown = JSON.stringify(this.banner());
      this.setBlocked(flow, plan);
      const named = this.nameSource(root, target);
      const why = signsInAs(plan, { named, defaultOnly: this.workspace(root, target).host === undefined });
      if (why) flow.signsInAs = why;
      else delete flow.signsInAs;
      if (JSON.stringify(this.banner()) !== shown) this.deps.changed(root, this.banner());
    })();
    flow.planning = planning;
    return planning;
  }

  /** Done when the banner shown has its plan, also when a newer plan replaces the one awaited. */
  async planned(): Promise<void> {
    let awaited: Promise<void> | undefined;
    while (this.flow?.planning !== awaited) {
      awaited = this.flow?.planning;
      await awaited;
    }
  }

  /** The current banner of a bundle, for the sidebar. */
  bannerOf(root: string): SignInBanner | undefined {
    return this.flow?.root === root ? this.banner() : undefined;
  }

  /** The target checked fine, or the graph moved on: no banner. */
  reset(): void {
    this.flow?.watch?.stop();
    this.flow = undefined;
  }

  /** Check the target again was clicked: the banner says so until the check ends. */
  markChecking(root: string, target: string): void {
    if (this.flow?.root !== root || this.flow.target !== target) return;
    this.flow.watch?.stop();
    delete this.flow.watch;
    this.flow.stage = "checking";
    this.deps.changed(root, this.banner());
  }

  /**
   * Types `databricks auth login` into a new terminal without running it. Asks for the
   * workspace URL when the bundle doesn't give one. Nothing is typed when the profile would
   * be replaced or the config file can't be read or written. Plans again on each click.
   */
  async openTerminal(root: string, target: string, from: "graph" | "sidebar"): Promise<void> {
    const flow = this.flow;
    if (!flow || flow.root !== root || flow.target !== target || flow.opening) return;
    flow.opening = true;
    try {
      await this.open(flow, from);
    } finally {
      flow.opening = false;
    }
  }

  private async open(flow: Flow, from: "graph" | "sidebar"): Promise<void> {
    const { root, target } = flow;
    // Found first, so the profile is planned with no wait before it is typed: a token
    // profile saved meanwhile under the planned name would otherwise be replaced.
    const cliFile = await this.deps.cliFile();
    if (!this.stillOpening(flow)) return;
    // The CLI the checks use: first on PATH when it is named `databricks`, else typed as its path.
    const cli = cliFile ? terminalCli(cliFile) : { command: "databricks" };
    if (!cli) {
      flow.blockedReason = `the Databricks CLI file in Settings, ${cliFile}, has characters a terminal would read`;
      this.deps.changed(root, this.banner());
      return;
    }
    const configFile = configFilePath(root);
    if (!canWrite(configFile)) {
      flow.blockedReason = `${configFile} can't be written, and the Databricks CLI saves your sign-in there`;
      this.deps.changed(root, this.banner());
      return;
    }
    let { plan, listed } = await this.plan(root, target, flow.nameEnding);
    if (!this.stillOpening(flow)) return;
    if (plan.kind === "needs_host") {
      const host = await vscode.window.showInputBox({
        title: `Sign in to check ${target}`,
        prompt: `The workspace URL ${target} uses, as in your browser's address bar`,
        placeHolder: "https://adb-1234567890123456.7.azuredatabricks.net",
        ignoreFocusOut: true,
        validateInput: (value) =>
          isSafeHost(value.trim()) ? undefined : "An https:// address, such as https://adb-1234.7.azuredatabricks.net",
      });
      if (!host || !this.stillOpening(flow)) return;
      ({ plan, listed } = await this.plan(root, target, flow.nameEnding, host.trim()));
      if (!this.stillOpening(flow)) return;
    }
    this.setBlocked(flow, plan);
    if (plan.kind !== "ready") {
      this.deps.changed(root, this.banner());
      return;
    }

    const terminal = vscode.window.createTerminal({
      name: "Databricks sign-in",
      cwd: root,
      env: terminalEnv(cli),
    });
    flow.terminal = terminal;
    flow.typedProfile = plan.profile;
    terminal.show();
    // Typed, not run: the user reads it and presses Enter.
    terminal.sendText(signInCommand(plan.host, plan.profile, cli.command), false);
    this.watchProfile(flow, configFile, plan, listed, this.picksProfileByHost(root, target));
    flow.stage = "terminal";
    this.deps.telemetry("terminal_opened", from);
    this.deps.changed(root, this.banner());
  }

  dispose(): void {
    this.terminalClosed.dispose();
    this.commandEnded?.dispose();
    this.reset();
  }

  private banner(): SignInBanner | undefined {
    const flow = this.flow;
    if (!flow) return undefined;
    return {
      target: flow.target,
      stage: flow.stage,
      ...(flow.blockedReason ? { blockedReason: flow.blockedReason } : {}),
      // Only while the click is still to come, and the click would sign in.
      ...(flow.stage === "needed" && !flow.blockedReason && flow.signsInAs ? { signsInAs: flow.signsInAs } : {}),
    };
  }

  /** The graph hasn't moved on, and Check again wasn't clicked, while the terminal was being opened. */
  private stillOpening(flow: Flow): boolean {
    return this.flow === flow && flow.stage !== "checking";
  }

  private setBlocked(flow: Flow, plan: SignInPlan): void {
    if (plan.kind === "blocked") flow.blockedReason = plan.reason;
    else delete flow.blockedReason;
  }

  private workspace(root: string, target: string) {
    const texts = this.deps.bundleFiles(root).flatMap((file) => {
      try {
        return [readFileSync(file, "utf8")];
      } catch {
        return [];
      }
    });
    return targetWorkspace(texts, target);
  }

  /**
   * Whether the checks leave the profile to the CLI, which then picks it by the target's
   * host: no profile in Settings, `DATABRICKS_CONFIG_PROFILE` or the bundle, and a host in the bundle. With no host the
   * CLI uses DEFAULT only (seen on CLI 1.21.0), so a profile under another name isn't used.
   */
  private picksProfileByHost(root: string, target: string): boolean {
    const workspace = this.workspace(root, target);
    return (
      this.deps.configuredProfile() === undefined &&
      environmentProfile() === undefined &&
      workspace.profile === undefined &&
      typeof workspace.host === "string"
    );
  }

  /** Where the name the checks use is set, in the order the CLI reads them; undefined when none is. */
  private nameSource(root: string, target: string): "setting" | "environment" | "bundle" | undefined {
    if (this.deps.configuredProfile() !== undefined) return "setting";
    if (environmentProfile() !== undefined) return "environment";
    return typeof this.workspace(root, target).profile === "string" ? "bundle" : undefined;
  }

  /**
   * The sign-in for the target, from the profiles the CLI lists (`listed`). The CLI leaves out
   * a profile with no host, which signing in would replace, and nothing else tells whether one
   * is there without signing in with it (`auth describe` does, for some kinds, #1060). So a
   * name the checks use that isn't listed is offered only when the config file is missing or empty (its size, never its text).
   */
  private async plan(root: string, target: string, nameEnding: string, askedHost?: string): Promise<{ plan: SignInPlan; listed: ConfigSections }> {
    const workspace = this.workspace(root, target);
    const configFile = configFilePath(root);
    const list = await this.deps.profiles(configFile);
    if ("reason" in list) return { plan: { kind: "blocked", reason: list.reason }, listed: new Map() };
    const listed = list.sections;
    // As the CLI picks it: --profile (the setting), then the environment, then the bundle.
    const named = this.deps.configuredProfile() ?? environmentProfile() ?? workspace.profile;
    const plan = planSignIn({
      host: askedHost ?? workspace.host,
      profile: named,
      sections: listed,
      // A host set with a variable still has one when the CLI runs, so it picks by host.
      defaultOnly: workspace.host === undefined,
      nameEnding,
    });
    // The name the checks use: the one set, or DEFAULT for a target with no host.
    const used = typeof named === "string" ? named : named === undefined && workspace.host === undefined ? "DEFAULT" : undefined;
    const name = plan.kind === "ready" || plan.kind === "needs_host" ? plan.profile : undefined;
    if (used !== undefined && name === used && !listed.has(used) && (fileSize(configFile) ?? 0) > 0) {
      return {
        plan: {
          kind: "blocked",
          reason: `the Databricks CLI doesn't list a "${used}" profile, and one with no workspace address may still be in ${configFile}, which signing in would replace`,
        },
        listed,
      };
    }
    return { plan, listed };
  }

  /**
   * Waits for the CLI to save the profile: checks when the config file and its `.bak` copy
   * last changed (never what they hold), and after a change asks the CLI for the profiles
   * again. A change counts once the CLI has listed it: a failed listing is tried again, up to
   * 3 times. Stops on success, when the terminal closes, on Check again, or after 10 minutes.
   * With `anyName`, a sign-in for the workspace under another name counts too, as when the
   * user signs in from their own terminal and the CLI picks the profile by host.
   */
  private watchProfile(
    flow: Flow,
    configFile: string,
    plan: Extract<SignInPlan, { kind: "ready" }>,
    listed: ConfigSections,
    anyName: boolean,
  ): void {
    flow.watch?.stop();
    const backup = `${configFile}.bak`;
    const pollMs = this.deps.pollMs ?? 250;
    const stamp = () => `${modifiedTime(configFile)}|${modifiedTime(backup)}`;
    // The profiles at the last change that wasn't this sign-in, so a sign-in to another
    // profile in between doesn't hide this one's.
    let before = listed;
    let seen = stamp();
    let settling: string | undefined;
    let failures = 0;
    let retryAt = 0;
    let busy = false;
    const started = Date.now();
    const stop = () => clearInterval(timer);
    /** A listing that failed: try the same change again later, and give up on it after 3. */
    const failed = (now: string) => {
      failures++;
      if (failures >= 3) seen = now;
      else retryAt = Date.now() + failures * pollMs * 4;
    };
    const tick = async () => {
      if (this.flow !== flow || flow.stage !== "terminal" || Date.now() - started > WATCH_LIMIT_MS) return stop();
      if (busy || Date.now() < retryAt) return;
      const now = stamp();
      if (now === seen) return;
      // The CLI writes the file and its copy one after the other: list once neither moves.
      if (settling !== now) {
        settling = now;
        failures = 0;
        return;
      }
      busy = true;
      try {
        const list = await this.deps.profiles(configFile);
        if (this.flow !== flow || flow.stage !== "terminal") return;
        // Not seen until listed: a slow or failing CLI must not use up the change (#1060).
        if ("reason" in list) return failed(now);
        seen = now;
        settling = undefined;
        const after = list.sections;
        const signedIn =
          profileUpdated({ before, after, profile: plan.profile, host: plan.host }) ||
          (anyName && otherProfileSignedIn({ before, after, profile: plan.profile, host: plan.host }) !== undefined);
        if (!signedIn) {
          before = after;
          return;
        }
        this.signedIn(flow);
      } catch {
        failed(now);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void tick(), pollMs);
    flow.watch = { stop };
  }
}

function fileSize(file: string): number | undefined {
  try {
    return statSync(file).size;
  } catch {
    return undefined;
  }
}

function modifiedTime(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

/** The CLI rewrites the file and writes a `.bak` beside it, so both need the folder writable. */
function canWrite(file: string): boolean {
  try {
    if (existsSync(file)) accessSync(file, constants.W_OK);
    accessSync(path.dirname(file), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
