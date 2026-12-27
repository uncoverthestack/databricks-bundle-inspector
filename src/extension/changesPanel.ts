import { existsSync } from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { DiffLocation } from "../bundle/diff/bundleDiff.js";
import { compareToDraw } from "../bundle/diff/compareWithGit.js";
import { drawChanges } from "../bundle/diff/drawChanges.js";
import { aheadOn, gitChangePlaces, hasUnignored, oldFile, onPickedBranch, otherBranches, otherTags, type BranchStart, type PickedBranch } from "../bundle/diff/gitVersions.js";
import type { ChangesMessage, CompareChoice } from "../shared/changesMessages.js";
import type { PanelSize, PanelSizeMessage } from "../shared/panelSize.js";
import { routeChangesRequest } from "./changesRequestRouter.js";
import { ChangesSession } from "./changesSession.js";
import { OLD_VERSION_SCHEME, OldVersionFiles, oldVersionUri } from "./oldVersionFiles.js";
import { openFileFromPanel, showFile } from "./openFile.js";
import { switchBranch } from "./switchBranch.js";
import { getWebviewContent, getWebviewPaths } from "./webviewPanel.js";

/** Git writes several files for one commit or switch, and so does an editor for "save all". */
const WATCH_DEBOUNCE_MS = 300;

export interface ChangesPanelParts {
  extensionUri: vscode.Uri;
  /** For the end of a copied report. */
  version: string;
  cliPath(): string | undefined;
  branchStart(bundleRoot: string): Promise<BranchStart | undefined>;
  pickedBranch(bundleRoot: string): PickedBranch | undefined;
  pickBranch(bundleRoot: string, branch: PickedBranch | undefined): void;
  /** Text selected in the tab when it was right-clicked, for the menu's Copy. */
  onSelection(text: string): void;
  /** The side panel's size, which both tabs share (#1271). */
  panelSize(): PanelSize;
  onPanelSize(size: PanelSize): void;
}

/** The Bundle Changes tab (#1145): one tab, for the bundle it was last opened on. It opens only when asked. */
export class ChangesPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private readonly session: ChangesSession;
  private readonly oldFiles = vscode.workspace.registerFileSystemProvider(OLD_VERSION_SCHEME, new OldVersionFiles(), { isReadonly: true, isCaseSensitive: true });
  private watchers: { bundleRoot: string; dispose(): void } | undefined;
  /** What the tab was last sent, for the end-to-end tests. */
  lastSent: ChangesMessage | undefined;

  constructor(private readonly parts: ChangesPanelParts) {
    this.session = new ChangesSession({
      compare: compareToDraw,
      draw: drawChanges,
      branchStart: parts.branchStart,
      pickedBranch: parts.pickedBranch,
      pickBranch: parts.pickBranch,
      onPickedBranch,
      aheadOn,
      cliPath: parts.cliPath,
      publish: (message) => {
        this.lastSent = message;
        void this.panel?.webview.postMessage(message);
      },
    });
  }

  async open(bundleRoot: string): Promise<void> {
    const { panel } = this;
    // A hidden tab compares again when it shows, but only the session can leave what is ahead on another branch.
    if (!panel || panel.visible || this.session.bundleRoot !== bundleRoot || this.session.showsAhead) void this.session.open(bundleRoot);
    this.watch(bundleRoot);
    if (panel) panel.reveal();
    else await this.create();
  }

  /** A file of the bundle changed, or the CLI did. While the tab is hidden, nothing is run for it. */
  bundleChanged(bundleRoot?: string): void {
    if (this.panel?.visible && (bundleRoot === undefined || bundleRoot === this.session.bundleRoot)) void this.session.compareAgain(bundleRoot === undefined);
  }

  /** The side panel was dragged in the other tab, or this one just opened. */
  showPanelSize(size: PanelSize): void {
    void this.panel?.webview.postMessage({ type: "panelSize", size } satisfies PanelSizeMessage);
  }

  selectTarget(target: string | null): Promise<void> {
    return this.session.selectTarget(target);
  }

  async compareWith(choice: CompareChoice, name?: string): Promise<void> {
    if (choice !== "branch") return this.session.compareWith({ choice });
    const { bundleRoot } = this.session;
    if (bundleRoot === undefined) return;
    if (name === undefined) return this.pickBranch(bundleRoot, false);
    const branch = this.session.offered(name);
    if (branch) await this.session.compareWith({ choice, branch });
  }

  /** Lists every branch and tag, and compares the bundle with the one picked. From the sidebar, that opens the tab. */
  async pickBranch(bundleRoot: string, opens = true): Promise<void> {
    const [branch, start] = await Promise.all([askForBranch(bundleRoot), this.parts.branchStart(bundleRoot)]);
    if (!branch) return;
    const picked = { ...branch, ...(start?.current !== undefined ? { on: start.current } : {}) };
    const isOpen = this.session.bundleRoot === bundleRoot;
    if (isOpen) void this.session.compareWith({ choice: "branch", branch: picked });
    else if (opens) this.parts.pickBranch(bundleRoot, picked);
    if (!opens) return;
    if (isOpen) this.panel?.reveal();
    else await this.open(bundleRoot);
  }

  showAhead(ahead: boolean): Promise<void> {
    return ahead ? this.session.showAhead() : this.session.showOwn();
  }

  /** Either version's line. One that isn't on disk opens read-only, and its tab says which version it is. */
  openLocation(location: DiffLocation): void {
    const place = this.session.placeOf(location);
    if (!place) return;
    const { bundleRoot, file, commit } = place;
    if (commit === undefined) showFile(onDisk(bundleRoot, file), location.line, location.column);
    else showFile(oldVersionUri(bundleRoot, commit, file), location.line, location.column, location.version === "old" ? oldLabel(file) : this.newLabel(file));
  }

  private newLabel(file: string): string {
    return `${path.basename(file)} (${this.session.branchInView ?? "other branch"})`;
  }

  /** A file the drawing names. For what is ahead on another branch, that is the file as the branch has it. */
  async openFile(request: { path: string; line: number | undefined; column: number | undefined }): Promise<void> {
    const { bundleRoot, commitInView } = this.session;
    if (bundleRoot === undefined || commitInView === undefined) return void openFileFromPanel(request, bundleRoot);
    const file = path.relative(bundleRoot, request.path).split(path.sep).join("/");
    if (path.isAbsolute(file) || (await oldFile(bundleRoot, commitInView, file)) === undefined) return;
    showFile(oldVersionUri(bundleRoot, commitInView, file), request.line, request.column, this.newLabel(file));
  }

  /** The report on the whole bundle, whatever job, target or kind of change the tab shows. */
  private async copyReport(): Promise<void> {
    const markdown = await this.session.report(this.parts.version);
    if (markdown === undefined) throw new Error("there is no comparison yet.");
    await vscode.env.clipboard.writeText(markdown);
    void vscode.window.showInformationMessage("Report copied as Markdown. Paste it into GitHub or GitLab to see the tables and graphs.");
  }

  /** Both versions of a file side by side, or the one there is when it is new or gone. */
  async openDiff(name: string): Promise<void> {
    const place = this.session.diffOf(name);
    if (!place) return;
    const { bundleRoot, file, oldCommit, newCommit } = place;
    const now = newCommit === undefined ? onDisk(bundleRoot, file) : oldVersionUri(bundleRoot, newCommit, file);
    const old = oldVersionUri(bundleRoot, oldCommit, file);
    const newLabel = newCommit === undefined ? undefined : this.newLabel(file);
    const [hadIt, hasIt] = await Promise.all([
      oldFile(bundleRoot, oldCommit, file).then((found) => found !== undefined),
      newCommit === undefined ? existsSync(now.fsPath) : oldFile(bundleRoot, newCommit, file).then((found) => found !== undefined),
    ]);
    if (!hadIt) showFile(now, undefined, undefined, newLabel);
    else if (!hasIt) showFile(old, undefined, undefined, oldLabel(file));
    else await vscode.commands.executeCommand("vscode.diff", old, now, `${path.basename(file)} (old version ↔ ${newCommit === undefined ? "now" : (this.session.branchInView ?? "other branch")})`);
  }

  private async switchBranch(): Promise<void> {
    const { bundleRoot } = this.session;
    if (bundleRoot !== undefined) await switchBranch(bundleRoot);
  }

  dispose(): void {
    this.watchers?.dispose();
    this.oldFiles.dispose();
    this.panel?.dispose();
  }

  private async create(): Promise<void> {
    const panel = vscode.window.createWebviewPanel("bundleChanges", "Bundle Changes", vscode.ViewColumn.One, {
      enableScripts: true,
      localResourceRoots: [getWebviewPaths(this.parts.extensionUri).webviewRoot],
      retainContextWhenHidden: true,
    });
    this.panel = panel;
    panel.onDidDispose(() => {
      if (this.panel !== panel) return;
      this.panel = undefined;
      this.lastSent = undefined;
      this.session.close();
      this.watchers?.dispose();
      this.watchers = undefined;
    });
    let wasVisible = panel.visible;
    panel.onDidChangeViewState(() => {
      if (panel.visible && !wasVisible) void this.session.compareAgain();
      wasVisible = panel.visible;
    });
    panel.webview.onDidReceiveMessage((message: unknown) =>
      routeChangesRequest(message, {
        webviewReady: () => {
          // Before what the panel says, so that it never opens at one size and jumps to another.
          this.showPanelSize(this.parts.panelSize());
          this.session.replay();
        },
        selectTarget: ({ target }) => void this.selectTarget(target),
        compareWith: ({ choice, branch }) => void this.compareWith(choice, branch).catch(sayWhy("list the branches")),
        showAhead: ({ ahead }) => void this.showAhead(ahead),
        switchBranch: () => void this.switchBranch().catch(sayWhy("switch the branch")),
        compareAgain: () => void this.session.compareAgain(true),
        openFile: (request) => void this.openFile(request).catch(sayWhy("open the file")),
        openLocation: ({ location }) => this.openLocation(location),
        openDiff: ({ file }) => void this.openDiff(file).catch(sayWhy("open the two versions")),
        copyChanges: ({ markdown }) =>
          void vscode.env.clipboard.writeText(markdown).then(() => vscode.window.showInformationMessage("Changes copied as Markdown."), sayWhy("copy the changes")),
        copyReport: () => void this.copyReport().catch(sayWhy("copy the report")),
        contextMenuSelection: ({ text }) => this.parts.onSelection(text),
        panelSize: ({ size }) => this.parts.onPanelSize(size),
      }),
    );
    const html = await getWebviewContent(panel.webview, this.parts.extensionUri);
    // Closed while its page was read.
    if (this.panel === panel) panel.webview.html = html;
  }

  /**
   * What can change the answer without a check of the bundle: a file of code or an app that no task
   * names, and what Git writes for a commit, a switch or a fetch, which can move the branch it is
   * compared with. Without Git, the tab itself says so.
   */
  private watch(bundleRoot: string): void {
    if (this.watchers?.bundleRoot === bundleRoot) return;
    this.watchers?.dispose();
    const watchers: vscode.FileSystemWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isDisposed = false;
    let gitChanged = false;
    let files = new Set<string>();
    const look = async () => {
      const [isGit, changed] = [gitChanged, [...files]];
      [gitChanged, files] = [false, new Set()];
      if ((isGit || (await hasUnignored(bundleRoot, changed).catch(() => true))) && !isDisposed) this.bundleChanged(bundleRoot);
    };
    const add = (folder: string, pattern: string, onEvent: (uri: vscode.Uri) => boolean) => {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folder), pattern));
      const later = (uri: vscode.Uri) => {
        // A tab that is hidden compares again when it shows.
        if (!this.panel?.visible || !onEvent(uri)) return;
        clearTimeout(timer);
        timer = setTimeout(() => void look(), WATCH_DEBOUNCE_MS);
      };
      watcher.onDidCreate(later);
      watcher.onDidChange(later);
      watcher.onDidDelete(later);
      watchers.push(watcher);
    };
    this.watchers = {
      bundleRoot,
      dispose: () => {
        isDisposed = true;
        clearTimeout(timer);
        for (const watcher of watchers) watcher.dispose();
      },
    };
    add(bundleRoot, "**/*", ({ fsPath }) => {
      const file = path.relative(bundleRoot, fsPath).split(path.sep).join("/");
      if (/(?:^|\/)\.git(?:\/|$)/.test(file)) return false;
      files.add(file);
      return true;
    });
    const onGit = ({ fsPath }: vscode.Uri) => {
      if (fsPath.endsWith(".lock")) return false;
      return (gitChanged = true);
    };
    void gitChangePlaces(bundleRoot).then(
      (places) => {
        if (places === undefined || isDisposed) return;
        // Not only the logs: a repository can keep none.
        add(places.own, "{HEAD,logs/HEAD}", onGit);
        add(places.shared, "{packed-refs,refs/**,reftable/**}", onGit);
      },
      () => undefined,
    );
  }
}

const onDisk = (bundleRoot: string, file: string) => vscode.Uri.file(path.join(bundleRoot, ...file.split("/")));
const oldLabel = (file: string) => `${path.basename(file)} (old version)`;

const sayWhy = (what: string) => (error: unknown) =>
  void vscode.window.showWarningMessage(`Could not ${what}: ${error instanceof Error ? error.message : String(error)}`);

async function askForBranch(bundleRoot: string): Promise<PickedBranch | undefined> {
  const items = Promise.all([otherBranches(bundleRoot), otherTags(bundleRoot)]).then(([branches, tags]) => [
    ...branches.map((branch) => ({ label: branch.name, description: branch.isOnServer ? "remote" : "local", iconPath: new vscode.ThemeIcon("git-branch"), branch })),
    ...tags.map((tag) => ({ label: tag.name, description: "tag", iconPath: new vscode.ThemeIcon("tag"), branch: tag })),
  ]);
  const picked = await vscode.window.showQuickPick(items, {
    title: "Compare with another branch or tag",
    placeHolder: "Your pick is remembered for this bundle",
  });
  return picked?.branch;
}
