import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import { codeValue } from "../../../bundle/issueDocs.js";
import { connectBrowser, type Browser } from "./browser.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Set by `npm run test:e2e:targets:watch`: each state of the sign-in banner stays on screen this long. */
const PAUSE_MS = Number(process.env.E2E_PAUSE_MS ?? 0);
const pause = () => (PAUSE_MS > 0 ? sleep(PAUSE_MS) : Promise.resolve());

/**
 * A profile from ~/.databrickscfg for the cases that need a login. The fixture has no
 * workspace host: the CLI takes it from this profile, so nothing about a real workspace
 * is committed. Run with `npm run test:e2e:targets -- --profile <profile>`.
 */
const profile = process.env.INSPECTOR_TEST_PROFILE?.trim() || undefined;

/** What the extension last sent to the graph (the parts these tests read). */
interface GraphData {
  inspectedTargetMode: "target" | "probe";
  inspectedTarget: string;
  targetFallbackMessage: string | null;
  targetFallbackReason: string | null;
  inspectorIssues: Array<{ kind: string; title: string }>;
  parsedBundle: { resources?: { jobs?: Record<string, { name?: string }> } };
  profileChoice?: { host: string; names: string[] } | null;
  graph: { nodes: Array<{ nodeType: string; taskData?: { fileReferences: Array<{ exists: boolean }> } }> };
}

const jobName = (data: GraphData | undefined) => data?.parsedBundle.resources?.jobs?.nightly?.name;

/** Whether the graph found the task's notebook on disk. */
const notebookFound = (data: GraphData | undefined) =>
  data?.graph.nodes.some((node) => node.taskData?.fileReferences.some((ref) => ref.exists)) ?? false;

function databricksCliAvailable(): boolean {
  try {
    execFileSync("databricks", ["--version"], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** Names of the widgets the Problems panel warns about. */
function problemsWidgets(): string[] {
  return vscode.languages
    .getDiagnostics()
    .flatMap(([, diagnostics]) => diagnostics)
    .filter((d) => codeValue(d.code) === "widget_not_set")
    .map((d) => /widget "([^"]+)"/.exec(d.message)?.[1] ?? "")
    .sort();
}

/** Names of the widgets the graph's issue list warns about. */
function graphWidgets(data: GraphData | undefined): string[] {
  return (data?.inspectorIssues ?? [])
    .filter((issue) => issue.kind === "widget_not_set")
    .map((issue) => /widget "([^"]+)"/.exec(issue.title)?.[1] ?? "")
    .sort();
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let waited = 0; waited < 20_000; waited += 250) {
    if (await check()) return;
    await sleep(250);
  }
  assert.fail(`waited 20 seconds for ${what}`);
}

const graphData = async () =>
  vscode.commands.executeCommand<GraphData | undefined>("databricksBundleInspector.test.graphData");

/** Picks a target the way the graph's dropdown does; `undefined` is the structural preview. */
const pickTarget = async (target: string | undefined) =>
  vscode.commands.executeCommand<GraphData | undefined>(
    "databricksBundleInspector.test.selectTarget",
    target,
  );

/**
 * Points the extension at a wrapper around the real CLI that logs each run, and can wait
 * before a real target answers. POSIX shell only, so the cases using it skip on Windows.
 */
async function withLoggingCli<T>(
  options: { slowTarget?: string },
  body: (runs: () => Promise<string[]>) => Promise<T>,
): Promise<T> {
  const log = path.join(os.tmpdir(), `bdi-e2e-cli-${process.pid}.log`);
  const wrapper = path.join(os.tmpdir(), `bdi-e2e-cli-${process.pid}.sh`);
  const real = execFileSync("which", ["databricks"], { encoding: "utf8" }).trim();
  const wait = options.slowTarget ? `case "$*" in *"--target ${options.slowTarget}"*) sleep 2;; esac\n` : "";
  await writeFile(wrapper, `#!/bin/sh\necho "$*" >> "${log}"\n${wait}exec "${real}" "$@"\n`, { mode: 0o755 });
  const config = vscode.workspace.getConfiguration("databricksBundleInspector");
  await config.update("cliPath", wrapper, vscode.ConfigurationTarget.Global);
  try {
    return await body(async () =>
      (existsSync(log) ? await readFile(log, "utf8") : "").split("\n").filter((line) => line.startsWith("bundle validate")),
    );
  } finally {
    await config.update("cliPath", undefined, vscode.ConfigurationTarget.Global);
    await rm(log, { force: true });
    await rm(wrapper, { force: true });
  }
}

/**
 * Runs `body` with the CLI reading an empty `~/.databrickscfg` stand-in, so a missing
 * profile gives the same message on every machine: with no config file at all (as on CI)
 * the CLI reports no credentials instead. The tests run in the extension's own process,
 * so the CLI it starts sees this.
 */
async function withEmptyCliConfig<T>(body: () => Promise<T>): Promise<T> {
  const config = path.join(os.tmpdir(), `bdi-e2e-empty-${process.pid}.cfg`);
  const saved = process.env.DATABRICKS_CONFIG_FILE;
  await writeFile(config, "");
  process.env.DATABRICKS_CONFIG_FILE = config;
  try {
    return await body();
  } finally {
    if (saved === undefined) delete process.env.DATABRICKS_CONFIG_FILE;
    else process.env.DATABRICKS_CONFIG_FILE = saved;
    await rm(config, { force: true });
  }
}

const MISSING_PROFILE_REASON = 'there\'s no sign-in profile named "NO_SUCH_PROFILE_E2E"';

async function setProfile(value: string | undefined): Promise<void> {
  // The test VS Code has its own throwaway user settings; nothing is written to the fixture.
  await vscode.workspace
    .getConfiguration("databricksBundleInspector")
    .update("profile", value, vscode.ConfigurationTarget.Global);
}

/**
 * Picking a target in the graph changes the graph only. The Problems panel keeps the
 * structural preview, which needs no login, including after a save, and nothing is
 * written into the bundle folder. The preview warns about the widget `run_date`; the
 * Problems panel must keep that warning whatever the graph shows.
 */
export function targetsSuite() {
  describe("picking a target in the graph (needs a real Databricks CLI)", function () {
    let root: string;
    let jobFile: string;
    let notebook: string;
    let original: string;
    let originalNotebook: string;

    const noDatabricksFolder = () =>
      assert.equal(
        existsSync(path.join(root, ".databricks")),
        false,
        "nothing should be written into the bundle folder",
      );

    before(async function () {
      if (!databricksCliAvailable()) this.skip();
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      assert.ok(folder, "the targets fixture should be the open folder");
      root = folder;
      jobFile = path.join(root, "resources", "job.yml");
      original = await readFile(jobFile, "utf8");
      notebook = path.join(root, "src", "load.py");
      originalNotebook = await readFile(notebook, "utf8");

      await waitFor(
        () => problemsWidgets().includes("run_date"),
        "the structural preview's warning in the Problems panel",
      );
      const bundleFile = await vscode.workspace.openTextDocument(path.join(root, "databricks.yml"));
      await vscode.window.showTextDocument(bundleFile);
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
      await waitFor(async () => (await graphData()) !== undefined, "the graph to open");
    });

    after(async function () {
      if (original !== undefined) await writeFile(jobFile, original);
      if (originalNotebook !== undefined) await writeFile(notebook, originalNotebook);
      await setProfile(undefined);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    });

    it("starts on the structural preview", async function () {
      const data = await graphData();
      assert.equal(data?.inspectedTargetMode, "probe");
      assert.deepEqual(graphWidgets(data), ["run_date"]);
      assert.deepEqual(problemsWidgets(), ["run_date"]);
      noDatabricksFolder();
    });

    // When the CLI fails on a real target it still prints a bundle, but one it stopped
    // building part way, so the graph shows the structural preview and the CLI's reason.

    it("a target the CLI rejects shows the preview and leaves the bundle folder alone", async function () {
      // For example a target removed from databricks.yml after the dropdown listed it.
      const data = await pickTarget("no_such_target");

      assert.equal(data?.inspectedTargetMode, "probe");
      assert.match(data?.targetFallbackMessage ?? "", /no_such_target/);
      assert.deepEqual(problemsWidgets(), ["run_date"], "the Problems panel keeps the preview");
      noDatabricksFolder();
    });

    it("with a profile that doesn't exist, the graph shows the preview and the CLI's error", async function () {
      await setProfile("NO_SUCH_PROFILE_E2E");

      const data = await withEmptyCliConfig(() => pickTarget("dev"));

      // Without the fallback the graph said "dev" but held the base task, so it warned
      // about run_date, which dev passes (#136).
      assert.equal(data?.inspectedTargetMode, "probe", "the graph is not labelled dev");
      assert.match(data?.targetFallbackMessage ?? "", /NO_SUCH_PROFILE_E2E/);
      assert.equal(data?.targetFallbackReason, MISSING_PROFILE_REASON);
      assert.deepEqual(graphWidgets(data), ["run_date"], "the preview's warning, labelled as the preview");
      assert.deepEqual(problemsWidgets(), ["run_date"], "the Problems panel keeps the preview");
      noDatabricksFolder();
    });

    describe("signing in for a target (no account used)", function () {
      type Banner = {
        target: string;
        stage: string;
        blockedReason?: string;
        signsInAs?: { profile: string; source: string };
      } | null;
      // The profile setting names this, so the banner says the sign-in uses it, from Settings.
      const FROM_SETTING = { profile: "NO_SUCH_PROFILE_E2E", source: "setting" };
      const banner = () => vscode.commands.executeCommand<Banner>("databricksBundleInspector.test.signIn");
      const HOST = "https://signin-e2e.example.invalid";
      let dir: string;
      let config: string;
      let typed: Array<{ text: string; addNewLine: boolean | undefined }>;
      const saved: Record<string, string | undefined> = {};
      const window = vscode.window as {
        createTerminal: typeof vscode.window.createTerminal;
        showInputBox: typeof vscode.window.showInputBox;
      };
      const originals = { createTerminal: window.createTerminal, showInputBox: window.showInputBox };

      beforeEach(async function () {
        this.timeout(60_000);
        dir = await mkdtemp(path.join(os.tmpdir(), "bdi-e2e-signin-"));
        config = path.join(dir, "databrickscfg");
        await writeFile(config, "");
        for (const key of ["DATABRICKS_CONFIG_FILE", "DATABRICKS_AUTH_STORAGE"]) saved[key] = process.env[key];
        process.env.DATABRICKS_CONFIG_FILE = config;
        // The CLI reads a file token cache, never the OS keychain.
        process.env.DATABRICKS_AUTH_STORAGE = "plaintext";
        typed = [];
        // A stand-in terminal records what would be typed; no shell is started. When
        // watching, a real terminal shows the command too: typed, and still never run.
        window.createTerminal = ((options: vscode.TerminalOptions) => {
          const real = PAUSE_MS > 0 ? originals.createTerminal(options) : undefined;
          return {
            show: () => real?.show(),
            sendText: (text: string, addNewLine?: boolean) => {
              typed.push({ text, addNewLine });
              real?.sendText(text, addNewLine);
            },
            dispose: () => real?.dispose(),
          };
        }) as unknown as typeof vscode.window.createTerminal;
        window.showInputBox = (async () => HOST) as typeof vscode.window.showInputBox;
        await setProfile("NO_SUCH_PROFILE_E2E");
      });

      afterEach(async function () {
        window.createTerminal = originals.createTerminal;
        window.showInputBox = originals.showInputBox;
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await pickTarget(undefined);
        await rm(dir, { recursive: true, force: true });
      });

      const openTerminal = () =>
        vscode.commands.executeCommand("databricksBundleInspector.sidebar.openSignInTerminal", { kind: "graph", root });

      it("a missing sign-in offers the terminal, which gets the command typed and not run", async function () {
        this.timeout(120_000 + 5 * PAUSE_MS);
        if (PAUSE_MS > 0) await vscode.commands.executeCommand("workbench.view.extension.databricksBundleInspector");
        const data = (await pickTarget("dev")) as GraphData & { signIn?: Banner };
        await pause();
        assert.equal(data?.inspectedTargetMode, "probe", "the graph shows the structural preview");
        assert.deepEqual(data?.signIn, { target: "dev", stage: "needed", signsInAs: FROM_SETTING });

        await openTerminal();
        // dev has no workspace host, so the URL was asked for.
        assert.deepEqual(typed, [
          { text: `databricks auth login --host "${HOST}" --profile "NO_SUCH_PROFILE_E2E"`, addNewLine: false },
        ]);
        assert.equal((await banner())?.stage, "terminal");
        await pause();

        // Another profile changing is not this sign-in.
        await writeFile(config, "[someone-else]\nhost = https://other.example.invalid\nauth_type = databricks-cli\n");
        await sleep(1_500);
        assert.equal((await banner())?.stage, "terminal");

        // What `auth login` writes: the profile with browser sign-in, and a copy of the old file.
        await writeFile(`${config}.bak`, "[someone-else]\n");
        await writeFile(
          config,
          `[someone-else]\nhost = https://other.example.invalid\nauth_type = databricks-cli\n\n[NO_SUCH_PROFILE_E2E]\nhost = ${HOST}\nauth_type = databricks-cli\n`,
        );
        await waitFor(async () => (await banner())?.stage === "updated", "the profile-updated banner");
        await pause();

        // Checking again: no token was ever saved, so dev falls back, and the banner starts over.
        const again = (await vscode.commands.executeCommand("databricksBundleInspector.test.checkTargetAgain", "dev")) as GraphData & {
          signIn?: Banner;
        };
        assert.equal(again?.inspectedTargetMode, "probe");
        assert.deepEqual(again?.signIn, { target: "dev", stage: "needed", signsInAs: FROM_SETTING });
        assert.equal(typed.length, 1, "nothing typed again by itself");
        await pause();
        noDatabricksFolder();
      });

      it("picking the preview while the terminal waits clears the banner, and a later sign-in changes nothing", async function () {
        this.timeout(120_000);
        await pickTarget("dev");
        await openTerminal();
        assert.equal((await banner())?.stage, "terminal");

        const preview = (await pickTarget(undefined)) as GraphData & { signIn?: Banner };
        assert.equal(preview?.signIn ?? null, null);
        await writeFile(config, `[NO_SUCH_PROFILE_E2E]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
        await sleep(1_500);
        assert.equal(await banner(), null);
      });

      it("closing the sign-in terminal before a sign-in is saved starts the banner over", async function () {
        this.timeout(120_000);
        // A real terminal, as only VS Code says when one closes. The command is typed and never run.
        let terminal: vscode.Terminal | undefined;
        window.createTerminal = ((options: vscode.TerminalOptions) =>
          (terminal = originals.createTerminal(options))) as typeof vscode.window.createTerminal;
        await pickTarget("dev");
        await openTerminal();
        assert.equal((await banner())?.stage, "terminal");
        assert.ok(terminal, "the sign-in terminal opened");

        terminal.dispose();
        await waitFor(async () => (await banner())?.stage === "needed", "the needs-sign-in banner");
        assert.deepEqual(await banner(), { target: "dev", stage: "needed", signsInAs: FROM_SETTING });
      });

      it("closing the sign-in terminal after the CLI saved a sign-in keeps the saved banner", async function () {
        this.timeout(120_000);
        let terminal: vscode.Terminal | undefined;
        window.createTerminal = ((options: vscode.TerminalOptions) =>
          (terminal = originals.createTerminal(options))) as typeof vscode.window.createTerminal;
        await pickTarget("dev");
        await openTerminal();
        assert.ok(terminal, "the sign-in terminal opened");

        // What `auth login` writes: the profile with browser sign-in, and a copy of the old file.
        await writeFile(`${config}.bak`, "");
        await writeFile(config, `[NO_SUCH_PROFILE_E2E]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
        await waitFor(async () => (await banner())?.stage === "updated", "the profile-updated banner");

        const closed = new Promise<void>((resolve) => {
          const listener = vscode.window.onDidCloseTerminal((t) => t === terminal && (listener.dispose(), resolve()));
        });
        terminal.dispose();
        await closed;
        assert.equal((await banner())?.stage, "updated");
      });

      it("a config file that can't be written: nothing is typed, and the banner says why", async function () {
        if (process.platform === "win32") this.skip();
        this.timeout(60_000);
        await pickTarget("dev");
        await chmod(dir, 0o500);
        try {
          await openTerminal();
          assert.deepEqual(typed, []);
          assert.match((await banner())?.blockedReason ?? "", /can't be written/);
        } finally {
          await chmod(dir, 0o700);
        }
      });

      // The CLI reports a token profile or a file it can't parse differently from a missing
      // sign-in, so each starts from the banner and then changes the file, as a user would.
      it("a token profile with a comment on its header is protected, and fixing it unblocks without picking again", async function () {
        this.timeout(120_000);
        await pickTarget("dev");
        assert.deepEqual(await banner(), { target: "dev", stage: "needed", signsInAs: FROM_SETTING });
        await writeFile(config, `[NO_SUCH_PROFILE_E2E] # keep this token\nhost = ${HOST}\ntoken = fake-test-only\n`);
        await openTerminal();
        assert.equal(typed.length, 0, "nothing typed for a token profile");
        assert.match((await banner())?.blockedReason ?? "", /signs in another way/);

        // The user switches the profile to browser sign-in: the next click plans again.
        await writeFile(config, `[NO_SUCH_PROFILE_E2E]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
        await openTerminal();
        assert.deepEqual(typed.map((entry) => entry.text), [`databricks auth login --host "${HOST}" --profile "NO_SUCH_PROFILE_E2E"`]);
        assert.equal((await banner())?.stage, "terminal");
      });

      it("a blocked banner's Check again plans again", async function () {
        this.timeout(120_000);
        await pickTarget("dev");
        await writeFile(config, `[NO_SUCH_PROFILE_E2E]\nhost = ${HOST}\ntoken = fake-test-only\n`);
        await openTerminal();
        assert.match((await banner())?.blockedReason ?? "", /signs in another way/);
        await writeFile(config, "");
        const again = (await vscode.commands.executeCommand("databricksBundleInspector.test.checkTargetAgain", "dev")) as GraphData & {
          signIn?: Banner;
        };
        assert.deepEqual(again?.signIn, { target: "dev", stage: "needed", signsInAs: FROM_SETTING });
      });

      it("a config file that can't be read, or that the CLI can't read, blocks", async function () {
        this.timeout(120_000);
        await pickTarget("dev");
        await writeFile(config, "[ok]\nhost = https://ok.example.invalid\nnot a key value line\n");
        await openTerminal();
        assert.equal(typed.length, 0);
        assert.match((await banner())?.blockedReason ?? "", /the Databricks CLI can't read/);
        if (process.platform === "win32") return;
        await writeFile(config, "");
        await vscode.commands.executeCommand("databricksBundleInspector.test.checkTargetAgain", "dev");
        await writeFile(config, `[NO_SUCH_PROFILE_E2E]\nhost = ${HOST}\ntoken = fake-test-only\n`);
        await chmod(config, 0o200);
        try {
          await openTerminal();
          assert.equal(typed.length, 0);
          assert.match((await banner())?.blockedReason ?? "", /can't read/);
        } finally {
          await chmod(config, 0o600);
        }
      });

      it("two quick clicks open one terminal", async function () {
        this.timeout(120_000);
        await pickTarget("dev");
        await Promise.all([openTerminal(), openTerminal(), openTerminal()]);
        assert.equal(typed.length, 1);
      });

      it("a sign-in to another profile is not this one's, and neither is a rewrite that changes nothing listed", async function () {
        this.timeout(120_000);
        const web = `[web-e2e]\nhost = ${HOST}\nauth_type = databricks-cli\n`;
        await writeFile(config, web);
        await setProfile("web-e2e");
        await pickTarget("dev");
        await openTerminal();
        assert.deepEqual(typed.map((entry) => entry.text), [`databricks auth login --host "${HOST}" --profile "web-e2e"`]);

        // What `auth login --profile other` writes: a copy of the old file, then the new profile.
        await writeFile(`${config}.bak`, web);
        await writeFile(config, `${web}\n[other]\nhost = https://other.example.invalid\nauth_type = databricks-cli\n`);
        await sleep(1_500);
        assert.equal((await banner())?.stage, "terminal");

        // What `auth login --profile web-e2e` writes again: the same file, and a new copy. The
        // CLI's list can't tell it from a token changed in another profile, so the file alone
        // doesn't count it; the terminal's exit code does, with shell integration (#1060).
        await sleep(50);
        await writeFile(`${config}.bak`, await readFile(config, "utf8"));
        await writeFile(config, await readFile(config, "utf8"));
        await sleep(1_500);
        assert.equal((await banner())?.stage, "terminal");
      });

      it("a sign-in from another terminal under another name counts when the CLI picks the profile by host", async function () {
        this.timeout(120_000);
        // No profile in Settings or the bundle, and ambiguous has a host: the CLI picks the profile by host.
        await setProfile(undefined);
        const data = (await pickTarget("ambiguous")) as GraphData & { signIn?: Banner };
        // A made-up name: the host's first label and a random ending (#1060).
        const made = data?.signIn?.signsInAs?.profile ?? "";
        assert.match(made, /^ambiguous-[a-z0-9]{4}$/);
        assert.deepEqual(data?.signIn, { target: "ambiguous", stage: "needed", signsInAs: { profile: made, source: "new" } });
        await openTerminal();
        assert.deepEqual(typed.map((entry) => entry.text), [`databricks auth login --host "https://ambiguous.example.invalid" --profile "${made}"`]);

        // Another workspace under another name is still not this sign-in.
        await writeFile(config, "[someone-else]\nhost = https://other.example.invalid\nauth_type = databricks-cli\n");
        await sleep(1_500);
        assert.equal((await banner())?.stage, "terminal");

        // What `databricks auth login` in another terminal writes when the user names it `example`.
        await writeFile(`${config}.bak`, await readFile(config, "utf8"));
        await writeFile(
          config,
          "[someone-else]\nhost = https://other.example.invalid\nauth_type = databricks-cli\n\n[example]\nhost = https://ambiguous.example.invalid\nauth_type = databricks-cli\n",
        );
        await waitFor(async () => (await banner())?.stage === "updated", "the profile-updated banner");
      });

      it("a sign-in under another name doesn't count when the checks use a named profile", async function () {
        this.timeout(120_000);
        // The profile setting names NO_SUCH_PROFILE_E2E, which the checks pass to the CLI.
        await pickTarget("dev");
        await openTerminal();
        assert.equal((await banner())?.stage, "terminal");
        await writeFile(`${config}.bak`, "");
        await writeFile(config, `[example]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
        await sleep(1_500);
        assert.equal((await banner())?.stage, "terminal");
      });

      it("a target with no host and no profile signs in as DEFAULT, the only profile the CLI checks it with", async function () {
        this.timeout(120_000);
        await setProfile(undefined);
        const data = (await pickTarget("dev")) as GraphData & { signIn?: Banner };
        assert.deepEqual(data?.signIn, { target: "dev", stage: "needed", signsInAs: { profile: "DEFAULT", source: "default" } });
        // An empty config file holds no DEFAULT the CLI leaves out, so DEFAULT is offered.
        await openTerminal();
        assert.deepEqual(typed.map((entry) => entry.text), [`databricks auth login --host "${HOST}" --profile "DEFAULT"`]);

        // What `auth login --profile DEFAULT` writes: a copy of the old file, then DEFAULT.
        await writeFile(`${config}.bak`, await readFile(config, "utf8"));
        await writeFile(config, `[DEFAULT]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
        await waitFor(async () => (await banner())?.stage === "updated", "the sign-in saved banner");
      });

      it("a target with no host: with other profiles and no DEFAULT listed, DEFAULT isn't offered, as one with no host may be there", async function () {
        this.timeout(120_000);
        await setProfile(undefined);
        await writeFile(config, `[web-e2e]\nhost = ${HOST}\nauth_type = databricks-cli\n`);
        await pickTarget("dev");
        await openTerminal();
        assert.equal(typed.length, 0);
        assert.match((await banner())?.blockedReason ?? "", /doesn't list a "DEFAULT" profile/);
      });

      it("a target with no host: a DEFAULT with a token is not replaced, and the banner says to pick a profile", async function () {
        this.timeout(120_000);
        await setProfile(undefined);
        await pickTarget("dev");
        await writeFile(config, `[DEFAULT]\nhost = ${HOST}\ntoken = fake-test-only\n`);
        await openTerminal();
        assert.equal(typed.length, 0);
        assert.match((await banner())?.blockedReason ?? "", /no workspace address, so the Databricks CLI checks it with the DEFAULT profile/);
      });

      it("a CLI file in Settings with another name is typed as its path", async function () {
        if (process.platform === "win32") this.skip();
        this.timeout(120_000);
        await withLoggingCli({}, async () => {
          const cli = vscode.workspace.getConfiguration("databricksBundleInspector").get<string>("cliPath")!;
          assert.notEqual(path.basename(cli), "databricks");
          await pickTarget("dev");
          await openTerminal();
          assert.deepEqual(typed.map((entry) => entry.text), [`${cli} auth login --host "${HOST}" --profile "NO_SUCH_PROFILE_E2E"`]);
        });
      });
    });

    it("after a fallback, saves refresh the preview without running the target again", async function () {
      if (process.platform === "win32") this.skip();
      await setProfile("NO_SUCH_PROFILE_E2E");
      await withEmptyCliConfig(() => withLoggingCli({}, async (runs) => {
        const picked = await pickTarget("dev");
        assert.equal(picked?.inspectedTargetMode, "probe");

        const document = await vscode.workspace.openTextDocument(jobFile);
        const editor = await vscode.window.showTextDocument(document);
        const before = (await runs()).length;
        for (let i = 0; i < 2; i++) {
          await editor.edit((edit) => edit.insert(document.positionAt(document.getText().length), `# save ${i}\n`));
          await document.save();
          await waitFor(async () => (await runs()).length > before + i, "the save's check");
          await sleep(1000);
        }
        const afterSaves = (await runs()).slice(before);
        assert.deepEqual(afterSaves.filter((run) => run.includes("--target dev")), [], "the failing target is not run on save");
        const data = await graphData();
        assert.equal(data?.inspectedTargetMode, "probe");
        assert.equal(data?.targetFallbackReason, MISSING_PROFILE_REASON, "the note stays");

        // Picking the target again retries it.
        const count = (await runs()).length;
        await pickTarget("dev");
        assert.ok((await runs()).slice(count).some((run) => run.includes("--target dev")), "picking again runs the target");
      }));
      await writeFile(jobFile, original);
      await setProfile(undefined);
      noDatabricksFolder();
    });

    it("picking the preview while a slow target is still checked shows the preview (needs a login)", async function () {
      if (!profile || process.platform === "win32") this.skip();
      await setProfile(profile);
      await withLoggingCli({ slowTarget: "dev" }, async () => {
        const slow = pickTarget("dev");
        await sleep(200);
        await pickTarget(undefined);
        await slow;
        await sleep(500);
        assert.equal((await graphData())?.inspectedTargetMode, "probe", "the last pick wins");
      });
      await setProfile(undefined);
    });

    it("a real target changes the graph, not the Problems panel (needs a login)", async function () {
      if (!profile) this.skip();
      await setProfile(profile);

      const data = await pickTarget("dev");

      assert.equal(data?.inspectedTargetMode, "target");
      assert.equal(data?.inspectedTarget, "dev");
      assert.equal(jobName(data), "targets-e2e-nightly");
      // The CLI gives a workspace path; the inspector reads the local notebook instead,
      // so "no warning" below means checked, not skipped.
      assert.ok(notebookFound(data), "the graph should find the local notebook");
      assert.deepEqual(graphWidgets(data), [], "dev passes run_date");
      assert.deepEqual(problemsWidgets(), ["run_date"], "the Problems panel keeps the preview");
      noDatabricksFolder();
    });

    it("a notebook saved while a target is shown is checked in the graph (needs a login)", async function () {
      if (!profile) this.skip();
      const document = await vscode.workspace.openTextDocument(notebook);
      const editor = await vscode.window.showTextDocument(document);
      // A widget nobody passes: the preview and dev both warn about it.
      await editor.edit((edit) =>
        edit.insert(document.positionAt(document.getText().length), 'region = dbutils.widgets.get("region")\n'),
      );
      await document.save();

      await waitFor(
        async () => graphWidgets(await graphData()).includes("region"),
        "the graph to check the saved notebook",
      );
      const data = await graphData();
      assert.equal(data?.inspectedTargetMode, "target", "the graph stays on dev");
      assert.deepEqual(graphWidgets(data), ["region"], "dev still passes run_date");
      await waitFor(() => problemsWidgets().includes("region"), "the Problems panel to check it too");
      assert.deepEqual(problemsWidgets(), ["region", "run_date"], "the Problems panel keeps the preview");
      noDatabricksFolder();

      // Put the notebook back for the next case.
      await writeFile(notebook, originalNotebook);
      await waitFor(() => !problemsWidgets().includes("region"), "the region warning to clear");
    });

    it("after a save, the Problems panel stays on the preview and the graph on the target (needs a login)", async function () {
      if (!profile) this.skip();
      const document = await vscode.workspace.openTextDocument(jobFile);
      const editor = await vscode.window.showTextDocument(document);
      const start = document.getText().indexOf("targets-e2e-nightly");
      await editor.edit((edit) =>
        edit.insert(document.positionAt(start + "targets-e2e-nightly".length), "-renamed"),
      );
      await document.save();

      await waitFor(
        async () => jobName(await graphData()) === "targets-e2e-nightly-renamed",
        "the graph to show the saved change",
      );
      const data = await graphData();
      assert.equal(data?.inspectedTargetMode, "target", "the graph stays on dev");
      assert.deepEqual(problemsWidgets(), ["run_date"], "the Problems panel keeps the preview");
      noDatabricksFolder();
    });

    it("several matching profiles: the graph offers a choice, which is saved, with no pop-up", async function () {
      // Two profiles for the `ambiguous` target's made-up workspace, in a throwaway config.
      // The tests run in the extension's own process, so the CLI it starts sees this.
      const config = path.join(os.tmpdir(), `bdi-e2e-profiles-${process.pid}.cfg`);
      await writeFile(
        config,
        "[first-one]\nhost = https://ambiguous.example.invalid\ntoken = dapi-fake-1\n\n" +
          "[second one]\nhost = https://ambiguous.example.invalid\ntoken = dapi-fake-2\n",
      );
      const savedEnv = {
        DATABRICKS_CONFIG_FILE: process.env.DATABRICKS_CONFIG_FILE,
        DATABRICKS_CONFIG_PROFILE: process.env.DATABRICKS_CONFIG_PROFILE,
        DATABRICKS_HOST: process.env.DATABRICKS_HOST,
      };
      const { showWarningMessage, showQuickPick } = vscode.window;
      const warnings: string[] = [];
      let offered: string[] = [];
      try {
        process.env.DATABRICKS_CONFIG_FILE = config;
        delete process.env.DATABRICKS_CONFIG_PROFILE;
        delete process.env.DATABRICKS_HOST;
        await setProfile(undefined);
        (vscode.window as any).showWarningMessage = async (message: string) => {
          warnings.push(message);
          return undefined;
        };
        (vscode.window as any).showQuickPick = async (items: vscode.QuickPickItem[]) => {
          offered = items.map((item) => item.label);
          return items.find((item) => item.label === "second one");
        };

        const data = await pickTarget("ambiguous");

        assert.deepEqual(data?.profileChoice?.names, ["first-one", "second one"]);
        assert.deepEqual(warnings, [], "the choice is offered in the graph, not in a pop-up");
        assert.deepEqual(problemsWidgets(), ["run_date"], "the Problems panel keeps the preview");

        const after = await vscode.commands.executeCommand<GraphData | undefined>(
          "databricksBundleInspector.test.chooseProfileFromGraph",
        );

        assert.deepEqual(offered, ["first-one", "second one"], "only the matching profiles are offered");
        assert.equal(
          vscode.workspace.getConfiguration("databricksBundleInspector").get("profile"),
          "second one",
        );
        // Checked again with that profile: the made-up workspace can't be reached, but the
        // CLI no longer reports several profiles.
        assert.equal(after?.profileChoice ?? null, null);
        noDatabricksFolder();
      } finally {
        (vscode.window as any).showWarningMessage = showWarningMessage;
        (vscode.window as any).showQuickPick = showQuickPick;
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await rm(config, { force: true });
        await setProfile(undefined);
      }
    });

    it("several matching profiles: a Use <profile> button saves that one without the picker, and only a name on offer (#983)", async function () {
      const config = path.join(os.tmpdir(), `bdi-e2e-profile-buttons-${process.pid}.cfg`);
      await writeFile(
        config,
        "[first-one]\nhost = https://ambiguous.example.invalid\ntoken = dapi-fake-1\n\n" +
          "[second one]\nhost = https://ambiguous.example.invalid\ntoken = dapi-fake-2\n",
      );
      const savedEnv = {
        DATABRICKS_CONFIG_FILE: process.env.DATABRICKS_CONFIG_FILE,
        DATABRICKS_CONFIG_PROFILE: process.env.DATABRICKS_CONFIG_PROFILE,
        DATABRICKS_HOST: process.env.DATABRICKS_HOST,
      };
      const { showQuickPick } = vscode.window;
      let pickers = 0;
      const saved = () => vscode.workspace.getConfiguration("databricksBundleInspector").get("profile") || undefined;
      try {
        process.env.DATABRICKS_CONFIG_FILE = config;
        delete process.env.DATABRICKS_CONFIG_PROFILE;
        delete process.env.DATABRICKS_HOST;
        await setProfile(undefined);
        (vscode.window as any).showQuickPick = async () => {
          pickers++;
          return undefined;
        };

        const data = await pickTarget("ambiguous");
        assert.deepEqual(data?.profileChoice?.names, ["first-one", "second one"]);

        // Near miss: a name the banner does not offer is not saved, and nothing is checked again.
        const refused = await vscode.commands.executeCommand<GraphData | undefined>(
          "databricksBundleInspector.test.chooseProfileFromGraph", "someone-else",
        );
        assert.equal(saved(), undefined);
        assert.deepEqual(refused?.profileChoice?.names, ["first-one", "second one"]);

        const after = await vscode.commands.executeCommand<GraphData | undefined>(
          "databricksBundleInspector.test.chooseProfileFromGraph", "first-one",
        );
        assert.equal(saved(), "first-one");
        assert.equal(pickers, 0, "no picker opens");
        assert.equal(after?.profileChoice ?? null, null, "checked again with that profile");
        noDatabricksFolder();
      } finally {
        (vscode.window as any).showQuickPick = showQuickPick;
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await rm(config, { force: true });
        await setProfile(undefined);
      }
    });

    it("the Choose Databricks Login Profile command: lists every profile, can clear it, and says when there are none", async function () {
      const config = path.join(os.tmpdir(), `bdi-e2e-profiles-cmd-${process.pid}.cfg`);
      const savedConfigFile = process.env.DATABRICKS_CONFIG_FILE;
      const { showQuickPick, showInformationMessage } = vscode.window;
      const infos: string[] = [];
      let offered: string[] = [];
      let answer = "";
      try {
        await writeFile(
          config,
          "[alpha]\nhost = https://a.example.invalid\ntoken = x\n\n[beta]\nhost = https://b.example.invalid\ntoken = y\n",
        );
        process.env.DATABRICKS_CONFIG_FILE = config;
        (vscode.window as any).showQuickPick = async (items: vscode.QuickPickItem[]) => {
          offered = items.map((item) => item.label);
          return items.find((item) => item.label === answer);
        };
        (vscode.window as any).showInformationMessage = async (message: string) => {
          infos.push(message);
          return undefined;
        };
        const profileSetting = () =>
          vscode.workspace.getConfiguration("databricksBundleInspector").get<string>("profile") ?? "";

        answer = "beta";
        await vscode.commands.executeCommand("databricksBundleInspector.chooseProfile");
        assert.deepEqual(offered, ["alpha", "beta", "Use the Databricks CLI's own choice"]);
        assert.equal(profileSetting(), "beta");

        answer = "Use the Databricks CLI's own choice";
        await vscode.commands.executeCommand("databricksBundleInspector.chooseProfile");
        assert.equal(profileSetting(), "", "the saved profile is cleared");

        await writeFile(config, "");
        offered = [];
        await vscode.commands.executeCommand("databricksBundleInspector.chooseProfile");
        assert.deepEqual(offered, [], "no list without profiles");
        assert.equal(infos.length, 1);
        assert.match(infos[0]!, /No Databricks login profiles were found/);
      } finally {
        (vscode.window as any).showQuickPick = showQuickPick;
        (vscode.window as any).showInformationMessage = showInformationMessage;
        if (savedConfigFile === undefined) delete process.env.DATABRICKS_CONFIG_FILE;
        else process.env.DATABRICKS_CONFIG_FILE = savedConfigFile;
        await rm(config, { force: true });
        await setProfile(undefined);
      }
    });

    it("the panel's links open the target's own line in databricks.yml (#777, no login)", async function () {
      // A local fake workspace answers the CLI's sign-in calls, so the real CLI resolves dev
      // and nothing reaches a real workspace. The extension starts the CLI from this process.
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:targets");
      const bundleFile = path.join(root, "databricks.yml");
      const originalBundle = await readFile(bundleFile, "utf8");
      const config = path.join(os.tmpdir(), `bdi-e2e-fake-workspace-${process.pid}.cfg`);
      const names = ["DATABRICKS_HOST", "DATABRICKS_TOKEN", "DATABRICKS_CONFIG_FILE", "DATABRICKS_CONFIG_PROFILE"];
      const savedEnv = Object.fromEntries(names.map((name) => [name, process.env[name]]));
      const server: Server = createServer((request, response) => {
        const url = request.url?.split("?")[0] ?? "";
        const body = url.endsWith("/scim/v2/Me")
          ? { id: "1", userName: "tester@example.com", active: true }
          : url.endsWith("/workspace/get-status")
            ? { object_type: "DIRECTORY", path: "/fake" }
            : {};
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
      });
      let browser: Browser | undefined;
      let sessionId = "";
      let contextId = 0;
      const evaluate = async (expression: string) => {
        const result = await browser!.call("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true }, sessionId);
        assert.ok(!result.exceptionDetails, `panel script must run: ${JSON.stringify(result.exceptionDetails)}`);
        return result.result?.value;
      };
      /** Clicks the first element of `selector` whose text has `text`; false when there is none. */
      const clickText = (selector: string, text: string) =>
        browser!.callFunction(`function(selector, text) {
          const element = [...document.querySelectorAll(selector)].find(item => item.textContent.includes(text));
          element?.click();
          return Boolean(element);
        }`, [selector, text], sessionId, contextId);
      /** Waits for VS Code to show databricks.yml with the cursor on the line holding `text`. */
      const openedAt = (text: string) =>
        waitFor(() => {
          const editor = vscode.window.activeTextEditor;
          return Boolean(editor?.document.fileName.endsWith("databricks.yml")) &&
            editor!.document.lineAt(editor!.selection.active.line).text.includes(text);
        }, `databricks.yml open on the line with ${text}`);
      try {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        await writeFile(config, "");
        process.env.DATABRICKS_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        process.env.DATABRICKS_TOKEN = "fake-token";
        process.env.DATABRICKS_CONFIG_FILE = config;
        delete process.env.DATABRICKS_CONFIG_PROFILE;
        await setProfile(undefined);

        const data = await pickTarget("dev");
        assert.equal(data?.inspectedTargetMode, "target", `dev should be read: ${data?.targetFallbackMessage}`);

        // Attach to the panel on screen (not a hidden copy at 300x150).
        browser = await connectBrowser(process.env.E2E_CDP_PORT);
        await waitFor(async () => {
          const { targetInfos } = await browser!.call("Target.getTargets");
          for (const target of targetInfos.filter((item: any) => item.type === "iframe" && item.url.startsWith("vscode-webview://"))) {
            const attached = await browser!.call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
            const { frameTree } = await browser!.call("Page.getFrameTree", {}, attached.sessionId);
            const frames: any[] = [];
            const visit = (node: any) => { frames.push(node.frame); for (const child of node.childFrames ?? []) visit(child); };
            visit(frameTree);
            for (const frame of frames) {
              const world = await browser!.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: "dbi-targets-test" }, attached.sessionId);
              sessionId = attached.sessionId;
              contextId = world.executionContextId;
              if (await evaluate(`(Boolean(document.querySelector('[data-overview-open="resources.jobs.nightly"]')) || document.querySelectorAll(".react-flow__node").length > 0) && !(innerWidth === 300 && innerHeight === 150)`)) return true;
            }
            await browser!.call("Target.detachFromTarget", { sessionId: attached.sessionId });
          }
          return false;
        }, "the panel");
        await evaluate(`document.querySelector('[data-overview-open="resources.jobs.nightly"]')?.click()`);
        await waitFor(() => clickText(".react-flow__node", "load") as Promise<boolean>, "the load task's box");

        // The parameter only dev passes: its link opens dev's line, not the job file.
        await waitFor(() => clickText('[role="button"]', "run_date") as Promise<boolean>, "the run_date parameter link");
        await openedAt("run_date:");

        // dev's notebook path, made wrong: the problem in the panel's list opens dev's line.
        await writeFile(bundleFile, originalBundle.replace("notebook_path: ./src/load.py", "notebook_path: ./src/lod.py"));
        await waitFor(
          async () => ((await graphData())?.inspectorIssues ?? []).some((issue) => issue.kind === "missing_file"),
          "the missing notebook in dev",
        );
        const missing = (await graphData())!.inspectorIssues.filter((issue) => issue.kind === "missing_file");
        assert.equal(missing.length, 1, JSON.stringify(missing));
        const cliNotFound = (await graphData())!.inspectorIssues.filter((issue) => issue.kind === "cli_diagnostic" && / not found$/.test(issue.title));
        assert.deepEqual(cliNotFound, [], "the CLI's own line for the same file is left out");
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(path.join(root, "resources", "job.yml")));
        await waitFor(() => clickText('[role="button"]', missing[0]!.title) as Promise<boolean>, "the missing notebook in the issue list");
        await openedAt("notebook_path: ./src/lod.py");
        noDatabricksFolder();
      } finally {
        browser?.close();
        await writeFile(bundleFile, originalBundle);
        for (const [name, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(config, { force: true });
        await setProfile(undefined);
      }
    });

    it("picking the structural preview again shows the preview in the graph", async function () {
      const data = await pickTarget(undefined);

      assert.equal(data?.inspectedTargetMode, "probe");
      assert.ok(graphWidgets(data).includes("run_date"));
      noDatabricksFolder();
    });
  });
}
