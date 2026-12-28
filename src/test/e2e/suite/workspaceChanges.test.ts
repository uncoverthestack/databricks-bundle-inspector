import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";

/**
 * A multi-root workspace (a copy of fixtures/workspace-changes, see runTest.ts) whose
 * bundles share a file, and whose folders and bundles come and go while it is open.
 * Every result is the real Databricks CLI's.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ShownBundle {
  root: string;
  status: string;
  problems: { description: string };
  targets: { targets: Array<{ target: string }> };
}

async function bundles(): Promise<ShownBundle[]> {
  return (await vscode.commands.executeCommand<{ bundles: ShownBundle[] }>("databricksBundleInspector.test.sidebar"))!.bundles;
}

async function waitFor(ready: () => Promise<boolean> | boolean, what: string, timeoutMs = 60_000): Promise<void> {
  for (let waited = 0; waited < timeoutMs; waited += 100) {
    if (await ready()) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** No check running or waiting to start. */
async function idle(): Promise<void> {
  await waitFor(
    async () =>
      !(await vscode.commands.executeCommand<{ checksPending: boolean }>("databricksBundleInspector.test.statusBar"))!.checksPending,
    "the checks to finish",
  );
}

/** The fixture's folders sit side by side; the workspace file is next to them. */
function base(): string {
  const file = vscode.workspace.workspaceFile;
  assert.ok(file, "the workspace-changes fixture opens as a .code-workspace");
  return path.dirname(file.fsPath);
}
const folder = (name: string) => path.join(base(), name);
const bundleFile = (name: string) => path.join(folder(name), "databricks.yml");
const shown = async (name: string) => (await bundles()).find((bundle) => bundle.root === folder(name));
const sharedFindings = () =>
  vscode.languages
    .getDiagnostics(vscode.Uri.file(path.join(base(), "shared", "job.yml")))
    .filter((diagnostic) => diagnostic.source?.startsWith("Bundle Inspector"));

async function removeFolder(name: string): Promise<void> {
  const index = vscode.workspace.workspaceFolders!.findIndex((f) => f.uri.fsPath === folder(name));
  assert.ok(index >= 0 && vscode.workspace.updateWorkspaceFolders(index, 1), `remove ${name}`);
  await waitFor(async () => !(await shown(name)), `${name} to leave the sidebar`);
}

async function addFolder(name: string): Promise<void> {
  vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders!.length, 0, { uri: vscode.Uri.file(folder(name)) });
  await waitFor(async () => (await shown(name))?.problems.description.includes("structural preview") ?? false, `${name} to be checked`);
  await idle();
}

/**
 * Makes one folder and waits until VS Code has seen it. On Linux it can miss what is made in a
 * folder the instant that folder is (#257, #284), a folder inside it too, which Check All covers.
 */
async function makeSeenFolder(made: string): Promise<void> {
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(made), path.basename(made)), false, true, true);
  try {
    const seen = new Promise<void>((resolve, reject) => {
      watcher.onDidCreate(() => resolve());
      setTimeout(() => reject(new Error(`VS Code never reported the new folder ${path.basename(made)}`)), 10_000);
    });
    await Promise.all([seen, mkdir(made)]);
  } finally {
    watcher.dispose();
  }
}

/** Replaces a document's text in the editor, without saving. */
async function replaceText(document: vscode.TextDocument, text: string): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
  await vscode.workspace.applyEdit(edit);
}

/** What a command says in popups, none of which stays on screen. */
async function messagesOf(command: string): Promise<string[]> {
  const window = vscode.window as Record<string, unknown>;
  const kinds = ["showErrorMessage", "showWarningMessage", "showInformationMessage"];
  const originals = Object.fromEntries(kinds.map((kind) => [kind, window[kind]]));
  const messages: string[] = [];
  for (const kind of kinds) window[kind] = async (message: string) => void messages.push(message);
  try {
    await vscode.commands.executeCommand(command);
  } finally {
    Object.assign(window, originals);
  }
  return messages;
}

function realCli(): string | undefined {
  try {
    return execFileSync(process.platform === "win32" ? "where" : "which", ["databricks"], { encoding: "utf8" })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
  } catch {
    return undefined;
  }
}

export function workspaceChangesSuite(): void {
  describe("Bundle Inspector: workspace changes", function () {
    this.timeout(120_000);

    before(async function () {
      if (!realCli()) this.skip();
      await vscode.extensions.getExtension("UncoverTheStack.databricks-bundle-inspector")!.activate();
      await waitFor(async () => (await bundles()).length === 4, "the four bundles");
      await waitFor(
        async () => (await bundles()).every((bundle) => bundle.problems.description.includes("structural preview")),
        "every bundle's first check",
      );
      await idle();
    });

    it("a finding in a file three bundles load shows once, naming each, and counts for each", async () => {
      const findings = sharedFindings();
      assert.equal(findings.length, 1, JSON.stringify(findings.map((d) => d.source)));
      assert.equal(findings[0]!.source, "Bundle Inspector (alpha, beta, gamma)");
      for (const name of ["alpha", "beta", "gamma"]) {
        assert.equal((await shown(name))?.problems.description, "1 · structural preview", name);
      }
    });

    it("removing one of those bundles keeps the others' finding in the shared file", async () => {
      await removeFolder("beta");
      try {
        await idle();
        const findings = sharedFindings();
        assert.equal(findings.length, 1);
        assert.equal(findings[0]!.source, "Bundle Inspector (alpha, gamma)");
        assert.equal((await shown("alpha"))?.problems.description, "1 · structural preview");
      } finally {
        await addFolder("beta");
      }
    });

    it("lists a target a `<<` merge brings in, and opens it where the anchor writes it", async () => {
      const alpha = await shown("alpha");
      assert.deepEqual(alpha?.targets.targets.map((t) => t.target), ["dev", "staging"]);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("databricksBundleInspector.sidebar.openTarget", folder("alpha"), "staging");
      const editor = vscode.window.activeTextEditor;
      assert.equal(editor?.document.fileName, bundleFile("alpha"));
      assert.equal(editor?.document.lineAt(editor.selection.active.line).text, "  staging:");
    });

    it("opens a target at its line in the editor's text, unsaved edits included", async () => {
      const document = await vscode.workspace.openTextDocument(bundleFile("alpha"));
      const original = document.getText();
      try {
        await vscode.window.showTextDocument(document);
        await replaceText(document, "\n\n\n\n\n" + original);
        await vscode.commands.executeCommand("databricksBundleInspector.sidebar.openTarget", folder("alpha"), "dev");
        const editor = vscode.window.activeTextEditor;
        assert.equal(editor?.document.lineAt(editor.selection.active.line).text, "  dev:");
      } finally {
        await replaceText(document, original);
        await document.save();
        await idle();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("names each task in the problem list, also when tasks share an anchor and so a line", async () => {
      const window = vscode.window as { showQuickPick: typeof vscode.window.showQuickPick };
      const showQuickPick = window.showQuickPick;
      let offered: vscode.QuickPickItem[] = [];
      window.showQuickPick = (async (items: readonly vscode.QuickPickItem[]) => {
        offered = [...items];
        return undefined;
      }) as unknown as typeof vscode.window.showQuickPick;
      try {
        await vscode.commands.executeCommand("databricksBundleInspector.sidebar.openProblems", { kind: "problems", root: folder("anchored") });
      } finally {
        window.showQuickPick = showQuickPick;
      }
      const tasks = offered
        .filter((item) => item.kind !== vscode.QuickPickItemKind.Separator && item.label.includes("missing_notebook"))
        .map((item) => /^\$\(\w+\) (\w+) · /.exec(item.label)?.[1]);
      assert.deepEqual(tasks.sort(), ["load_a", "load_b", "load_c"], JSON.stringify(offered.map((item) => item.label)));
    });

    it("after a bundle's graph fails to open, its Graph row doesn't show the graph before it", async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("databricksBundleInspector.sidebar.inspect", { kind: "graph", root: folder("alpha") });
      const graphName = async () =>
        (await vscode.commands.executeCommand<{ parsedBundle?: { bundle?: { name?: string } } }>("databricksBundleInspector.test.graphData"))
          ?.parsedBundle?.bundle?.name;
      assert.equal(await graphName(), "alpha");
      const displayed = () => vscode.commands.executeCommand<{ bundleRoot: string; checkedAt: string }>(
        "databricksBundleInspector.test.displayedInspection",
      );
      const previous = await displayed();
      const original = await readFile(bundleFile("beta"), "utf8");
      const window = vscode.window as Record<string, unknown>;
      const popups = { showErrorMessage: window.showErrorMessage, showWarningMessage: window.showWarningMessage };
      let shownMessages = 0;
      window.showErrorMessage = window.showWarningMessage = async () => {
        shownMessages++;
        return undefined;
      };
      try {
        await writeFile(bundleFile("beta"), "bundle: [\n");
        await idle();
        await vscode.commands.executeCommand("databricksBundleInspector.sidebar.inspect", { kind: "graph", root: folder("beta") });
        const afterFirst = shownMessages;
        assert.ok(afterFirst > 0, "the failed check says so");
        // Clicked again: it checks beta again and says why it fails, not alpha's graph as beta's.
        await vscode.commands.executeCommand("databricksBundleInspector.sidebar.inspect", { kind: "graph", root: folder("beta") });
        assert.ok(shownMessages > afterFirst, "the second click checks beta again");
        assert.equal(await graphName(), "alpha", "a failed switch keeps the previously published graph");
        assert.deepEqual(await displayed(), previous, "a failed switch keeps that graph's bundle and checked time");
      } finally {
        Object.assign(window, popups);
        await writeFile(bundleFile("beta"), original);
        await idle();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("finds a bundle made on disk while the folder is open", async () => {
      const made = path.join(folder("alpha"), "made-later");
      try {
        await makeSeenFolder(made);
        await writeFile(path.join(made, "databricks.yml"), "bundle:\n  name: made_later\n\ntargets:\n  dev:\n    default: true\n");
        await waitFor(async () => (await bundles()).some((bundle) => bundle.root === made), "the new bundle in the sidebar");
        await waitFor(async () => (await bundles()).find((bundle) => bundle.root === made)?.problems.description === "none found · structural preview", "its check");
      } finally {
        await rm(made, { recursive: true, force: true });
        // Its watcher's check finds the file gone and forgets the bundle.
        await vscode.commands.executeCommand("databricksBundleInspector.checkAllBundles");
        await waitFor(async () => !(await bundles()).some((bundle) => bundle.root === made), "the deleted bundle to leave");
        await idle();
      }
    });

    it("Check All finds a bundle the file watcher missed", async () => {
      const made = path.join(folder("alpha"), "hidden-from-watcher");
      await mkdir(made);
      try {
        await writeFile(path.join(made, "databricks.yml"), "bundle:\n  name: missed\n\ntargets:\n  dev:\n    default: true\n");
        // Long enough for a watcher event to arrive, had there been one.
        await sleep(3_000);
        assert.ok(!(await bundles()).some((bundle) => bundle.root === made), "the watcher should not report it");
        await vscode.commands.executeCommand("databricksBundleInspector.checkAllBundles");
        const found = (await bundles()).find((bundle) => bundle.root === made);
        assert.equal(found?.problems.description, "none found · structural preview", JSON.stringify(found));
      } finally {
        await rm(made, { recursive: true, force: true });
        await vscode.commands.executeCommand("databricksBundleInspector.checkAllBundles");
        await waitFor(async () => !(await bundles()).some((bundle) => bundle.root === made), "the deleted bundle to leave");
        await idle();
      }
    });

    it("a Git worktree made inside a repository: its copy of a bundle is listed once saved, a new bundle right away (#1332)", async () => {
      const worktree = path.join(folder("alpha"), ".worktrees", "feature");
      const onlyThere = path.join(worktree, "only-there");
      const listed = async (root: string) => (await bundles()).some((bundle) => bundle.root === root);
      try {
        for (const made of [path.dirname(worktree), worktree, onlyThere]) await makeSeenFolder(made);
        await writeFile(path.join(worktree, ".git"), `gitdir: ${path.join(folder("alpha"), ".git", "worktrees", "feature")}\n`);
        const copy = path.join(worktree, "databricks.yml");
        await writeFile(copy, await readFile(bundleFile("alpha"), "utf8"));
        await writeFile(path.join(onlyThere, "databricks.yml"), "bundle:\n  name: only_there\n\ntargets:\n  dev:\n    default: true\n");
        await waitFor(() => listed(onlyThere), "the bundle only the worktree has");
        assert.equal(await listed(worktree), false, "the watcher leaves the copy out");
        await vscode.commands.executeCommand("databricksBundleInspector.checkAllBundles");
        assert.equal(await listed(worktree), false, "and so does Check All");

        const document = await vscode.workspace.openTextDocument(copy);
        await replaceText(document, `${document.getText()}\n# edited\n`);
        await document.save();
        await waitFor(() => listed(worktree), "the copy after a save");
      } finally {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await rm(path.join(folder("alpha"), ".worktrees"), { recursive: true, force: true });
        await vscode.commands.executeCommand("databricksBundleInspector.checkAllBundles");
        await waitFor(async () => !(await listed(worktree)) && !(await listed(onlyThere)), "the worktree's bundles to leave");
        await idle();
      }
    });

    it("saving a file a removed bundle loaded doesn't bring that bundle back", async () => {
      // Checked last, so it is the last bundle known to load the shared file.
      await vscode.commands.executeCommand("databricksBundleInspector.sidebar.checkAgain", { kind: "bundle", root: folder("beta") });
      await idle();
      const document = await vscode.workspace.openTextDocument(path.join(base(), "shared", "job.yml"));
      const original = document.getText();
      const bundlesNamed = () => /\((.*)\)$/.exec(sharedFindings()[0]?.source ?? "")?.[1]?.split(", ").sort().join(" ");
      await removeFolder("beta");
      try {
        await replaceText(document, original.replace("./missing_notebook.py", "./other_notebook.py"));
        await document.save();
        await waitFor(() => sharedFindings().some((finding) => finding.message.includes("other_notebook")), "the bundles still open to be checked");
        await idle();
        assert.equal(await shown("beta"), undefined, "beta stays gone");
        assert.equal(bundlesNamed(), "alpha gamma");
      } finally {
        await replaceText(document, original);
        await document.save();
        await addFolder("beta");
        await waitFor(() => bundlesNamed() === "alpha beta gamma", "all three bundles again");
        await idle();
      }
    });

    for (const how of ["saved in the editor", "changed outside VS Code"]) {
      it(`a first check that failed on an included file runs again once that file is fixed: ${how}`, async () => {
        const broken = folder("broken");
        const included = path.join(broken, "resources", "job.yml");
        const fixed = "resources:\n  jobs:\n    nightly:\n      name: nightly\n";
        await mkdir(path.dirname(included), { recursive: true });
        await writeFile(bundleFile("broken"), "bundle:\n  name: broken\n\ninclude:\n  - resources/*.yml\n\ntargets:\n  dev:\n    default: true\n");
        await writeFile(included, fixed.replace("name: nightly", "name: [nightly"));
        const status = async () => (await shown("broken"))?.status;
        try {
          vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders!.length, 0, { uri: vscode.Uri.file(broken) });
          await waitFor(async () => (await status()) === "errors", "the first check to fail");
          await idle();
          if (how === "saved in the editor") {
            const document = await vscode.workspace.openTextDocument(included);
            // The file is the bundle's, though no check has loaded it: Open Graph says what is wrong.
            await vscode.window.showTextDocument(document);
            assert.deepEqual(await messagesOf("databricksBundleInspector.inspectBundle"), [
              "Bundle has errors — see the Problems panel for details.",
            ]);
            await idle();
            await replaceText(document, fixed);
            await document.save();
          } else {
            await writeFile(included, fixed);
          }
          await waitFor(async () => (await status()) === "passed", "the fixed file to be checked again", 20_000);
        } finally {
          await removeFolder("broken");
          await rm(broken, { recursive: true, force: true });
          await vscode.commands.executeCommand("workbench.action.closeAllEditors");
          await idle();
        }
      });
    }

    it("a change to another extension's copy of databricks.yml checks nothing; one to the file does", async () => {
      // VS Code's Git extension announces changes to `git:` files next to the real ones.
      const changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
      const none = () => { throw vscode.FileSystemError.FileNotFound(); };
      const provider = vscode.workspace.registerFileSystemProvider("e2e-copy", {
        onDidChangeFile: changed.event,
        watch: () => new vscode.Disposable(() => undefined),
        stat: none, readDirectory: none, createDirectory: none, readFile: none, writeFile: none, delete: none, rename: none,
      });
      const seen: string[] = [];
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder("alpha"), "**/*"));
      watcher.onDidChange((uri) => seen.push(uri.scheme));
      const checked = async () => {
        for (let waited = 0; waited < 3_000; waited += 50) {
          if ((await vscode.commands.executeCommand<{ checksPending: boolean }>("databricksBundleInspector.test.statusBar"))!.checksPending) return true;
          await sleep(50);
        }
        return false;
      };
      const original = await readFile(bundleFile("alpha"), "utf8");
      try {
        changed.fire([{ type: vscode.FileChangeType.Changed, uri: vscode.Uri.file(bundleFile("alpha")).with({ scheme: "e2e-copy" }) }]);
        assert.equal(await checked(), false, "a copy is not the bundle's file");
        assert.deepEqual(seen, ["e2e-copy"], "VS Code does report the copy to a watcher of the folder");
        await writeFile(bundleFile("alpha"), `${original}\n`);
        assert.equal(await checked(), true, "the file itself is (control)");
      } finally {
        await writeFile(bundleFile("alpha"), original);
        watcher.dispose();
        provider.dispose();
        await sleep(1_000);
        await idle();
      }
    });

    it("a bundle past the ten checked on open is checked when a file it includes is saved, and no other is", async () => {
      const names = Array.from({ length: 13 }, (_, index) => `b${String(index + 1).padStart(2, "0")}`);
      const job = (name: string) => path.join(folder("many"), name, "resources", "job.yml");
      for (const name of names) {
        await mkdir(path.dirname(job(name)), { recursive: true });
        await writeFile(path.join(folder("many"), name, "databricks.yml"), `bundle:\n  name: ${name}\n\ninclude:\n  - resources/*.yml\n\ntargets:\n  dev:\n    default: true\n`);
        await writeFile(job(name), `resources:\n  jobs:\n    ${name}:\n      name: ${name}\n`);
      }
      const notChecked = async () => (await bundles())
        .filter((bundle) => bundle.root.startsWith(folder("many")) && bundle.status === "pending")
        .map((bundle) => path.basename(bundle.root)).sort();
      try {
        vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders!.length, 0, { uri: vscode.Uri.file(folder("many")) });
        await waitFor(async () => (await notChecked()).length === 3, "all but three of the thirteen bundles to be checked");
        await idle();
        const [first, ...others] = await notChecked();
        const document = await vscode.workspace.openTextDocument(job(first!));
        await replaceText(document, `${document.getText()}      description: saved\n`);
        await document.save();
        await waitFor(async () => !(await notChecked()).includes(first!), "the bundle of the saved file to be checked", 20_000);
        await idle();
        assert.deepEqual(await notChecked(), others);
      } finally {
        const index = vscode.workspace.workspaceFolders!.findIndex((f) => f.uri.fsPath === folder("many"));
        if (index >= 0) vscode.workspace.updateWorkspaceFolders(index, 1);
        await waitFor(async () => !(await bundles()).some((bundle) => bundle.root.startsWith(folder("many"))), "the bundles to leave");
        await rm(folder("many"), { recursive: true, force: true });
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await idle();
      }
    });

    it("a folder with more than 200 bundles says how many are shown, and lists more on request", async () => {
      const sidebar = async () =>
        (await vscode.commands.executeCommand<{ message?: string; more?: { label: string; description: string }; bundles: ShownBundle[] }>(
          "databricksBundleInspector.test.sidebar",
        ))!;
      const inFolder = async () => (await bundles()).filter((bundle) => bundle.root.startsWith(folder("hundreds")));
      const before = (await bundles()).length;
      const make = async (...parts: string[]) => {
        const root = path.join(folder("hundreds"), ...parts);
        await mkdir(root, { recursive: true });
        await writeFile(path.join(root, "databricks.yml"), `bundle:\n  name: ${parts.at(-1)}\n`);
        return root;
      };
      try {
        for (let i = 0; i < 205; i++) await make("team", "deep", `b${String(i).padStart(3, "0")}`);
        // Made last, and closest to the top: it must be listed whatever order the search finds files in.
        const top = await make("top");
        vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders!.length, 0, { uri: vscode.Uri.file(folder("hundreds")) });
        const checked = async () => (await inFolder()).filter((bundle) => bundle.problems.description !== "not checked yet").length;
        // Not idle() alone: the bundles are listed a moment before the first check starts.
        await waitFor(async () => (await checked()) >= 10, "the first ten bundles to be checked");
        await idle();
        const listed = (await inFolder()).map((bundle) => bundle.root);
        assert.equal(listed.length, 200);
        assert.equal(listed[0], top);
        assert.equal(listed.at(-1), path.join(folder("hundreds"), "team", "deep", "b198"));
        assert.equal((await sidebar()).message, `Showing ${before + 200} of ${before + 206} bundles.`);
        assert.deepEqual([(await sidebar()).more?.label, (await sidebar()).more?.description], ["Show 6 more", "6 not shown"]);
        assert.equal(await checked(), 10);

        await vscode.commands.executeCommand("databricksBundleInspector.sidebar.showMore");
        await idle();
        assert.equal((await inFolder()).length, 206);
        assert.equal((await sidebar()).message, undefined);
        assert.equal((await sidebar()).more, undefined);
        assert.equal(await checked(), 10, "listing more bundles checks none of them");
      } finally {
        const index = vscode.workspace.workspaceFolders!.findIndex((f) => f.uri.fsPath === folder("hundreds"));
        if (index >= 0) vscode.workspace.updateWorkspaceFolders(index, 1);
        await waitFor(async () => (await inFolder()).length === 0, "the bundles to leave");
        await rm(folder("hundreds"), { recursive: true, force: true });
        await idle();
      }
    });

    it("a check still running when its folder is removed doesn't bring the bundle back", async function () {
      // The CLI is held by a #!/bin/sh wrapper, which Windows can't run.
      if (process.platform === "win32") this.skip();
      const work = path.join(base(), "..");
      const wrapper = path.join(work, "held-cli");
      const hold = path.join(work, "hold");
      const started = path.join(work, "started");
      const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
      await writeFile(hold, "");
      await writeFile(
        wrapper,
        `#!/bin/sh\nif [ "$1" = bundle ] && [ "$2" = validate ]; then\n  touch ${quote(started)}\n  while [ -f ${quote(hold)} ]; do sleep 0.05; done\nfi\nexec ${quote(realCli()!)} "$@"\n`,
      );
      await chmod(wrapper, 0o755);
      const config = vscode.workspace.getConfiguration("databricksBundleInspector");
      let check: Thenable<unknown> | undefined;
      let removed = false;
      try {
        await config.update("cliPath", wrapper, vscode.ConfigurationTarget.Global);
        await idle();
        await rm(started, { force: true });
        check = vscode.commands.executeCommand("databricksBundleInspector.sidebar.checkAgain", { kind: "bundle", root: folder("gamma") });
        await waitFor(() => existsSync(started), "the held check to start");
        await removeFolder("gamma");
        removed = true;
        await rm(hold);
        await check;
        await idle();
        assert.equal(await shown("gamma"), undefined, "gamma stays gone");
        assert.equal(sharedFindings()[0]?.source, "Bundle Inspector (alpha, beta)");
      } finally {
        await rm(hold, { force: true });
        await check;
        await config.update("cliPath", undefined, vscode.ConfigurationTarget.Global);
        if (removed) await addFolder("gamma");
      }
    });
  });
}
