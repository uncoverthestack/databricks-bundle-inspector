import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
/**
 * Runs the e2e suite inside a real VS Code with this extension loaded.
 * Build first with `npm run test:e2e`, which bundles this file to out/e2e.
 */
import { cp, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { readOptions, versionToRun } from "./options.js";
import { runTests } from "@vscode/test-electron";
import { folderIgnoresCase, swapLetterCase } from "../../bundle/pathCase.js";


/** The `databricks` on this process's PATH, as `{ E2E_REAL_CLI }`, or nothing when there is none. */
function realDatabricksCli(): { E2E_REAL_CLI?: string } {
  try {
    const found = execFileSync(process.platform === "win32" ? "where" : "which", ["databricks"], { encoding: "utf8" })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    // `where` lists every match, including extensionless files; Windows runs the .exe.
    const cli = found.find((file) => /\.exe$/i.test(file)) ?? found[0];
    return cli ? { E2E_REAL_CLI: cli } : {};
  } catch {
    return {};
  }
}

/**
 * A repository of its own with the fixture's `old` folder committed, and a branch made from that one
 * with the `new` folder on disk: a bundle in the middle of a piece of work. There is no server and no
 * branch called main, so nothing can count on either.
 */
async function branchWithChanges(fixture: string): Promise<string> {
  const folder = path.join(await mkdtemp(path.join(os.tmpdir(), "dbi-changes-")), "shop");
  await cp(path.join(fixture, "old"), folder, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "init.defaultBranch=trunk", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: folder });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "old");
  git("checkout", "-qb", "feature");
  for (const name of await readdir(folder)) if (name !== ".git") await rm(path.join(folder, name), { recursive: true });
  await cp(path.join(fixture, "new"), folder, { recursive: true });
  // A copy keeps the file's time on Windows. With the same size too, Git takes a changed file for the old one.
  const now = new Date();
  for (const entry of await readdir(path.join(fixture, "new"), { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) await utimes(path.join(folder, path.relative(path.join(fixture, "new"), entry.parentPath), entry.name), now, now);
  }
  return folder;
}

async function main() {
  const options = readOptions(process.argv.slice(2), process.env);
  const root = path.resolve(__dirname, "../..");
  // Set in terminals inside VS Code; it would make the test VS Code start as plain Node.
  delete process.env.ELECTRON_RUN_AS_NODE;
  // A fresh, short user data dir: macOS caps VS Code's socket path at 103 characters,
  // and a clean profile means no leftover cliPath setting.
  const userData = await mkdtemp(path.join(os.tmpdir(), "dbi-e2e-"));
  const suite = options.suite;
  // Only the suites that read the rendered graph, or VS Code's own rows, need Chromium's loopback debugging interface.
  let debuggingPort: number | undefined;
  if (suite === "graphRefresh" || suite === "targets" || suite === "themes" || suite === "overview" || suite === "pipelineFlow" || suite === "runtimeSecrets" || suite === "lakebaseBranches" || suite === "jobIssues" || suite === "bundleChanges" || suite === "sidebar") {
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    debuggingPort = (server.address() as net.AddressInfo).port;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  let folder = path.join(root, options.fixture);
  // `--folder-case other` opens the folder under another letter case, as happens when
  // someone types a path by hand. That path only exists where the file system ignores case.
  if (options.folderCase === "other") {
    if (!(await folderIgnoresCase(folder))) {
      console.log("Skipped: this file system tells letter case apart, so the folder has one spelling.");
      return;
    }
    folder = path.join(path.dirname(folder), swapLetterCase(path.basename(folder)));
  }
  // A multi-root workspace whose folders the suite removes and adds back, which VS Code
  // writes to the .code-workspace file: run it on a copy, so the fixture stays as it is.
  if (suite === "workspaceChanges") {
    const copy = path.join(await mkdtemp(path.join(os.tmpdir(), "dbi-ws-")), "workspace-changes");
    await cp(folder, copy, { recursive: true });
    folder = path.join(copy, "workspace-changes.code-workspace");
  }
  // These suites edit bundle and SQL files to exercise save refreshes. Run copies:
  // a debugger failure must not leave a tracked fixture changed for the next run.
  // runtimeSecrets and lakebaseBranches open unit-test fixtures, which must stay free of a .databricks folder.
  // jobIssues rewrites its bundle so only a note is left (#1025).
  if (suite === "pipelineFlow" || suite === "overview" || suite === "runtimeSecrets" || suite === "lakebaseBranches" || suite === "jobIssues") {
    const copy = path.join(await mkdtemp(path.join(os.tmpdir(), "dbi-fixture-")), suite);
    await cp(folder, copy, { recursive: true });
    folder = copy;
  }
  if (suite === "bundleChanges") {
    folder = await branchWithChanges(folder);
    // Right-click menus drawn by VS Code itself: a test can't see one the system draws, as macOS does.
    await mkdir(path.join(userData, "User"), { recursive: true });
    await writeFile(path.join(userData, "User", "settings.json"), JSON.stringify({ "window.menuStyle": "custom" }));
  }
  await runTests({
    // The version in .github/vscode-version, so a new VS Code release can't fail the merge
    // queue (#966, #968). --vscode-version or E2E_VSCODE_VERSION picks another, such as
    // "stable" or "1.149.1".
    version: versionToRun(options.vscodeVersion, readFileSync(path.join(root, ".github/vscode-version"), "utf8")),
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(root, "out/e2e/suite/index.cjs"),
    // `npm run test:e2e:watch` sets this so each popup stays on screen long enough to read.
    // Runner arguments pick the suite and fixture; legacy E2E_* variables also work.
    extensionTestsEnv: {
      E2E_PAUSE_MS: options.pauseMs,
      E2E_SUITE: suite,
      // Runtime end-of-support findings depend on the day (#485): a fixed one, as in the unit tests.
      DATABRICKS_BUNDLE_INSPECTOR_TODAY: "2026-11-24",
      ...(debuggingPort ? { E2E_CDP_PORT: String(debuggingPort) } : {}),
      // A ~/.databrickscfg profile for the cases that need a login (see the targets fixture).
      // Always set, empty without one: VS Code can pick the variable up from the user's
      // environment otherwise (macOS passes `launchctl setenv` values to every app), and
      // the login cases would then use a real workspace nobody asked for.
      INSPECTOR_TEST_PROFILE: options.profile ?? "",
      // The extension checks the open bundle as soon as VS Code starts. A real CLI found
      // then stays cached for the session, so this suite starts with none on the PATH.
      ...(suite === "cliNotFound"
        ? {
            // Real programs for the Windows cases, which can't run the suite's #!/bin/sh fakes:
            // the Databricks CLI found before the PATH below replaces it, and this Node.js.
            ...realDatabricksCli(),
            E2E_NODE: process.execPath,
            PATH: process.platform === "win32" ? "C:\\Windows\\System32" : "/usr/bin:/bin",
            // On Windows the extension also reads the `Path` stored in the registry, which holds a real CLI.
            INSPECTOR_TEST_NO_STORED_PATH: "1",
          }
        : {}),
    },
    launchArgs: [
      folder,
      `--user-data-dir=${userData}`,
      "--disable-extensions",
      // Keeps test runs out of PostHog.
      "--disable-telemetry",
      // Keep drawing while another window covers this one. Chromium pauses a covered window,
      // so layout tests that resize the panel time out when someone works on the machine
      // while the tests run (seen on 2026-11-10).
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      ...(debuggingPort ? [`--remote-debugging-port=${debuggingPort}`] : []),
      // Otherwise VS Code reads the PATH back from the login shell.
      ...(suite === "cliNotFound" ? ["--force-disable-user-env"] : []),
    ],
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
