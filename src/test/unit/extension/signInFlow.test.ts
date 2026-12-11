import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import { configFilePath, SignInFlow, terminalEnv, type SignInBanner } from "../../../extension/signInFlow.js";
import { cliHiddenProfile, cliProfiles } from "./fakeCliProfiles.js";

// The flow with a stand-in terminal, a CLI lookup the test finishes, and throwaway files.
// No CLI runs and nothing signs in.
describe("SignInFlow", () => {
  const HOST = "https://flow-unit.example.invalid";
  const window = vscode.window as unknown as Record<string, unknown>;
  let dir: string;
  let bundle: string;
  let config: string;
  let typed: string[];
  let banners: Array<SignInBanner | undefined>;
  let settingProfile: string | undefined;
  let finishCliLookup: (file: string | undefined) => void;
  let cliLookup: Promise<string | undefined>;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "bdi-signin-flow-"));
    bundle = path.join(dir, "bundle");
    config = path.join(dir, "databrickscfg");
    mkdirSync(bundle);
    writeFileSync(path.join(bundle, "databricks.yml"), `bundle:\n  name: b\ntargets:\n  dev:\n    workspace:\n      host: ${HOST}\n`);
    writeFileSync(config, "");
    for (const key of ["DATABRICKS_CONFIG_FILE", "DATABRICKS_CONFIG_PROFILE"]) saved[key] = process.env[key];
    process.env.DATABRICKS_CONFIG_FILE = config;
    delete process.env.DATABRICKS_CONFIG_PROFILE;
    typed = [];
    banners = [];
    settingProfile = undefined;
    cliLookup = new Promise((resolve) => (finishCliLookup = resolve));
    window.createTerminal = () => ({ show: () => {}, sendText: (text: string) => typed.push(text), dispose: () => {} });
    window.showInputBox = async () => undefined;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const flow = () => {
    const signIn = new SignInFlow({
      bundleFiles: () => [path.join(bundle, "databricks.yml")],
      configuredProfile: () => settingProfile,
      cliFile: () => cliLookup,
      changed: (_root, banner) => banners.push(banner),
      telemetry: () => {},
      profiles: cliProfiles,
      hiddenProfile: cliHiddenProfile,
    });
    signIn.bannerFor(bundle, "dev", "not_logged_in");
    return signIn;
  };

  test("a token profile saved while the CLI is looked up is not replaced", async () => {
    settingProfile = "protected";
    const signIn = flow();
    const opening = signIn.openTerminal(bundle, "dev", "graph");
    writeFileSync(config, `[protected]\nhost = ${HOST}\ntoken = fake-test-only\n`);
    finishCliLookup(undefined);
    await opening;
    expect(typed).toEqual([]);
    expect(signIn.bannerOf(bundle)?.blockedReason).toMatch(/signs in another way/);
    signIn.dispose();
  });

  test("Check again clicked while the CLI is looked up opens no terminal", async () => {
    const signIn = flow();
    const opening = signIn.openTerminal(bundle, "dev", "graph");
    signIn.markChecking(bundle, "dev");
    finishCliLookup(undefined);
    await opening;
    expect(typed).toEqual([]);
    expect(signIn.bannerOf(bundle)?.stage).toBe("checking");
    signIn.dispose();
  });

  test("DATABRICKS_CONFIG_PROFILE is the profile signed in, before the bundle's, as the CLI picks it", async () => {
    process.env.DATABRICKS_CONFIG_PROFILE = "env-picked";
    const signIn = flow();
    await signIn.planned();
    expect(signIn.bannerOf(bundle)?.signsInAs).toEqual({ profile: "env-picked", source: "environment" });
    finishCliLookup(undefined);
    await signIn.openTerminal(bundle, "dev", "graph");
    expect(typed).toEqual([`databricks auth login --host "${HOST}" --profile "env-picked"`]);
    // Once the terminal is open, the command there says it.
    expect(signIn.bannerOf(bundle)?.signsInAs).toBeUndefined();
    signIn.dispose();
  });

  test("the profile setting still comes before DATABRICKS_CONFIG_PROFILE, as --profile does", async () => {
    process.env.DATABRICKS_CONFIG_PROFILE = "env-picked";
    settingProfile = "from-settings";
    const signIn = flow();
    await signIn.planned();
    expect(signIn.bannerOf(bundle)?.signsInAs).toEqual({ profile: "from-settings", source: "setting" });
    finishCliLookup(undefined);
    await signIn.openTerminal(bundle, "dev", "graph");
    expect(typed).toEqual([`databricks auth login --host "${HOST}" --profile "from-settings"`]);
    signIn.dispose();
  });

  test("the banner names the profile the terminal then gets, and says where it comes from", async () => {
    const cases: Array<{ yaml: string; config?: string; profile: string; source: string }> = [
      { yaml: `    workspace:\n      host: ${HOST}\n`, profile: "flow-unit", source: "new" },
      { yaml: `    workspace:\n      host: ${HOST}\n`, config: `[mine]\nhost = ${HOST}\nauth_type = databricks-cli\n`, profile: "mine", source: "existing" },
      { yaml: `    workspace:\n      host: ${HOST}\n      profile: from-bundle\n`, profile: "from-bundle", source: "bundle" },
      { yaml: "    default: true\n", profile: "DEFAULT", source: "default" },
    ];
    window.showInputBox = async () => HOST;
    for (const { yaml, config: text = "", profile, source } of cases) {
      writeFileSync(path.join(bundle, "databricks.yml"), `bundle:\n  name: b\ntargets:\n  dev:\n${yaml}`);
      writeFileSync(config, text);
      typed = [];
      const signIn = flow();
      await signIn.planned();
      expect(signIn.bannerOf(bundle)?.signsInAs).toEqual({ profile, source });
      finishCliLookup(undefined);
      await signIn.openTerminal(bundle, "dev", "graph");
      expect(typed).toEqual([`databricks auth login --host "${HOST}" --profile "${profile}"`]);
      signIn.dispose();
    }
  });

  test("no name on a banner that can't offer the sign-in", async () => {
    settingProfile = "protected";
    writeFileSync(config, `[protected]\nhost = ${HOST}\ntoken = fake-test-only\n`);
    const signIn = flow();
    await signIn.planned();
    expect(signIn.bannerOf(bundle)?.blockedReason).toMatch(/signs in another way/);
    expect(signIn.bannerOf(bundle)?.signsInAs).toBeUndefined();
    signIn.dispose();
  });

  test("a relative DATABRICKS_CONFIG_FILE is read from the bundle's folder, where the CLI runs", async () => {
    writeFileSync(path.join(bundle, "relative.cfg"), `[protected]\nhost = ${HOST}\ntoken = fake-test-only\n`);
    process.env.DATABRICKS_CONFIG_FILE = "relative.cfg";
    settingProfile = "protected";
    const signIn = flow();
    finishCliLookup(undefined);
    await signIn.openTerminal(bundle, "dev", "graph");
    expect(typed).toEqual([]);
    expect(signIn.bannerOf(bundle)?.blockedReason).toMatch(/signs in another way/);
    signIn.dispose();
  });
});

describe("SignInFlow: profiles come from the Databricks CLI, never the file (#1060)", () => {
  const HOST = "https://flow-cli.example.invalid";
  const window = vscode.window as unknown as Record<string, unknown>;
  let dir: string;
  let bundle: string;
  let config: string;
  let typed: string[];
  let banners: Array<SignInBanner | undefined>;
  let steps: string[];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "bdi-signin-cli-"));
    bundle = path.join(dir, "bundle");
    config = path.join(dir, "databrickscfg");
    mkdirSync(bundle);
    writeFileSync(path.join(bundle, "databricks.yml"), `bundle:\n  name: b\ntargets:\n  dev:\n    workspace:\n      host: ${HOST}\n`);
    writeFileSync(config, "");
    for (const key of ["DATABRICKS_CONFIG_FILE", "DATABRICKS_CONFIG_PROFILE"]) saved[key] = process.env[key];
    process.env.DATABRICKS_CONFIG_FILE = config;
    delete process.env.DATABRICKS_CONFIG_PROFILE;
    typed = [];
    banners = [];
    steps = [];
    window.createTerminal = () => ({ show: () => {}, sendText: (text: string) => typed.push(text), dispose: () => {} });
    window.showInputBox = async () => HOST;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const start = async (deps: Partial<ConstructorParameters<typeof SignInFlow>[0]> = {}) => {
    const signIn = new SignInFlow({
      bundleFiles: () => [path.join(bundle, "databricks.yml")],
      configuredProfile: () => undefined,
      cliFile: async () => undefined,
      changed: (_root, banner) => banners.push(banner),
      telemetry: (step) => steps.push(step),
      profiles: cliProfiles,
      hiddenProfile: cliHiddenProfile,
      pollMs: 5,
      ...deps,
    });
    signIn.bannerFor(bundle, "dev", "not_logged_in");
    await signIn.planned();
    return signIn;
  };
  const bundleProfile = (name: string) =>
    writeFileSync(path.join(bundle, "databricks.yml"), `bundle:\n  name: b\ntargets:\n  dev:\n    workspace:\n      host: ${HOST}\n      profile: ${name}\n`);

  test("the extension uses only what the CLI reports: a file it couldn't read itself still plans", async () => {
    // Text the old reader refused. The CLI stand-in lists one profile; the file's text is never used.
    writeFileSync(config, "not a config file at all");
    const signIn = await start({ profiles: async () => ({ sections: new Map([["mine", { host: HOST, auth_type: "databricks-cli" }]]) }), hiddenProfile: async () => undefined });
    expect(signIn.bannerOf(bundle)?.signsInAs).toEqual({ profile: "mine", source: "existing" });
    signIn.dispose();
  });

  test("a bundle's profile name that isn't in the file yet is offered, as before", async () => {
    bundleProfile("teammate");
    const signIn = await start();
    expect(signIn.bannerOf(bundle)).toEqual({ target: "dev", stage: "needed", signsInAs: { profile: "teammate", source: "bundle" } });
    signIn.dispose();
  });

  test("a hidden profile with no host and a token is never replaced", async () => {
    bundleProfile("hosttok");
    writeFileSync(config, "[hosttok]\ntoken = fake-test-only\n");
    const signIn = await start();
    expect(signIn.bannerOf(bundle)?.blockedReason).toMatch(/signs in another way/);
    await signIn.openTerminal(bundle, "dev", "graph");
    expect(typed).toEqual([]);
    signIn.dispose();
  });

  test("a hidden browser profile with no host is offered, and gets the host", async () => {
    bundleProfile("nohost");
    writeFileSync(config, "[nohost]\nauth_type = databricks-cli\n");
    const signIn = await start();
    expect(signIn.bannerOf(bundle)?.signsInAs).toEqual({ profile: "nohost", source: "bundle" });
    await signIn.openTerminal(bundle, "dev", "graph");
    expect(typed).toEqual([`databricks auth login --host "${HOST}" --profile "nohost"`]);
    signIn.dispose();
  });

  test("a new name taken by a hidden profile moves on to the next free one", async () => {
    writeFileSync(config, "[flow-cli]\ntoken = fake-test-only\n");
    const signIn = await start();
    expect(signIn.bannerOf(bundle)?.signsInAs).toEqual({ profile: "flow-cli-2", source: "new" });
    signIn.dispose();
  });

  test("when the CLI can't say whether a name is taken, nothing is offered", async () => {
    bundleProfile("unknown");
    const signIn = await start({ hiddenProfile: async () => "unreadable" });
    expect(signIn.bannerOf(bundle)?.blockedReason).toMatch(/couldn't say whether .* already has a "unknown" profile/);
    signIn.dispose();
  });

  test("the saved profile is noticed from the file's change time and a new list, then checking stops", async () => {
    let lists = 0;
    const signIn = await start({ profiles: async (file) => (lists++, cliProfiles(file)) });
    await signIn.openTerminal(bundle, "dev", "graph");
    expect(signIn.bannerOf(bundle)?.stage).toBe("terminal");
    const listedBefore = lists;
    // Nothing changed: the CLI is not asked again.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(lists).toBe(listedBefore);
    writeFileSync(config, `[flow-cli]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
    writeFileSync(`${config}.bak`, "");
    for (let i = 0; i < 100 && signIn.bannerOf(bundle)?.stage !== "updated"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(signIn.bannerOf(bundle)?.stage).toBe("updated");
    expect(steps).toEqual(["terminal_opened", "profile_updated"]);
    const after = lists;
    writeFileSync(config, "");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(lists).toBe(after);
    signIn.dispose();
  });
});

describe("SignInFlow: leaving the terminal", () => {
  const HOST = "https://flow-close.example.invalid";
  const window = vscode.window as unknown as Record<string, unknown>;
  let dir: string;
  let bundle: string;
  let config: string;
  let terminals: object[];
  let closeTerminal: (terminal: object) => void;
  let banners: Array<SignInBanner | undefined>;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "bdi-signin-close-"));
    bundle = path.join(dir, "bundle");
    config = path.join(dir, "databrickscfg");
    mkdirSync(bundle);
    writeFileSync(path.join(bundle, "databricks.yml"), `bundle:\n  name: b\ntargets:\n  dev:\n    workspace:\n      host: ${HOST}\n`);
    writeFileSync(config, "");
    for (const key of ["DATABRICKS_CONFIG_FILE", "DATABRICKS_CONFIG_PROFILE"]) saved[key] = process.env[key];
    process.env.DATABRICKS_CONFIG_FILE = config;
    delete process.env.DATABRICKS_CONFIG_PROFILE;
    terminals = [];
    banners = [];
    window.createTerminal = () => {
      const terminal = { show: () => {}, sendText: () => {}, dispose: () => {} };
      terminals.push(terminal);
      return terminal;
    };
    window.onDidCloseTerminal = (listener: (terminal: object) => void) => {
      closeTerminal = listener;
      return { dispose: () => {} };
    };
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const openFlow = async () => {
    const signIn = new SignInFlow({
      bundleFiles: () => [path.join(bundle, "databricks.yml")],
      configuredProfile: () => undefined,
      cliFile: async () => undefined,
      changed: (_root, banner) => banners.push(banner),
      telemetry: () => {},
      profiles: cliProfiles,
      hiddenProfile: cliHiddenProfile,
    });
    signIn.bannerFor(bundle, "dev", "not_logged_in");
    await signIn.openTerminal(bundle, "dev", "graph");
    expect(signIn.bannerOf(bundle)?.stage).toBe("terminal");
    return signIn;
  };

  test("closing the sign-in terminal starts the banner over, with the name planned again", async () => {
    const signIn = await openFlow();
    // A browser profile for the workspace saved meanwhile is the name the next click would use.
    writeFileSync(config, `[mine]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
    closeTerminal(terminals[0]!);
    await signIn.planned();
    expect(signIn.bannerOf(bundle)).toEqual({ target: "dev", stage: "needed", signsInAs: { profile: "mine", source: "existing" } });
    expect(banners.at(-1)?.stage).toBe("needed");
    signIn.dispose();
  });

  test("closing another terminal changes nothing", async () => {
    const signIn = await openFlow();
    const count = banners.length;
    closeTerminal({});
    expect(signIn.bannerOf(bundle)?.stage).toBe("terminal");
    expect(banners.length).toBe(count);
    signIn.dispose();
  });

  test("Check again from the terminal step: checking, then the banner starts over when the target still fails", async () => {
    const signIn = await openFlow();
    signIn.markChecking(bundle, "dev");
    expect(signIn.bannerOf(bundle)?.stage).toBe("checking");
    expect(signIn.bannerFor(bundle, "dev", "not_logged_in")?.stage).toBe("needed");
    // The terminal closing now is not the wait it was.
    closeTerminal(terminals[0]!);
    expect(signIn.bannerOf(bundle)?.stage).toBe("needed");
    signIn.dispose();
  });
});

describe("configFilePath", () => {
  const home = os.homedir();
  test("unset is ~/.databrickscfg; ~/ is the home folder; relative is from the folder given; absolute as it is", () => {
    expect(configFilePath("/bundle", {})).toBe(path.join(home, ".databrickscfg"));
    expect(configFilePath("/bundle", { DATABRICKS_CONFIG_FILE: "~/x.cfg" })).toBe(path.join(home, "x.cfg"));
    expect(configFilePath("/bundle", { DATABRICKS_CONFIG_FILE: "conf/x.cfg" })).toBe(path.resolve("/bundle", "conf/x.cfg"));
    expect(configFilePath("/bundle", { DATABRICKS_CONFIG_FILE: "/etc/x.cfg" })).toBe(path.resolve("/etc/x.cfg"));
  });
});

describe("terminalEnv: the sign-in terminal never runs a databricks file from the bundle folder (#459)", () => {
  test("a CLI found by name has its folder first on PATH", () => {
    expect(terminalEnv({ command: "databricks", folder: "/opt/homebrew/bin" }, "darwin", { PATH: "/usr/bin" })).toEqual({
      PATH: "/opt/homebrew/bin:/usr/bin",
    });
  });

  test("on Windows, cmd.exe is told not to look in the folder it runs in, with PATH spelt as the environment does", () => {
    expect(terminalEnv({ command: "databricks", folder: "C:\\tools" }, "win32", { Path: "C:\\Windows" })).toEqual({
      Path: "C:\\tools;C:\\Windows",
      NoDefaultCurrentDirectoryInExePath: "1",
    });
    expect(terminalEnv({ command: "C:\\tools\\dbx.exe" }, "win32", {})).toEqual({ NoDefaultCurrentDirectoryInExePath: "1" });
  });

  test("a CLI typed as its path adds nothing elsewhere", () => {
    expect(terminalEnv({ command: "/tmp/x/databricks-custom" }, "linux", { PATH: "/usr/bin" })).toEqual({});
  });
});
