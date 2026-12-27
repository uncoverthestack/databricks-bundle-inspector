import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const mockShown: { command: string; args: unknown[] }[] = [];
const mockPanels: MockPanel[] = [];
const mockWatchers: { folder: string; pattern: string; isOpen: boolean; tell: (file: string) => void; kinds: () => number }[] = [];
let mockPick: string | undefined;
/** What the list of branches and tags had, each time it was opened. */
const mockListed: string[][] = [];
interface MockPanel {
  visible: boolean;
  revealed: number;
  sent: { state: string; comparedWith: unknown }[];
  ask(message: unknown): void;
  show(visible: boolean): void;
  close(): void;
}

jest.mock(
  "vscode",
  () => {
    class Uri {
      constructor(readonly scheme: string, readonly path: string, readonly query = "") {}
      static file = (name: string) => new Uri("file", name);
      get fsPath() {
        return this.path;
      }
      with({ scheme = this.scheme, query = this.query }) {
        return new Uri(scheme, this.path, query);
      }
    }
    class EventEmitter {
      event = () => undefined;
    }
    class Position {
      constructor(readonly line: number, readonly character: number) {}
    }
    class Range {
      constructor(readonly start: Position, readonly end: Position) {}
    }
    class Disposable {
      constructor(readonly dispose: () => void) {}
    }
    const run = (command: string, ...args: unknown[]) => (mockShown.push({ command, args }), Promise.resolve());
    const createWebviewPanel = () => {
      let onDispose = () => {};
      let onView = () => {};
      let onMessage = (_message: unknown) => {};
      const panel = {
        visible: true,
        revealed: 0,
        sent: [] as unknown[],
        reveal: () => panel.revealed++,
        dispose: () => onDispose(),
        onDidDispose: (listener: () => void) => (onDispose = listener),
        onDidChangeViewState: (listener: () => void) => (onView = listener),
        webview: {
          html: "",
          postMessage: (message: unknown) => (panel.sent.push(message), Promise.resolve(true)),
          onDidReceiveMessage: (listener: (message: unknown) => void) => (onMessage = listener),
        },
        ask: (message: unknown) => onMessage(message),
        show: (visible: boolean) => ((panel.visible = visible), onView()),
        close: () => onDispose(),
      };
      mockPanels.push(panel as unknown as MockPanel);
      return panel;
    };
    return {
      Uri, EventEmitter, Position, Range, Disposable,
      ThemeIcon: class {},
      RelativePattern: class {
        constructor(readonly base: { fsPath: string }, readonly pattern: string) {}
      },
      ViewColumn: { One: 1 },
      FileType: { File: 1 },
      FileSystemError: { FileNotFound: () => new Error("not found"), NoPermissions: () => new Error("read-only") },
      commands: { executeCommand: run },
      env: { clipboard: { writeText: (text: string) => run("copy", text) } },
      window: {
        createWebviewPanel,
        showTextDocument: (...args: unknown[]) => run("showTextDocument", ...args),
        showInformationMessage: () => Promise.resolve(),
        showWarningMessage: (text: string) => run("warning", text),
        showQuickPick: async (items: Promise<{ label: string; description: string }[]>) => {
          mockListed.push((await items).map(({ label, description }) => `${label} ${description}`));
          return (await items).find(({ label }) => label === mockPick);
        },
      },
      workspace: {
        workspaceFolders: undefined,
        registerFileSystemProvider: () => ({ dispose: () => {} }),
        createFileSystemWatcher: ({ base, pattern }: { base: { fsPath: string }; pattern: string }) => {
          const listeners: ((uri: unknown) => void)[] = [];
          const listen = (listener: (uri: unknown) => void) => listeners.push(listener);
          const watcher = { folder: base.fsPath, pattern, isOpen: true, tell: (file: string) => listeners[0]!(Uri.file(file)), kinds: () => listeners.length };
          mockWatchers.push(watcher);
          return { onDidCreate: listen, onDidChange: listen, onDidDelete: listen, dispose: () => (watcher.isOpen = false) };
        },
      },
    };
  },
  { virtual: true },
);
jest.mock("../../../extension/webviewPanel.js", () => ({ getWebviewPaths: () => ({ webviewRoot: "" }), getWebviewContent: () => Promise.resolve("<html>") }));
const mockCompared: { branch?: string; commit?: string; newCommit?: string }[] = [];
jest.mock("../../../bundle/diff/compareWithGit.js", () => ({
  compareToDraw: ({ branch, commit, newCommit }: { branch?: string; commit?: string; newCommit?: string }) => {
    mockCompared.push({ ...(branch ? { branch } : {}), ...(commit ? { commit } : {}), ...(newCommit ? { newCommit } : {}) });
    const changes = [{ location: { version: "old", file: "a.yml", line: 2, column: 1 } }, { location: { version: "new", file: "nb.ipynb", line: 3, column: 1 } }];
    return Promise.resolve({ diff: { status: "compared", base: { commit: "0123456789" }, targets: [], changes, settings: [], files: [], wires: [], preview: { changes: [], settings: [], wires: [] }, notAnalyzed: [] }, versions: {}, oldCommit: "HEAD", ...(newCommit ? { newCommit } : {}) });
  },
}));
jest.mock("../../../bundle/diff/drawChanges.js", () => ({ drawChanges: () => mockDrawn() }));
let mockDrawn = (): Promise<unknown> => Promise.resolve({ now: { config: { bundle: { name: "shop" } } }, old: {} });

import { branchStart, type PickedBranch } from "../../../bundle/diff/gitVersions.js";
import { ChangesPanel } from "../../../extension/changesPanel.js";
import type { PanelSize } from "../../../shared/panelSize.js";
import { OLD_VERSION_SCHEME, OldVersionFiles, oldVersionUri } from "../../../extension/oldVersionFiles.js";
import { openFileFromPanel } from "../../../extension/openFile.js";
import { GitRepository, useEmptyGitSettings } from "../../gitRepository.js";

/** The VS Code side of the Bundle Changes tab, on a real repository. In the real VS Code it is the `bundleChanges` e2e suite. */

jest.setTimeout(60_000);

const environmentBefore = { ...process.env };
let folder: string;
let repository: GitRepository;
beforeAll(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-panel-")));
  await writeFile(path.join(folder, "empty"), "");
  useEmptyGitSettings(path.join(folder, "empty"));
  repository = await GitRepository.create(path.join(folder, "shop"), { "a.yml": "old: 1\n", "nb.ipynb": "{}" });
  await repository.git("branch", "-m", "main", "trunk");
  await repository.git("branch", "other");
  await repository.git("checkout", "-qb", "mine");
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  for (const list of [mockShown, mockPanels, mockCompared, mockWatchers, mockListed]) list.length = 0;
  mockPick = undefined;
});

function changesPanel() {
  const picked: Record<string, PickedBranch | undefined> = {};
  let size: PanelSize = { width: 480 };
  const panel = new ChangesPanel({
    extensionUri: {} as never,
    version: "1.2.3",
    cliPath: () => undefined,
    branchStart,
    pickedBranch: (root) => picked[root],
    pickBranch: (root, branch) => (picked[root] = branch),
    onSelection: () => {},
    panelSize: () => size,
    onPanelSize: (next) => (size = next),
  });
  return { panel, picked, root: repository.root, size: () => size };
}
const until = async (isSo: () => boolean) => {
  for (const end = Date.now() + 20_000; !isSo() && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(isSo()).toBe(true);
};
const lastState = () => mockPanels.at(-1)?.sent.at(-1)?.state;

describe("the tab", () => {
  test("is one tab: opened again it comes to the front, and while it is hidden nothing is compared", async () => {
    const { panel, root } = changesPanel();
    await panel.open(root);
    await until(() => lastState() === "compared");
    expect([mockPanels.length, mockCompared]).toEqual([1, [{}]]);
    mockPanels[0]!.show(false);
    panel.bundleChanged(root);
    await panel.open(root);
    expect([mockPanels[0]!.revealed, mockCompared.length]).toEqual([1, 1]);
    mockPanels[0]!.show(true);
    await until(() => mockCompared.length === 2 && lastState() === "compared");
    panel.bundleChanged("/another");
    expect(mockCompared).toHaveLength(2);
    mockPanels[0]!.close();
    panel.bundleChanged(root);
    expect([mockCompared.length, panel.lastSent]).toEqual([2, undefined]);
    panel.dispose();
  });

  test("the side panel's size is there before what the panel says, and one dragged here isn't sent back (#1271)", async () => {
    const { panel, root, size } = changesPanel();
    // Closed: there is no tab to tell.
    panel.showPanelSize({ width: 300 });
    await panel.open(root);
    await until(() => lastState() === "compared");
    const { sent, ask } = mockPanels[0]!;
    sent.length = 0;
    ask({ type: "webviewReady" });
    expect(sent).toEqual([{ type: "panelSize", size: { width: 480 } }, expect.objectContaining({ type: "bundleChanges" })]);
    sent.length = 0;
    ask({ type: "panelSize", size: { width: 512, height: 300 } });
    expect([size(), sent]).toEqual([{ width: 512, height: 300 }, []]);
    // Dragged in the other tab.
    panel.showPanelSize({});
    expect(sent).toEqual([{ type: "panelSize", size: {} }]);
    panel.dispose();
  });

  test("a pick stays on the next branch, and on the picked one the two trade places", async () => {
    const { panel, picked, root } = changesPanel();
    mockPick = "other";
    await panel.pickBranch(root);
    await until(() => lastState() === "compared");
    expect(picked[root]).toMatchObject({ ref: "refs/heads/other", on: "mine" });
    const switchedTo = async (name: string) => {
      const count = mockCompared.length + 1;
      await repository.git("checkout", "-q", name);
      panel.bundleChanged(root);
      await until(() => mockCompared.length === count && lastState() === "compared");
      return [mockCompared.at(-1), mockPanels[0]!.sent.at(-1)?.comparedWith];
    };
    try {
      expect(await switchedTo("other")).toMatchObject([{ branch: "refs/heads/mine" }, { choice: "branch", branch: "mine", current: "other" }]);
      expect(await switchedTo("trunk")).toMatchObject([{ branch: "refs/heads/other" }, { choice: "branch", branch: "other", current: "trunk" }]);
      // Where it started, so no pick is needed for it.
      expect(await switchedTo("other")).toMatchObject([{}, { choice: "start", branch: "trunk", current: "other" }]);
      expect(picked[root]).toMatchObject({ ref: "refs/heads/other", on: "mine" });
    } finally {
      await repository.git("checkout", "-q", "mine");
    }
    panel.dispose();
  });

  test("a tag is listed after the branches, stays picked, and checked out itself trades places too", async () => {
    await repository.git("tag", "v1");
    const { panel, picked, root } = changesPanel();
    try {
      mockPick = "v1";
      await panel.pickBranch(root);
      await until(() => lastState() === "compared");
      const listed = mockListed.at(-1)!;
      expect([listed.at(-1), listed.slice(0, -1).sort()]).toEqual(["v1 tag", ["other local", "trunk local"]]);
      expect(picked[root]).toEqual({ name: "v1", ref: "refs/tags/v1", on: "mine" });
      expect([mockCompared.at(-1), mockPanels[0]!.sent.at(-1)?.comparedWith]).toMatchObject([{ branch: "refs/tags/v1" }, { choice: "branch", branch: "v1", isTag: true, current: "mine" }]);
      await repository.git("checkout", "-q", "v1");
      panel.bundleChanged(root);
      await until(() => mockCompared.length === 2 && lastState() === "compared");
      const { comparedWith } = mockPanels[0]!.sent.at(-1)!;
      expect([mockCompared.at(-1), comparedWith]).toMatchObject([{ branch: "refs/heads/mine" }, { branch: "mine", detached: { name: "v1", isTag: true } }]);
      expect(comparedWith).not.toHaveProperty("isTag");
      expect(picked[root]?.ref).toBe("refs/tags/v1");
    } finally {
      await repository.git("checkout", "-q", "mine");
      await repository.git("tag", "-d", "v1");
      panel.dispose();
    }
  });

  describe("shows what is ahead on the picked branch", () => {
    let from: string;
    let to: string;
    beforeAll(async () => {
      await repository.git("checkout", "-qb", "ahead");
      await repository.commit({ "a.yml": null, "nb.ipynb": '{"cells":[]}', "src/new.py": "1\n" });
      [from, to] = [await repository.git("rev-parse", "mine"), await repository.git("rev-parse", "ahead")];
      await repository.git("checkout", "-q", "mine");
    });
    afterAll(async () => {
      await repository.git("branch", "-D", "ahead");
    });
    const shown = async () => {
      const { panel, picked, root } = changesPanel();
      picked[root] = { name: "ahead", ref: "refs/heads/ahead", on: "mine" };
      await panel.open(root);
      await until(() => lastState() === "compared");
      expect(mockPanels[0]!.sent.at(-1)?.comparedWith).toMatchObject({ branch: "ahead", commitsAhead: 1 });
      const { ask } = mockPanels[0]!;
      ask({ type: "showAhead", ahead: true });
      await until(() => mockCompared.length === 2 && lastState() === "compared");
      expect([mockCompared[1], mockPanels[0]!.sent.at(-1)?.comparedWith]).toMatchObject([{ commit: from, newCommit: to }, { branch: "ahead", showsAhead: true }]);
      return { panel, root, ask };
    };

    test("its files open read-only, as that branch has them, and say whose they are", async () => {
      const { panel, root, ask } = await shown();
      const there = (file: string) => ({ scheme: OLD_VERSION_SCHEME, query: JSON.stringify({ bundleRoot: root, commit: to, file }) });
      ask({ type: "openLocation", location: { version: "new", file: "nb.ipynb", line: 3, column: 1 } });
      ask({ type: "openFile", path: path.join(root, "src", "new.py"), line: 7 });
      ask({ type: "openFile", path: path.join(root, "src", "gone.py"), line: 1 });
      ask({ type: "openFile", path: path.join(folder, "empty"), line: 1 });
      ask({ type: "openDiff", file: "nb.ipynb" });
      ask({ type: "openDiff", file: "a.yml" });
      await until(() => mockShown.length === 4);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(mockShown).toHaveLength(4);
      const of = (label: string) => mockShown.find(({ args }) => args.at(-1) === label);
      expect(mockShown.find(({ command, args }) => command === "vscode.open" && args.at(-1) === "nb.ipynb (ahead)")?.args[0]).toMatchObject(there("nb.ipynb"));
      expect(of("new.py (ahead)")?.args).toMatchObject([there("src/new.py"), { selection: { start: { line: 6 } } }, "new.py (ahead)"]);
      expect(of("nb.ipynb (old version ↔ ahead)")?.args[1]).toMatchObject(there("nb.ipynb"));
      // Gone on that branch, though it is on disk here.
      expect(of("a.yml (old version)")?.args[0]).toMatchObject({ scheme: OLD_VERSION_SCHEME });
      panel.dispose();
    });

    test("a save changes nothing there, another CLI does, and the row in the sidebar leads back", async () => {
      const { panel, root } = await shown();
      const sent = mockPanels[0]!.sent.length;
      panel.bundleChanged(root);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect([mockCompared.length, mockPanels[0]!.sent.length]).toEqual([2, sent]);
      panel.bundleChanged();
      await until(() => mockCompared.length === 3 && lastState() === "compared");
      expect(mockCompared[2]).toEqual({ commit: from, newCommit: to });
      // Hidden behind another tab, too.
      mockPanels[0]!.show(false);
      await panel.open(root);
      await until(() => mockCompared.length === 4 && lastState() === "compared");
      expect([mockCompared[3], mockPanels[0]!.sent.at(-1)?.comparedWith]).toMatchObject([{ branch: "refs/heads/ahead" }, { branch: "ahead", commitsAhead: 1 }]);
      expect(mockPanels[0]!.sent.at(-1)?.comparedWith).not.toHaveProperty("showsAhead");
      panel.dispose();
    });
  });

  test("a branch picked from the sidebar opens it with that one, and the one it starts with is compared as before", async () => {
    const { panel, picked, root } = changesPanel();
    await panel.pickBranch(root);
    expect([mockPanels.length, picked]).toEqual([0, {}]);
    mockPick = "other";
    await panel.pickBranch(root);
    await until(() => lastState() === "compared");
    expect([mockCompared, picked[root]?.ref]).toEqual([[{ branch: "refs/heads/other" }], "refs/heads/other"]);
    expect(mockPanels[0]!.sent.at(-1)?.comparedWith).toMatchObject({ choice: "branch", branch: "other", startBranch: "trunk" });
    mockPick = "trunk";
    await panel.pickBranch(root);
    await until(() => mockCompared.length === 2 && lastState() === "compared");
    expect([mockCompared[1], picked[root]?.ref, mockPanels[0]!.revealed]).toEqual([{}, "refs/heads/trunk", 1]);
    expect(mockPanels[0]!.sent.at(-1)?.comparedWith).toMatchObject({ choice: "start", branch: "trunk" });
    panel.dispose();
  });

  test("copies the report, and says why when it can't", async () => {
    const { panel, root } = changesPanel();
    await panel.open(root);
    const { ask } = mockPanels[0]!;
    ask({ type: "copyReport" });
    await until(() => mockShown.some(({ command }) => command === "warning"));
    expect(mockShown).toContainEqual({ command: "warning", args: ["Could not copy the report: there is no comparison yet."] });
    await until(() => lastState() === "compared");
    ask({ type: "copyReport" });
    await until(() => mockShown.some(({ command }) => command === "copy"));
    expect(mockShown.find(({ command }) => command === "copy")!.args[0]).toMatch(/^## Bundle changes[\s\S]*Databricks Bundle Inspector 1\.2\.3\.<\/sub>\n$/);
    panel.dispose();
  });

  test("its own menu picks an offered branch by name, the list for any other, and nothing it wasn't offered", async () => {
    const { panel, picked, root } = changesPanel();
    await panel.open(root);
    await until(() => lastState() === "compared");
    const { ask } = mockPanels[0]!;
    ask({ type: "compareWith", choice: "branch", branch: "../secret" });
    ask({ type: "compareWith", choice: "branch", branch: "other" });
    await until(() => mockCompared.length === 2 && lastState() === "compared");
    expect([mockCompared[1], picked[root]?.name]).toEqual([{ branch: "refs/heads/other" }, "other"]);
    ask({ type: "compareWith", choice: "lastCommit" });
    await until(() => mockCompared.length === 3 && lastState() === "compared");
    expect([mockCompared[2], picked[root]?.name]).toEqual([{ commit: "HEAD" }, "other"]);
    mockPick = "trunk";
    ask({ type: "compareWith", choice: "branch" });
    await until(() => mockCompared.length === 4 && lastState() === "compared");
    expect(picked[root]?.ref).toBe("refs/heads/trunk");
    panel.dispose();
  });

  test("an old line opens in the old version, both versions side by side, and a notebook without a line", async () => {
    const { panel, root } = changesPanel();
    await panel.open(root);
    await until(() => lastState() === "compared");
    const { ask } = mockPanels[0]!;
    ask({ type: "openLocation", location: { version: "old", file: "a.yml", line: 2, column: 1 } });
    ask({ type: "openLocation", location: { version: "new", file: "nb.ipynb", line: 3, column: 1 } });
    ask({ type: "openLocation", location: { version: "old", file: "other.yml", line: 1, column: 1 } });
    ask({ type: "openDiff", file: "a.yml" });
    await until(() => mockShown.length === 3);
    const [old, notebook, diff] = mockShown;
    expect(old).toMatchObject({ command: "vscode.open", args: [{ scheme: OLD_VERSION_SCHEME }, { selection: { start: { line: 1 } } }, "a.yml (old version)"] });
    expect(notebook).toMatchObject({ command: "vscode.open", args: [{ scheme: "file" }, undefined, undefined] });
    expect(diff).toMatchObject({ command: "vscode.diff", args: [{ scheme: OLD_VERSION_SCHEME }, { scheme: "file" }, "a.yml (old version ↔ now)"] });
    panel.dispose();
  });
});

describe("what makes it compare again", () => {
  const opened = async () => {
    const { panel, root } = changesPanel();
    await panel.open(root);
    await until(() => lastState() === "compared" && mockWatchers.length === 3);
    const at = (pattern: RegExp) => mockWatchers.find((watcher) => pattern.test(watcher.pattern))!;
    return { panel, root, files: at(/^\*\*/), own: at(/logs/), shared: at(/refs/) };
  };
  const again = (count: number) => until(() => mockCompared.length === count && lastState() === "compared");
  const pause = () => new Promise((resolve) => setTimeout(resolve, 700));

  test("any file of the bundle, new, saved or gone, but not one Git ignores or Git's own", async () => {
    await writeFile(path.join(repository.root, ".gitignore"), "out/\n");
    const { panel, root, files } = await opened();
    expect([files.folder, files.kinds()]).toEqual([root, 3]);
    files.tell(path.join(root, "src", "helper.py"));
    files.tell(path.join(root, "out", "a.txt"));
    await again(2);
    files.tell(path.join(root, "web", "app.css"));
    await again(3);
    files.tell(path.join(root, "out", "a.txt"));
    files.tell(path.join(root, ".git", "index"));
    await pause();
    expect(mockCompared).toHaveLength(3);
    panel.dispose();
    expect(mockWatchers.map(({ isOpen }) => isOpen)).toEqual([false, false, false]);
  });

  test("a branch that moved without a switch here, with or without Git's logs", async () => {
    const { panel, root, own, shared } = await opened();
    expect([own.folder, shared.folder]).toEqual([path.join(root, ".git"), path.join(root, ".git")]);
    shared.tell(path.join(root, ".git", "refs", "remotes", "origin", "main.lock"));
    await pause();
    expect(mockCompared).toHaveLength(1);
    shared.tell(path.join(root, ".git", "refs", "remotes", "origin", "main"));
    await again(2);
    shared.tell(path.join(root, ".git", "packed-refs"));
    await again(3);
    own.tell(path.join(root, ".git", "HEAD"));
    await again(4);
    mockPanels[0]!.show(false);
    shared.tell(path.join(root, ".git", "packed-refs"));
    await pause();
    expect(mockCompared).toHaveLength(4);
    panel.dispose();
  });
});

test("the old version is read from Git, whatever is on disk, and can't be written", async () => {
  const files = new OldVersionFiles();
  await writeFile(path.join(repository.root, "a.yml"), "new: 2\n");
  const uri = oldVersionUri(repository.root, "HEAD", "a.yml");
  expect(Buffer.from(await files.readFile(uri)).toString()).toBe("old: 1\n");
  expect(await files.stat(uri)).toMatchObject({ size: 7 });
  await expect(files.readFile(oldVersionUri(repository.root, "HEAD", "gone.yml"))).rejects.toThrow("not found");
  for (const write of ["writeFile", "delete", "rename", "createDirectory"] as const) expect(() => files[write](uri)).toThrow("read-only");
});

test("a panel opens a file of its bundle, and none outside it", () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const inside = path.join(repository.root, "a.yml");
  expect(openFileFromPanel({ path: inside, line: 4, column: undefined }, repository.root)).toBe(inside);
  expect(mockShown).toMatchObject([{ command: "showTextDocument", args: [{ path: inside }, { selection: { start: { line: 3, character: 0 } } }] }]);
  expect(openFileFromPanel({ path: path.join(folder, "empty"), line: 1, column: 1 }, repository.root)).toBeUndefined();
  expect(mockShown).toHaveLength(1);
  warn.mockRestore();
});
