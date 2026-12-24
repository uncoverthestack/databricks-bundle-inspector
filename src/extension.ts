import * as vscode from "vscode";
import { routeWebviewMessage } from "./extension/webviewMessageRouter.js";
import { showsYearEndThanks, THANKS_CLOSED_KEY } from "./extension/yearEndThanks.js";
import type { BundleData, ExtensionMessage } from "./shared/webviewMessages.js";
import path from "path";
import os from "os";
import { existsSync, readFileSync } from "fs";
import {
  BUNDLE_PROBE_TARGET,
  validateBundle,
  extractBundleGraph,
} from "./bundle/validateBundle.js";
import type { BundleResult } from "./bundle/validateBundle.js";
import { notebookHeaderRuleFor } from "./bundle/notebookFiles.js";
import { targetFallback, type FallbackCode, type TargetFallback } from "./bundle/fallbackReason.js";
import { inspectorFindingsAt, targetResolutionOf } from "./bundle/inspectBundle.js";
import { withPreviewVariableReferences } from "./bundle/graph/previewVariableReferences.js";
import type { InspectorIssue } from "./bundle/issues.js";
import { jobReviewReport } from "./bundle/reviewReport.js";
import { bundleReviewReport } from "./bundle/bundleReviewReport.js";
import { outsideReportVariables, type OutsideReportVariable } from "./bundle/reportVariableSources.js";
import {
  getConfiguration,
  getConfiguredDatabricksCliPath,
  getConfiguredProfile,
} from "./extension/config.js";
import {
  databricksCliInstallUrl,
  databricksCliUpdateUrl,
  invalidateDatabricksCliCache,
  resolveDatabricksCli,
  verifyCliPath,
  type CliProblem,
} from "./databricksCli/validateDatabricksCli.js";
import {
  listProfiles,
  readProfileSections,
  parseAmbiguousProfiles,
  profilesForHost,
  type DatabricksProfile,
} from "./databricksCli/profiles.js";
import { isOlderThanSupported, MIN_SUPPORTED_CLI_VERSION, telemetryCliVersion } from "./databricksCli/parsing.js";
import { getBundleDirFromEditor } from "./bundle/bundleContext.js";
import { bundleThatLoaded, resourceAtLine, type GraphResource } from "./bundle/resourceFiles.js";
import { folderIgnoresCase } from "./bundle/pathCase.js";
import {
  BUNDLE_FILE_GLOB,
  hasBundleFile,
  MAX_BUNDLES_CHECKED_ON_OPEN,
  SKIPPED_FOLDERS_GLOB,
  selectBundleRoots,
} from "./bundle/bundleDiscovery.js";
import type { BundleGraph, ParsedBundleConfig } from "./bundle/graph/bundleGraph.js";
import {
  classifyChange,
  collectWatchSpec,
  filesOutsideRoot,
  foldersOutsideRoot,
  type BundleChange,
  type BundleWatchSpec,
} from "./bundle/watchedFiles.js";
import { QUICK_FIX_KINDS, telemetryResourceType, type SidebarAction, type TelemetryProperties } from "./telemetry/schema.js";
import { createTelemetry, type Telemetry } from "./telemetry/telemetry.js";
import {
  BundleProgressTracker,
  checkOwners,
  gitHead,
  progressConditions,
  progressFindings,
  type CheckObservation,
} from "./telemetry/bundleProgress.js";
import { InspectorQuickFixProvider, QUICK_FIX_APPLIED_COMMAND } from "./extension/quickFixes.js";
import { openSqlPreview, SQL_PREVIEW_COMMAND, SQL_PREVIEW_SCHEME, SqlPreviewContentProvider, SqlPreviewHoverProvider, SqlPreviewIndex } from "./extension/sqlPreview.js";
import {
  countBucket,
  fileKind,
  parseWebviewTelemetryMessage,
  taskKinds,
  bundleResourceTypes,
} from "./telemetry/events.js";
import { BranchStarts } from "./extension/branchStarts.js";
import { ChangesPanel } from "./extension/changesPanel.js";
import type { PickedBranch } from "./extension/changesSession.js";
import { openFileFromPanel } from "./extension/openFile.js";
import { isBundlePath, isOpenFilePathAllowed } from "./extension/paths.js";
import {
  cliFileName,
  cliOnPath,
  configureCliLookup,
  lookupPathFiles,
  realLookupEnvironment,
  storedWindowsPath,
} from "./databricksCli/cliCandidates.js";
import {
  bundleProblemCount,
  beginBundleDiagnosticCheck,
  folderProblemCount,
  forgetBundleDiagnostics,
  readIncludePatterns,
  runBundleDiagnostics,
  trackBundleFiles,
  updateBundleDiagnostics,
  setIssueDocsVersion,
  bundleLoadedFiles,
  completeCheckFindings,
  bundleProblems,
  type BundleProblem,
  type BundleValidationResult,
} from "./extension/diagnostics.js";
import { getWebviewContent, getWebviewPaths } from "./extension/webviewPanel.js";
import {
  bundleForFile,
  bundleSummary,
  checkingView,
  orderForPicking,
  statusBarList,
  statusBarView,
  type StatusBarView,
} from "./extension/statusBar.js";
import {
  bundleRow,
  bundlesMessage,
  changesRow,
  cliCandidates,
  cliChoices,
  cliRow,
  graphRow,
  pathHints,
  problemsRow,
  notCheckedRow,
  profileRow,
  targetLine,
  targetsRow,
  typedCliPath,
  type CliCandidate,
  type SidebarBundle,
  type SidebarCli,
} from "./extension/sidebar.js";
import {
  BUNDLES_VIEW,
  BundlesTreeProvider,
  CHANGES_COMMAND,
  COMPARE_WITH_COMMAND,
  CHOOSE_CLI_COMMAND,
  OPEN_PROBLEMS_COMMAND,
  OPEN_NOT_CHECKED_COMMAND,
  OPEN_TARGET_COMMAND,
  SETTINGS_VIEW,
  SIGN_IN_COMMAND,
  SIDEBAR_ORIGIN,
  SettingsTreeProvider,
  type BundlesElement,
} from "./extension/sidebarView.js";
import { NEW_ISSUE_URL, usageDocsUrl } from "./bundle/issueDocs.js";
import { BundleRefreshQueue } from "./extension/bundleRefreshQueue.js";
import { RequestOwner } from "./extension/requestOwnership.js";
import { BundleSession } from "./extension/bundleSession.js";
import { BundleRefreshScheduler, type RefreshFlags } from "./extension/bundleRefreshScheduler.js";
import { PanelInspectionState } from "./extension/panelInspectionState.js";
import { PanelNavigationState } from "./extension/panelNavigationState.js";
import { SignInFlow, type SignInBanner } from "./extension/signInFlow.js";

// Re-exported so existing imports of it from this module keep working.
export { isOpenFilePathAllowed };

/** A sidebar shown this soon after the extension started counts as reopened by VS Code. */
const SIDEBAR_AT_START_MS = 5_000;

type InspectTrigger = "command" | "issues_command" | "target_switch" | "status_bar" | "sidebar" | "sign_in_retry";

let telemetry: Telemetry | undefined;

export function activate(extensionContext: vscode.ExtensionContext) {
  console.log('Extension "databricks-bundle-inspector" is now active!');
  const activatedAt = Date.now();
  // Each sidebar action once per window: whether it is used, not how often or in what order.
  const sidebarActionsLogged = new Set<SidebarAction>();
  function logSidebarAction(action: SidebarAction): void {
    if (sidebarActionsLogged.has(action)) return;
    sidebarActionsLogged.add(action);
    telemetry?.logUsage("sidebar_action", { action });
  }
  // Each kind of resource a bundle holds, once per window: what exists, never how many or which.
  const resourceTypesLogged = new Set<string>();
  function logBundleResourceTypes(nodes: Parameters<typeof bundleResourceTypes>[0]): void {
    for (const resourceType of bundleResourceTypes(nodes)) {
      if (resourceTypesLogged.has(resourceType)) continue;
      resourceTypesLogged.add(resourceType);
      telemetry?.logUsage("resource_in_bundle", { resource_type: resourceType });
    }
  }
  telemetry = createTelemetry(extensionContext);
  // Under test, every event the extension logs, so the e2e can check what is counted.
  const loggedEvents: Array<{ event: string; properties: TelemetryProperties }> = [];
  if (extensionContext.extensionMode === vscode.ExtensionMode.Test) {
    const inner = telemetry;
    telemetry = {
      logUsage: (event, properties) => {
        loggedEvents.push({ event, properties: properties ?? {} });
        inner?.logUsage(event, properties);
      },
      isEnabled: () => inner?.isEnabled() ?? false,
      shutdown: () => inner?.shutdown() ?? Promise.resolve(),
    };
  }
  setIssueDocsVersion(String(extensionContext.extension.packageJSON.version ?? ""));
  configureCliLookup({
    // The Databricks extension ships its own CLI in `bin`, so users of it often have one
    // without having installed it. Read on every lookup, as it may be installed later.
    extraCandidates: () => {
      const databricksExtension = vscode.extensions.getExtension("databricks.databricks");
      if (!databricksExtension) return [];
      return [path.join(databricksExtension.extensionPath, "bin", cliFileName(process.platform))];
    },
    // A `databricks` in a PATH folder inside these came with the repo, so it is never picked by itself (#459).
    workspaceFolders: () =>
      (vscode.workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === "file").map((folder) => folder.uri.fsPath),
    // The cliNotFound e2e suite needs no CLI found, even one Windows has stored the path of.
    readStoredPath: !(
      extensionContext.extensionMode === vscode.ExtensionMode.Test &&
      process.env.INSPECTOR_TEST_NO_STORED_PATH === "1"
    ),
  });

  const diagnosticCollection = vscode.languages.createDiagnosticCollection(
    "databricks-bundle-inspector",
  );
  extensionContext.subscriptions.push(diagnosticCollection);

  // One quiet item in the status bar: whether the checks ran, how many problems they
  // found, and a way into the graph from any file. It is the only place that says the
  // Databricks CLI is missing without the user having clicked Inspect first.
  const STATUS_BAR_COMMAND = "databricksBundleInspector.statusBarAction";
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  statusBarItem.name = "Databricks Bundle Inspector";
  statusBarItem.command = STATUS_BAR_COMMAND;
  extensionContext.subscriptions.push(statusBarItem);
  const session = new BundleSession();
  const bundleChecks = session.checks;
  /** Each bundle's last graph, for the SQL parameter hover. */
  const sqlPreviewIndex = new SqlPreviewIndex();
  /** The Databricks CLI the checks use, for the sidebar's Settings. */
  let sidebarCli: SidebarCli;
  /** Counts each write of {@link sidebarCli}, so a lookup that a newer one overtook doesn't overwrite it. */
  let sidebarCliWrites = 0;
  /** Checks running now. The item turns only when one runs longer than a moment. */
  let checksRunning = 0;
  let showChecking = false;
  let checkingTimer: ReturnType<typeof setTimeout> | undefined;
  const CHECKING_DELAY_MS = 500;

  // Set once the sidebar's views exist, at the end of activation.
  let refreshSidebar: (() => void) | undefined;
  // Ends the progress bar on the Bundles view when the last check finishes.
  let endViewProgress: (() => void) | undefined;

  async function whileChecking<T>(run: () => Promise<T>): Promise<T> {
    checksRunning++;
    checkingTimer ??= setTimeout(() => {
      showChecking = true;
      renderStatusBar();
    }, CHECKING_DELAY_MS);
    if (!endViewProgress) {
      // Made before withProgress runs its task, so a second check never starts a second bar.
      const finished = new Promise<void>((resolve) => (endViewProgress = resolve));
      void vscode.window.withProgress({ location: { viewId: BUNDLES_VIEW } }, () => finished);
    }
    try {
      return await run();
    } finally {
      checksRunning--;
      if (checksRunning === 0) {
        clearTimeout(checkingTimer);
        checkingTimer = undefined;
        showChecking = false;
        endViewProgress?.();
        endViewProgress = undefined;
        renderStatusBar();
      }
    }
  }
  /** Every bundle found in the open folders, checked or not, in the order found. */
  const foundBundles = new Set<string>();

  let lastStatusBarBundle: string | undefined;
  /** What the item shows now, for the e2e tests, which can't read the status bar. */
  let shownStatusBar: StatusBarView | undefined;

  /**
   * The bundle the item is about, and a click opens: the open file's. With no file in
   * front (the graph, Settings), it stays on the bundle it was last about, so it does
   * not jump to another bundle while the user looks at this one's graph.
   */
  function statusBarBundle(): string | undefined {
    const roots = [...foundBundles];
    const ofOpenFile = bundleForFile(
      roots,
      vscode.window.activeTextEditor?.document.uri.fsPath,
      path.sep,
    );
    const remembered =
      lastStatusBarBundle && foundBundles.has(lastStatusBarBundle) ? lastStatusBarBundle : undefined;
    lastStatusBarBundle = ofOpenFile ?? remembered ?? roots[0];
    return lastStatusBarBundle;
  }

  // Whether each bundle's folder ignores letter case, as found when it is first watched.
  const ignoresCaseByRoot = new Map<string, boolean>();

  /**
   * The bundle an editor's file belongs to: the bundle file itself, or a file the bundle's
   * last check loaded through `include`, by the CLI's own list.
   */
  function bundleOfEditor(editor: vscode.TextEditor | undefined): string | undefined {
    const filePath = editor?.document.uri.scheme === "file" ? editor.document.fileName : undefined;
    if (!filePath) return undefined;
    return (
      getBundleDirFromEditor(editor) ??
      bundleThatLoaded(filePath, bundleLoadedFiles(), (root) => ignoresCaseByRoot.get(root) ?? false)
    );
  }

  // Shows Inspect on a resource file. One key for the file in front, set here, because the
  // extension compares paths the way the save handler does, on every platform; a list of
  // paths matched by `resourcePath in ...` would rely on VS Code's spelling of a path.
  let activeFileInBundle: boolean | undefined;
  function updateActiveFileContext(): void {
    const inBundle = bundleOfEditor(vscode.window.activeTextEditor) !== undefined;
    if (inBundle === activeFileInBundle) return;
    activeFileInBundle = inBundle;
    void vscode.commands.executeCommand("setContext", "databricksBundleInspector.activeFileInBundle", inBundle);
  }

  function renderStatusBar(): void {
    // Runs after every check and editor change, which is when the active file's bundle can change.
    updateActiveFileContext();
    refreshSidebar?.();
    const roots = [...foundBundles];
    const baseView = statusBarView(
      roots.map((root) => {
        const check = bundleChecks.get(root);
        return {
          name: path.basename(root),
          state: check?.state ?? "pending",
          count: bundleProblemCount(root),
          contents: check?.contents,
          cliIssue: check?.cliIssue,
        };
      }),
      roots.length > 1 ? folderProblemCount(roots, diagnosticCollection) : undefined,
    );
    if (!baseView) {
      shownStatusBar = undefined;
      statusBarItem.hide();
      return;
    }
    const view = showChecking
      ? checkingView(
          baseView,
          vscode.workspace.getConfiguration("workbench").get("reduceMotion") === "on",
        )
      : baseView;
    statusBarItem.text = view.text;
    shownStatusBar = view;
    if (view.tooltipList) {
      const tooltip = new vscode.MarkdownString();
      if (view.tooltip) {
        tooltip.appendText(view.tooltip);
        tooltip.appendMarkdown("\n\n");
      }
      for (const line of view.tooltipList) {
        tooltip.appendMarkdown("- ");
        tooltip.appendText(line);
        tooltip.appendMarkdown("\n");
      }
      if (view.tooltipMore) {
        // The picker lists every bundle with its result, so the rest are one click away.
        tooltip.isTrusted = { enabledCommands: [STATUS_BAR_COMMAND] };
        tooltip.appendMarkdown(`\n[Show ${view.tooltipMore} more](command:${STATUS_BAR_COMMAND})`);
      }
      statusBarItem.tooltip = tooltip;
    } else {
      statusBarItem.tooltip = view.tooltip;
    }
    statusBarItem.backgroundColor = view.warning
      ? new vscode.ThemeColor("statusBarItem.warningBackground")
      : undefined;
    statusBarItem.show();
  }

  /** Records a check's result, unless the bundle was forgotten since `generation`. Says whether it did. */
  function recordCheck(
    bundleRoot: string,
    result: BundleValidationResult,
    graph: BundleGraph | undefined,
    options: { inspected?: boolean; cliPath: string | undefined; generation: number },
  ): boolean {
    if (!bundleChecks.record(bundleRoot, result, graph, options.generation)) {
      // The check wrote its findings as it finished; they belong to no bundle now.
      forgetBundleDiagnostics(bundleRoot, diagnosticCollection);
      renderStatusBar();
      return false;
    }
    if (!result.ok && result.error.cliProblem && options.cliPath === currentConfiguredCliPath()) {
      // The check already says why; a lookup of a missing CLI isn't cached and would run again.
      // Not when the cliPath setting changed while it ran: its CLI is no longer the one in use.
      sidebarCliWrites++;
      sidebarCli = {
        ok: false,
        issue: {
          problem: result.error.cliProblem,
          ...(result.error.cliVersionOutput !== undefined ? { versionOutput: result.error.cliVersionOutput } : {}),
        },
      };
    } else {
      void updateSidebarCli();
    }
    if (result.ok && graph) {
      sqlPreviewIndex.set(bundleRoot, graph);
    }
    observeProgress(bundleRoot, result, graph);
    foundBundles.add(bundleRoot);
    // The bundle whose graph was just opened is the one the user is looking at.
    if (options.inspected) lastStatusBarBundle = bundleRoot;
    renderStatusBar();
    return true;
  }
  // Whether findings get resolved, compared between complete checks of the same bundle on
  // this machine. Only a daily summary, in ranges, is sent; see telemetry/bundleProgress.ts.
  const PROGRESS_STORAGE_KEY = "telemetry.bundleProgress";
  const progress = new BundleProgressTracker({
    get: () => extensionContext.globalState.get(PROGRESS_STORAGE_KEY),
    set: (state) => extensionContext.globalState.update(PROGRESS_STORAGE_KEY, state),
  });
  const extensionVersion = String(extensionContext.extension.packageJSON.version ?? "");
  let progressUpdates: Promise<void> = Promise.resolve();
  function observeProgress(
    bundleRoot: string,
    result: BundleValidationResult,
    graph: BundleGraph | undefined,
  ): void {
    // Read now, before the next check replaces them.
    const issues = result.ok && graph ? completeCheckFindings(bundleRoot) : undefined;
    const nodeIds = graph?.nodes.map((node) => node.id) ?? [];
    const loadedFiles = [...(bundleLoadedFiles().get(bundleRoot) ?? [])];
    // Another target finds other things: its checks are not compared (#1056).
    const target = result.ok ? (result.data.bundle?.target ?? "") : "";
    // One at a time, so two checks never read and write the stored state at once.
    progressUpdates = progressUpdates
      .then(async () => {
        if (!telemetry?.isEnabled()) {
          progress.clear();
          return;
        }
        let observation: CheckObservation = { complete: false };
        if (issues) {
          // Cached from the check, so this doesn't start the CLI again.
          const cli = await resolveDatabricksCli(currentConfiguredCliPath());
          observation = {
            complete: true,
            conditions: progressConditions({
              extensionVersion,
              cliVersion: cli.ok ? (cli.versionOutput ?? "") : "",
              gitHead: gitHead(bundleRoot),
              target,
            }),
            findings: progressFindings(issues),
            owners: checkOwners(nodeIds, loadedFiles, issues),
          };
        }
        const event = progress.observe(bundleRoot, observation);
        if (event) telemetry.logUsage("bundle_progress", event);
      })
      .catch((error) => console.warn("[BundleInspector] recording bundle progress failed:", error));
  }
  // With several bundles in the folder, the item follows the file in front.
  extensionContext.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => renderStatusBar()),
  );

  function currentConfiguredCliPath(): string | undefined {
    return getConfiguredDatabricksCliPath(getConfiguration());
  }

  /**
   * Every place a CLI could come from, in the order the lookup tries them. With
   * `withWindowsPath`, also the Path Windows has stored, which runs `reg query`.
   */
  async function cliCandidateList(withWindowsPath: boolean): Promise<CliCandidate[]> {
    const lookup = realLookupEnvironment();
    return cliCandidates({
      setting: currentConfiguredCliPath(),
      onPath: lookupPathFiles(lookup),
      windowsPath:
        withWindowsPath && lookup.platform === "win32"
          ? lookupPathFiles(lookup, await storedWindowsPath(lookup))
          : [],
      databricksExtension: lookup.extraCandidates().filter((file) => lookup.isFile(file)),
      ignoreCase: lookup.platform === "win32",
    });
  }

  /** Finds the CLI the checks use, for the sidebar's Settings. Cached once found, so this runs nothing again. */
  async function updateSidebarCli(): Promise<void> {
    const write = ++sidebarCliWrites;
    let found: SidebarCli;
    try {
      const cli = await resolveDatabricksCli(currentConfiguredCliPath());
      if (cli.ok) {
        // Say which file the checks run, and where it is from. Only a cliPath setting of just
        // `databricks` is still a name.
        const candidates = await cliCandidateList(false);
        const byName = !cli.candidate.includes("/") && !cli.candidate.includes("\\");
        const file = byName ? (cliOnPath(realLookupEnvironment()) ?? cli.candidate) : cli.candidate;
        const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
        // A cliPath setting of just `databricks` still runs it by name, but from the setting.
        const fromSetting = cli.candidate === currentConfiguredCliPath();
        const source = fromSetting
          ? "setting"
          : (candidates.find((candidate) => same(candidate.path, file))?.source ??
            (byName || process.platform !== "win32" ? "path" : "windowsPath"));
        found = { ok: true, path: file, version: cli.versionOutput, source };
      } else {
        found = {
          ok: false,
          issue: { problem: cli.problem, ...(cli.versionOutput !== undefined ? { versionOutput: cli.versionOutput } : {}) },
        };
      }
    } catch (error) {
      console.warn("[BundleInspector] looking up the CLI for the sidebar failed:", error);
      found = undefined;
    }
    // A lookup started later, or a check that said why the CLI can't be used, wins.
    if (write !== sidebarCliWrites) return;
    sidebarCli = found;
    refreshSidebar?.();
  }

  // Maps inspected bundle-related files (databricks.yml + its includes) to their bundle root.
  // Populated lazily for the active bundle, then kept up-to-date after each CLI run.
  const fileToBundleRoot = new Map<string, string>();

  extensionContext.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("databricksBundleInspector.cliPath")) {
        invalidateDatabricksCliCache();
        void updateSidebarCli();
        changesPanel.bundleChanged();
      }
      if (event.affectsConfiguration("databricksBundleInspector.profile")) refreshSidebar?.();
    }),
  );

  // Re-checks a bundle when a file it depends on is saved, created, changed or
  // deleted. Saves and watcher events share one debounce, so a save (which also
  // fires a change event) or a branch switch runs a single check.
  const REFRESH_DEBOUNCE_MS = 500;
  const refreshScheduler = new BundleRefreshScheduler(REFRESH_DEBOUNCE_MS, (root, flags) => {
    void refreshBundle(root, flags);
  });
  extensionContext.subscriptions.push(refreshScheduler);
  // At most two checks run the CLI at once; the others wait their turn, in order.
  const refreshQueue = new BundleRefreshQueue(2, () => refreshSidebar?.());

  function scheduleRefresh(
    bundleRoot: string,
    change: BundleChange,
    save?: { bundleFile: boolean },
  ): void {
    refreshScheduler.schedule(bundleRoot, {
      config: change === "config",
      saved: save !== undefined,
      bundleFileSaved: Boolean(save?.bundleFile),
    });
  }

  /** Returns the check's result, or undefined when it was put off behind one already running. */
  async function refreshBundle(
    bundleRoot: string,
    flags: RefreshFlags,
  ): Promise<BundleValidationResult | undefined> {
    // One check per bundle at a time, so an older result never overwrites a newer one.
    if (refreshQueue.has(bundleRoot)) {
      scheduleRefresh(
        bundleRoot,
        flags.config ? "config" : "source",
        flags.saved ? { bundleFile: flags.bundleFileSaved } : undefined,
      );
      return undefined;
    }
    // A bundle whose file was deleted is no longer one: forget it rather than report it unchecked.
    if (!hasBundleFile(bundleRoot)) {
      forgetBundle(bundleRoot);
      return undefined;
    }
    const generation = bundleChecks.generationOf(bundleRoot);
    return refreshQueue.run(bundleRoot, async () => {
      // Forgotten (its folder removed) while it waited for its turn.
      if (bundleChecks.generationOf(bundleRoot) !== generation) return undefined;
      // Deleted while it waited for its turn.
      if (!hasBundleFile(bundleRoot)) {
        forgetBundle(bundleRoot);
        return undefined;
      }
      const cliPath = currentConfiguredCliPath();
      const { result, graph, current } = await whileChecking(() =>
        runBundleDiagnostics(
          bundleRoot,
          cliPath,
          diagnosticCollection,
          fileToBundleRoot,
        ),
      );
      if (!current) return undefined;
      if (!recordCheck(bundleRoot, result, graph, { cliPath, generation })) return undefined;
      if (result.ok && graph) {
        await watchBundle(bundleRoot, result.data, graph);
      }
      changesPanel.bundleChanged(bundleRoot);
      if (livePanel() && panelNavigation.current.bundleRoot === bundleRoot) {
        if (flags.saved) {
          telemetry?.logUsage("bundle_refreshed_on_save", {
            bundle_file: flags.bundleFileSaved,
          });
        }
        await refreshActiveBundlePanel(bundleRoot, {
          refreshTargets: flags.config,
        });
      }
      return result;
    });
  }

  interface BundleWatch {
    spec: BundleWatchSpec;
    rootWatcher: vscode.FileSystemWatcher;
    outsideWatchers: vscode.FileSystemWatcher[];
    outsideFiles: string;
  }
  const bundleWatches = new Map<string, BundleWatch>();

  function createWatcher(
    bundleRoot: string,
    pattern: vscode.RelativePattern,
  ): vscode.FileSystemWatcher {
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const onEvent = (uri: vscode.Uri) => {
      const spec = bundleWatches.get(bundleRoot)?.spec;
      const change = spec && classifyChange(spec, uri.fsPath);
      if (change) scheduleRefresh(bundleRoot, change);
    };
    watcher.onDidCreate(onEvent);
    watcher.onDidChange(onEvent);
    watcher.onDidDelete(onEvent);
    return watcher;
  }

  /**
   * Updates what a bundle watches from its latest check: the files and folders
   * `databricks.yml` points at. One watcher covers the bundle root; files outside
   * it (for example through `sync.paths`) get their own.
   */
  async function watchBundle(
    bundleRoot: string,
    config: ParsedBundleConfig,
    graph: BundleGraph,
  ): Promise<void> {
    let ignoresCase = ignoresCaseByRoot.get(bundleRoot);
    if (ignoresCase === undefined) {
      ignoresCase = await folderIgnoresCase(bundleRoot);
      ignoresCaseByRoot.set(bundleRoot, ignoresCase);
    }
    const spec = collectWatchSpec(
      graph,
      config,
      bundleRoot,
      await readIncludePatterns(bundleRoot),
      { ignoresCase },
    );
    const outside = filesOutsideRoot(spec).sort();
    // Folders outside the root (a pipeline glob `../external/**`) get a watcher for all
    // files below them (#590).
    const outsideFolders = foldersOutsideRoot(spec).sort();
    const outsideKey = [...outside, ...outsideFolders.map((folder) => `${folder}${path.sep}**`)].join("\n");
    const existing = bundleWatches.get(bundleRoot);
    if (existing && existing.outsideFiles === outsideKey) {
      existing.spec = spec;
      return;
    }
    existing?.outsideWatchers.forEach((watcher) => watcher.dispose());
    bundleWatches.set(bundleRoot, {
      spec,
      rootWatcher:
        existing?.rootWatcher ??
        createWatcher(bundleRoot, new vscode.RelativePattern(bundleRoot, "**/*")),
      outsideWatchers: [
        ...outside.map((file) =>
          createWatcher(
            bundleRoot,
            new vscode.RelativePattern(path.dirname(file), path.basename(file)),
          ),
        ),
        ...outsideFolders.map((folder) => createWatcher(bundleRoot, new vscode.RelativePattern(folder, "**/*"))),
      ],
      outsideFiles: outsideKey,
    });
  }

  /** Drops a bundle that is gone: its diagnostics, its watchers, and its place in the status bar. */
  function forgetBundle(bundleRoot: string): void {
    bundleChecks.forget(bundleRoot);
    forgetBundleDiagnostics(bundleRoot, diagnosticCollection);
    sqlPreviewIndex.forget(bundleRoot);
    const watch = bundleWatches.get(bundleRoot);
    watch?.rootWatcher.dispose();
    watch?.outsideWatchers.forEach((watcher) => watcher.dispose());
    bundleWatches.delete(bundleRoot);
    refreshScheduler.forget(bundleRoot);
    foundBundles.delete(bundleRoot);
    if (lastStatusBarBundle === bundleRoot) lastStatusBarBundle = undefined;
    renderStatusBar();
    changesPanel.bundleChanged(bundleRoot);
  }

  extensionContext.subscriptions.push({
    dispose: () => {
      for (const watch of bundleWatches.values()) {
        watch.rootWatcher.dispose();
        watch.outsideWatchers.forEach((watcher) => watcher.dispose());
      }
      bundleWatches.clear();
      ignoresCaseByRoot.clear();
    },
  });

  // On save: re-check the bundle that owns the saved file. Bundle YAML also covers
  // bundles not checked yet, which have no watcher.
  extensionContext.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((document) => {
      const filePath = document.uri.fsPath;
      const isSavedBundleFile = isBundlePath(filePath);
      const bundleRoot = isSavedBundleFile
        ? path.dirname(filePath)
        : fileToBundleRoot.get(filePath);
      if (bundleRoot) {
        scheduleRefresh(bundleRoot, "config", { bundleFile: isSavedBundleFile });
        return;
      }
      // Any other file a checked bundle points at: a notebook, a Python or SQL file,
      // a .gitignore. The watcher reports these too, but a save in the editor should
      // not depend on it. A duplicate from the watcher joins the same debounce.
      for (const [watchedRoot, watch] of bundleWatches) {
        const change = classifyChange(watch.spec, filePath);
        if (change) scheduleRefresh(watchedRoot, change);
      }
    }),
  );

  // When a folder opens: check the bundles in it, so the Problems panel is filled
  // before the first save. Runs unasked, so it shows no messages and opens no panel.
  const BUNDLE_SEARCH_MAX_FILES = 200;
  interface OpenFoldersCheck {
    bundleCount: number;
    bundleAtRoot: boolean;
    /** Undefined when no bundle was checked. */
    cliFound: boolean | undefined;
    /** The CLI's `major.minor`, when one was found and its version could be read. */
    cliVersion: string | undefined;
    /** Errors and warnings the checks put in the Problems panel. Undefined when nothing was checked. */
    issueCount: number | undefined;
  }
  /** The sidebar says "no bundle found" only after looking, not while it looks. */
  function bundlesSearched(): void {
    void vscode.commands.executeCommand("setContext", "databricksBundleInspector.bundlesSearched", true);
  }

  /** Every bundle in the folders, by the same rules on open and on Check All. */
  async function findBundleRoots(folders: readonly vscode.WorkspaceFolder[]): Promise<string[]> {
    const found = await Promise.all(
      folders
        .filter((folder) => folder.uri.scheme === "file")
        .map((folder) =>
          vscode.workspace.findFiles(
            new vscode.RelativePattern(folder, BUNDLE_FILE_GLOB),
            SKIPPED_FOLDERS_GLOB,
            BUNDLE_SEARCH_MAX_FILES,
          ),
        ),
    );
    return selectBundleRoots(found.flat().map((uri) => uri.fsPath), Infinity);
  }

  async function checkBundlesIn(
    folders: readonly vscode.WorkspaceFolder[],
  ): Promise<OpenFoldersCheck> {
    const check: OpenFoldersCheck = {
      bundleCount: 0,
      bundleAtRoot: false,
      cliFound: undefined,
      cliVersion: undefined,
      issueCount: undefined,
    };
    try {
      const localFolders = folders.filter((folder) => folder.uri.scheme === "file");
      const allRoots = await findBundleRoots(localFolders);
      check.bundleCount = allRoots.length;
      for (const bundleRoot of allRoots) foundBundles.add(bundleRoot);
      bundlesSearched();
      renderStatusBar();
      check.bundleAtRoot = localFolders.some((folder) => allRoots.includes(folder.uri.fsPath));
      // One at a time, so a folder with several bundles does not start several CLI runs at once.
      for (const bundleRoot of allRoots.slice(0, MAX_BUNDLES_CHECKED_ON_OPEN)) {
        const result = await refreshBundle(bundleRoot, {
          config: true,
          saved: false,
          bundleFileSaved: false,
        });
        if (result && check.cliFound === undefined) {
          check.cliFound =
            result.ok ||
            (result.error.errorCode !== "CLI_NOT_FOUND" &&
              result.error.errorCode !== "CLI_NOT_EXECUTABLE");
        }
      }
      if (check.cliFound) {
        // Cached from the checks above, so this doesn't start the CLI again.
        const cli = await resolveDatabricksCli(currentConfiguredCliPath());
        check.cliVersion = cli.ok ? telemetryCliVersion(cli.versionOutput) : undefined;
        let issueCount = 0;
        diagnosticCollection.forEach((_uri, diagnostics) => {
          issueCount += diagnostics.filter(
            (diagnostic) =>
              diagnostic.severity === vscode.DiagnosticSeverity.Error ||
              diagnostic.severity === vscode.DiagnosticSeverity.Warning,
          ).length;
        });
        check.issueCount = issueCount;
      }
    } catch (error) {
      console.warn("[BundleInspector] checking bundles on open failed:", error);
    } finally {
      // Also when the search failed, so the view never stays on "Looking for bundles…".
      bundlesSearched();
    }
    return check;
  }
  extensionContext.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      // Which PATH folders count as part of the repo changed, so find the CLI again (#459).
      invalidateDatabricksCliCache();
      void updateSidebarCli();
      for (const folder of event.removed) {
        for (const root of [...foundBundles]) {
          if (root === folder.uri.fsPath || root.startsWith(folder.uri.fsPath + path.sep)) forgetBundle(root);
        }
      }
      void checkBundlesIn(event.added);
    }),
  );

  // A bundle made while the folder is open (`databricks bundle init` in a terminal, a
  // checkout, a copy) is found as it appears, by the same rules as on open. A deleted one
  // is forgotten by its own watcher's next check.
  const newBundleWatcher = vscode.workspace.createFileSystemWatcher(BUNDLE_FILE_GLOB, false, true, true);
  extensionContext.subscriptions.push(
    newBundleWatcher,
    newBundleWatcher.onDidCreate((uri) => {
      if (uri.scheme !== "file" || !vscode.workspace.getWorkspaceFolder(uri)) return;
      const [bundleRoot] = selectBundleRoots([uri.fsPath], Infinity);
      if (!bundleRoot || foundBundles.has(bundleRoot)) return;
      foundBundles.add(bundleRoot);
      renderStatusBar();
      scheduleRefresh(bundleRoot, "config");
    }),
  );

  let activePanel: vscode.WebviewPanel | undefined;
  // The text selected in the graph when it was last right-clicked, for the menu's Copy.
  let contextMenuSelection = "";

  // The branch each bundle's changes are counted from, and the tab that shows them (#1145).
  const PICKED_BRANCHES_KEY = "bundleChanges.pickedBranches";
  const pickedBranches = () => extensionContext.workspaceState.get<Record<string, PickedBranch>>(PICKED_BRANCHES_KEY, {});
  const branchStarts = new BranchStarts({ onChange: () => refreshSidebar?.(), pickedBranch: (bundleRoot) => pickedBranches()[bundleRoot] });
  const changesPanel = new ChangesPanel({
    extensionUri: extensionContext.extensionUri,
    cliPath: currentConfiguredCliPath,
    branchStart: (bundleRoot) => branchStarts.look(bundleRoot),
    pickedBranch: (bundleRoot) => pickedBranches()[bundleRoot],
    pickBranch: (bundleRoot, branch) => {
      const { [bundleRoot]: before, ...others } = pickedBranches();
      if (before?.ref === branch?.ref) return;
      void extensionContext.workspaceState.update(PICKED_BRANCHES_KEY, branch ? { ...others, [bundleRoot]: { name: branch.name, ref: branch.ref } } : others);
      void branchStarts.look(bundleRoot);
    },
    onSelection: (text) => (contextMenuSelection = text),
  });
  extensionContext.subscriptions.push(changesPanel);

  /**
   * The graph panel if it is still open. A closed panel throws on `.webview`; when its
   * close was missed it would otherwise stay "active" for the rest of the session, and
   * every Inspect and refresh would fail with "Webview is disposed".
   */
  function livePanel(): vscode.WebviewPanel | undefined {
    if (!activePanel) return undefined;
    try {
      void activePanel.webview;
      return activePanel;
    } catch {
      activePanel = undefined;
      return undefined;
    }
  }
  /** The last published inspection; pending navigation may refer to a different bundle. */
  const displayedInspection = session.panelInspection;
  /** Every message to the webview goes through here, so it is checked against ExtensionMessage. */
  const send = (webview: vscode.Webview, message: ExtensionMessage) => webview.postMessage(message);

  /** Copy review, Full report: built from what the graph shows, with the CLI's version. */
  async function reviewReportFor(jobKey?: string): Promise<string | undefined> {
    const shown = displayedInspection.current;
    const data = shown?.data;
    if (!shown || !data?.parsedBundle || !data.graph) return undefined;
    const cliVersion = data.cliVersion ? /v?(\d+\.\d+\.\d+)/.exec(data.cliVersion)?.[1] : undefined;
    const structuralPreview = data.inspectedTargetMode === "probe";
    const context = {
      targetLabel: structuralPreview ? "structural preview" : data.inspectedTarget || data.parsedBundle.bundle?.target || "target",
      structuralPreview,
      ...(cliVersion ? { cliVersion } : {}),
      extensionVersion,
      checkedAt: shown.checkedAt,
      bundleRoot: data.bundleRoot,
      ignored: data.ignoredIssues ?? [],
    };
    return jobKey === undefined
      ? bundleReviewReport(data.parsedBundle, data.graph, data.inspectorIssues ?? [], {
          ...context,
          ...(data.outsideVariables ? { outsideVariables: data.outsideVariables } : {}),
          bundleFiles: [bundleFilePath(data.bundleRoot), ...(bundleLoadedFiles().get(data.bundleRoot) ?? [])],
          ...(data.writtenBundle ? { writtenBundle: data.writtenBundle } : {}),
          ...(data.resolutionBundle ? { resolutionBundle: data.resolutionBundle } : {}),
          ...(data.inspectedTarget ? { targetName: data.inspectedTarget } : {}),
        })
      : jobReviewReport(data.parsedBundle, data.graph, jobKey, data.inspectorIssues ?? [], context);
  }
  const panelNavigation = session.panelNavigation;
  /** Signing in for the target that fell back, shown as the graph's banner (see signInFlow.ts). */
  const signInFlow = new SignInFlow({
    bundleFiles: (root) => [bundleFilePath(root), ...(bundleLoadedFiles().get(root) ?? [])],
    configuredProfile: () => getConfiguredProfile(getConfiguration()),
    cliFile: async () => {
      const cli = await resolveDatabricksCli(currentConfiguredCliPath());
      // Run by name: the terminal finds the same one on PATH.
      return cli.ok && (cli.candidate.includes("/") || cli.candidate.includes("\\")) ? cli.candidate : undefined;
    },
    changed: (root, banner) => {
      if (displayedInspection.updateSignIn(root, banner ?? null)) {
        const panel = livePanel();
        if (panel) void send(panel.webview, { type: "signIn", signIn: banner ?? null });
      }
      refreshSidebar?.();
    },
    telemetry: (step, from) => telemetry?.logUsage("sign_in", { step, ...(from ? { from } : {}) }),
    // The Databricks CLI reads the config file; the extension never opens it (#1060).
    profiles: async (configFile) => {
      const cli = await resolveDatabricksCli(currentConfiguredCliPath());
      if (!cli.ok) return { reason: "the Databricks CLI can't be run to list the sign-in profiles" };
      return readProfileSections(cli.candidate, configFile);
    },
  });
  extensionContext.subscriptions.push(signInFlow);
  // The latest user navigation owns the panel, even if an older CLI finishes later.
  const panelRequests = session.panelRequests;

  function fallbackOf(inspection: {
    fallbackMessage?: string | undefined;
    fallbackReason?: string | undefined;
    fallbackCode?: FallbackCode | undefined;
  }): TargetFallback | undefined {
    return inspection.fallbackMessage === undefined
      ? undefined
      : {
          message: inspection.fallbackMessage,
          reason: inspection.fallbackReason ?? inspection.fallbackMessage,
          code: inspection.fallbackCode ?? "other",
        };
  }

  async function inspectBundleAtTarget(bundleDir: string, requestedTarget?: string, trackDiagnostics = false) {
    const outsideVariables = requestedTarget ? outsideReportVariables(bundleDir, requestedTarget) : [];
    const previousTargetOptions = panelNavigation.current.bundleRoot === bundleDir ? panelNavigation.current.targetOptions : [];
    const previousStructuralBundle = panelNavigation.current.bundleRoot === bundleDir ? panelNavigation.current.structuralResolutionBundle : undefined;
    const config = getConfiguration();
    const configuredPath = getConfiguredDatabricksCliPath(config);
    let diagnosticCheck = trackDiagnostics && !requestedTarget ? beginBundleDiagnosticCheck(bundleDir) : undefined;
    let result = await validateBundle(
      bundleDir,
      requestedTarget,
      configuredPath,
      getConfiguredProfile(config),
    );
    let inspectedTarget = requestedTarget ?? BUNDLE_PROBE_TARGET;
    let inspectedTargetMode: "target" | "probe" =
      requestedTarget ? "target" : "probe";
    let fallbackMessage: string | undefined;
    let fallbackReason: string | undefined;
    let fallbackCode: FallbackCode | undefined;
    let fallbackErrorCode: string | undefined;

    if (!result.ok && requestedTarget) {
      ({ message: fallbackMessage, reason: fallbackReason, code: fallbackCode } = targetFallback(result.error));
      fallbackErrorCode = result.error.errorCode;
      if (trackDiagnostics) diagnosticCheck = beginBundleDiagnosticCheck(bundleDir);
      result = await validateBundle(bundleDir, undefined, configuredPath);
      inspectedTarget = BUNDLE_PROBE_TARGET;
      inspectedTargetMode = "probe";
      // No pop-up: the graph is on screen and says why it shows the preview.
    }

    if (!result.ok) {
      return { result, inspectedTarget, inspectedTargetMode, fallbackMessage, fallbackReason, fallbackCode, fallbackErrorCode, diagnosticCheck };
    }

    const bundleData = result.data;
    const { targetOptions, structuralResolutionBundle, resolutionBundle } = targetResolutionOf(
      bundleData,
      result.targetOptions,
      previousTargetOptions,
      previousStructuralBundle,
    );
    // The CLI that validated decides which notebook header rule applies.
    const graphOptions = {
      notebookRule: notebookHeaderRuleFor(result.cliVersion),
      ...(result.cliVersion ? { cliVersion: result.cliVersion } : {}),
    };
    const { graph: checkedGraph, issues: inspectorIssues, ignored: ignoredIssues } = await inspectorFindingsAt(
      result,
      bundleDir,
      resolutionBundle,
      inspectedTargetMode === "target" ? inspectedTarget : undefined,
      previousStructuralBundle,
    );
    // With a target the CLI has replaced every ${var...}, so the graph has no variable
    // references: take them from the last structural preview for the Variables lists
    // (#230), each only where the target deployed what it resolves to (#332). After the
    // checks, so what they find is unchanged.
    const previewResources = previousStructuralBundle?.resources;
    const enrichedGraph =
      inspectedTargetMode === "target" && previousStructuralBundle && previewResources
        ? withPreviewVariableReferences(checkedGraph, await extractBundleGraph(previousStructuralBundle, bundleDir, graphOptions), {
            deployed: bundleData,
            preview: previousStructuralBundle,
            resolution: { ...bundleData, ...resolutionBundle },
            target: inspectedTarget,
          })
        : checkedGraph;

    return {
      result,
      bundleData,
      outsideVariables: inspectedTargetMode === "target" ? outsideVariables : [],
      enrichedGraph,
      inspectorIssues,
      ignoredIssues,
      targetOptions,
      structuralResolutionBundle,
      resolutionBundle,
      inspectedTarget,
      inspectedTargetMode,
      fallbackMessage,
      fallbackReason,
      fallbackCode,
      fallbackErrorCode,
      diagnosticCheck,
    };
  }

  /** Replaying the retained inspection does not make it a newly checked result. */
  function sendDisplayedBundleData(panel = livePanel()): void {
    const shown = displayedInspection.current;
    if (panel && shown) void send(panel.webview, { type: "bundleData", ...shown.data });
  }

  /** The banner's plan may have finished since the data was built (#1060): the latest banner. */
  function withLatestSignIn(data: BundleData): BundleData {
    return data.signIn ? { ...data, signIn: signInFlow.bannerOf(data.bundleRoot) ?? data.signIn } : data;
  }

  function postBundleData(data: BundleData): void {
    displayedInspection.publish(withLatestSignIn(data), new Date());
    sendDisplayedBundleData();
  }

  function bundleMessageDataFromInspection(
    root: string,
    inspection: Awaited<ReturnType<typeof inspectBundleAtTarget>>,
    requestedTarget?: string,
    options?: { focusIssues?: boolean | "notChecked"; initialResource?: GraphResource | undefined; preserveView?: boolean },
  ): BundleData | undefined {
    const { result } = inspection;
    if (!result.ok) return undefined;
    // A target that fell back for want of a sign-in gets the sign-in banner; any other result clears it.
    const fellBack = requestedTarget !== undefined && inspection.inspectedTargetMode === "probe" && inspection.fallbackMessage !== undefined;
    const signIn: SignInBanner | undefined = fellBack
      ? signInFlow.bannerFor(root, requestedTarget, inspection.fallbackCode)
      : (signInFlow.reset(), undefined);

    const bundleData = inspection.bundleData;
    const enrichedGraph = inspection.enrichedGraph;
    const inspectorIssues = inspection.inspectorIssues;
    if (!bundleData || !enrichedGraph || !inspectorIssues) return undefined;
    // The SQL hover follows the target the graph shows, or says why it fell back (#792).
    sqlPreviewIndex.setPicked(root, inspection.inspectedTargetMode === "target"
      ? { target: inspection.inspectedTarget, graph: enrichedGraph }
      : fellBack ? { target: requestedTarget, fellBackCode: inspection.fallbackCode } : undefined);

    return {
      parsedBundle: bundleData,
      bundleRoot: root,
      writtenBundle: inspection.structuralResolutionBundle,
      cliVersion: result.cliVersion,
      outsideVariables: inspection.outsideVariables,
      resolutionBundle: inspection.resolutionBundle ?? bundleData,
      graph: enrichedGraph,
      validationIssues: result.issues ?? [],
      ignoredIssues: inspection.ignoredIssues ?? [],
      inspectorIssues,
      targetOptions: inspection.targetOptions ?? [],
      inspectedTarget: inspection.inspectedTarget,
      inspectedTargetMode: inspection.inspectedTargetMode,
      requestedTarget: requestedTarget ?? null,
      targetFallbackMessage: inspection.fallbackMessage ?? null,
      targetFallbackReason: inspection.fallbackReason ?? null,
      signIn: signIn ?? null,
      profileChoice: requestedTarget ? ambiguousProfilesOf(inspection) ?? null : null,
      focusIssuesNonce: options?.focusIssues ? Date.now() : null,
      focusList: options?.focusIssues === "notChecked" ? "notChecked" : null,
      preserveView: options?.preserveView === true,
      // The job or pipeline a resource file defines, so the graph opens on it. A nonce, as
      // the same one may be asked for again after the user picked another.
      initialResource: options?.initialResource ? { ...options.initialResource, nonce: Date.now() } : null,
    };
  }

  /**
   * Several profiles in ~/.databrickscfg match the picked target's workspace and the CLI
   * won't choose. The graph offers a choice instead of the CLI's advice to set
   * DATABRICKS_CONFIG_PROFILE or pass --profile, which an extension user can't do.
   */
  function ambiguousProfilesOf(
    inspection: Awaited<ReturnType<typeof inspectBundleAtTarget>>,
  ): { host: string; names: string[] } | undefined {
    const messages = [
      ...(inspection.result.ok
        ? (inspection.result.issues ?? []).flatMap((issue) => [
            ...(issue.diagnostics ?? []).map((d) => d.message),
            issue.details ?? "",
          ])
        : []),
      inspection.fallbackMessage ?? "",
    ];
    for (const message of messages) {
      const found = parseAmbiguousProfiles(message);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * Lets the user pick the login profile for real targets and saves it in their user
   * settings. With a host, only that workspace's profiles are offered. Returns whether
   * the setting changed.
   */
  async function chooseProfile(match?: { host: string; names: string[] }): Promise<boolean> {
    const cli = await resolveDatabricksCli(currentConfiguredCliPath());
    const all = cli.ok ? await listProfiles(cli.candidate) : [];
    const offered = match
      ? profilesForHost(all, match.host).length > 0
        ? profilesForHost(all, match.host)
        : match.names.map((name): DatabricksProfile => ({ name }))
      : all;
    const current = getConfiguredProfile(getConfiguration());
    const USE_DEFAULT = "Use the Databricks CLI's own choice";
    const items: vscode.QuickPickItem[] = [
      ...offered.map((profile) => ({
        label: profile.name,
        ...(profile.host ? { description: profile.host } : {}),
        ...(profile.name === current ? { detail: "Currently selected" } : {}),
      })),
      ...(match ? [] : [{ label: USE_DEFAULT, description: "Clears the saved profile" }]),
    ];
    if (offered.length === 0) {
      const clear = "Clear saved profile";
      const choice = await vscode.window.showInformationMessage(
        "No Databricks login profiles were found. Run `databricks auth login` in a terminal to add one." +
          (current ? ` The saved profile "${current}" no longer exists.` : ""),
        ...(current ? [clear] : []),
      );
      if (choice !== clear) return false;
      await getConfiguration().update("profile", undefined, vscode.ConfigurationTarget.Global);
      return true;
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: "Databricks login profile",
      placeHolder: match
        ? "Several profiles match this workspace. Choose the one to use for real targets."
        : "Choose the profile to use when you pick a target in the graph",
    });
    if (!picked) return false;
    const value = picked.label === USE_DEFAULT ? undefined : picked.label;
    if (value === current) return false;
    await getConfiguration().update("profile", value, vscode.ConfigurationTarget.Global);
    return true;
  }

  async function refreshActiveBundlePanel(
    bundleDir: string,
    options?: { refreshTargets?: boolean },
  ) {
    const panel = livePanel();
    if (!panel || panelNavigation.current.bundleRoot !== bundleDir) return;
    const request = panelRequests.capture();
    let requestedTarget = panelNavigation.current.requestedTarget;
    const isCurrent = () => request.isCurrent() && panelNavigation.current.bundleRoot === bundleDir && livePanel() === panel;
    try {
      let probeInspection: Awaited<ReturnType<typeof inspectBundleAtTarget>> | undefined;
      if (options?.refreshTargets) {
        probeInspection = await inspectBundleAtTarget(bundleDir, undefined);
        if (!isCurrent()) return;
        panelNavigation.remember(probeInspection);
        if (
          requestedTarget &&
          panelNavigation.current.targetOptions.length > 0 &&
          !panelNavigation.current.targetOptions.includes(requestedTarget)
        ) {
          requestedTarget = undefined;
          panelNavigation.clearTarget();
        }
        if (!requestedTarget) {
          const messageData = bundleMessageDataFromInspection(bundleDir, probeInspection, undefined, { preserveView: true });
          if (messageData) {
            postBundleData(messageData);
          }
          return;
        }
      }

      // A target that fell back is not run again on save: the preview is refreshed, and
      // the graph keeps saying why the target isn't shown.
      const fellBack = panelNavigation.current.fallback !== undefined;
      const inspected =
        fellBack && probeInspection
          ? probeInspection
          : await inspectBundleAtTarget(bundleDir, fellBack ? undefined : requestedTarget);
      if (!isCurrent()) return;
      panelNavigation.remember(inspected);
      const inspection = fellBack
        ? { ...inspected, fallbackMessage: panelNavigation.current.fallback?.message, fallbackReason: panelNavigation.current.fallback?.reason, fallbackCode: panelNavigation.current.fallback?.code }
        : inspected;
      if (!fellBack) panelNavigation.setFallback(fallbackOf(inspected));
      const messageData = bundleMessageDataFromInspection(
        bundleDir,
        inspection,
        requestedTarget,
        { preserveView: true },
      );
      if (messageData) {
        postBundleData(messageData);
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.warn(
        `[BundleInspector] active panel refresh failed for ${bundleDir}:`,
        error,
      );
    }
  }

  const LOCATE_CLI = "Locate CLI…";
  const TRY_AGAIN = "Try Again";

  async function showCliNotFound(
    message: string,
    problem: CliProblem | undefined,
    inspectAgain: () => Promise<void>,
  ) {
    if (problem === "no_answer") {
      const picked = await vscode.window.showWarningMessage(message, TRY_AGAIN, LOCATE_CLI);
      if (picked === TRY_AGAIN) await inspectAgain();
      else if (picked === LOCATE_CLI) await locateCli(inspectAgain);
      return;
    }
    const install = "Open Install Guide";
    const settings = "Open Settings";
    const choice = await vscode.window.showErrorMessage(
      message,
      install,
      LOCATE_CLI,
      ...(problem === "configured_path_invalid" ? [settings] : []),
    );
    if (choice === install) {
      void vscode.env.openExternal(vscode.Uri.parse(databricksCliInstallUrl(process.platform)));
    } else if (choice === LOCATE_CLI) {
      await locateCli(inspectAgain);
    } else if (choice === settings) {
      void vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "databricksBundleInspector.cliPath",
      );
    }
  }

  /**
   * Lets the user pick the CLI file when it is not on VS Code's PATH. Only a file that
   * answers `--version` as the Databricks CLI is saved, to the cliPath user setting.
   */
  async function locateCli(inspectAgain: () => Promise<void>): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      title: "Select the Databricks CLI",
      openLabel: "Use this CLI",
      canSelectMany: false,
      ...(process.platform === "win32" ? { filters: { Programs: ["exe"] } } : {}),
    });
    const file = picked?.[0]?.fsPath;
    if (!file) return;
    await useCliFile(file, inspectAgain);
  }

  /**
   * Saves `file` to the cliPath user setting once it answers `--version` as the Databricks
   * CLI. Otherwise says why and offers the file picker.
   */
  async function useCliFile(file: string, inspectAgain: () => Promise<void>): Promise<void> {
    const cli = existsSync(file) ? await verifyCliPath(file) : undefined;
    if (!cli?.ok) {
      const name = path.basename(file);
      const printed = cli?.otherProgramOutput?.trim().slice(0, 60);
      const expected = process.platform === "win32" ? "databricks.exe" : "databricks";
      const choice = await vscode.window.showErrorMessage(
        !cli
          ? `There is no file at ${file}. Pick ${expected}.`
          : printed
            ? `${name} is not the Databricks CLI (it printed "${printed}"). Pick ${expected}.`
            : cli.timedOut
              ? `${name} is taking a while to start. Try again in a moment.`
              : `${name} could not be run as the Databricks CLI. Pick ${expected}.`,
        ...(cli?.timedOut ? [TRY_AGAIN] : []),
        LOCATE_CLI,
      );
      if (choice === TRY_AGAIN) await useCliFile(file, inspectAgain);
      if (choice === LOCATE_CLI) await locateCli(inspectAgain);
      return;
    }

    await getConfiguration().update("cliPath", file, vscode.ConfigurationTarget.Global);
    invalidateDatabricksCliCache();
    void vscode.window.showInformationMessage(
      `Using Databricks CLI${cli.versionOutput ? ` ${cli.versionOutput}` : ""} from ${file}. Saved to the databricksBundleInspector.cliPath setting.`,
    );
    // Other bundles that were waiting for the CLI get checked too.
    for (const [bundleRoot, check] of bundleChecks.entries()) {
      if (check.state === "cli_missing" && bundleRoot !== panelNavigation.current.bundleRoot) {
        scheduleRefresh(bundleRoot, "config");
      }
    }
    await inspectAgain();
  }

  // CLI versions already warned about this session, so re-inspecting doesn't repeat it.
  const warnedCliVersions = new Set<string>();

  /**
   * Warns once per session when the CLI in use is older than the oldest tested version.
   * Returns whether it is, or undefined when no CLI was found.
   */
  /** The CLI's version as `major.minor` for telemetry, or nothing when it can't be read. */
  async function cliVersionForTelemetry(result: BundleResult): Promise<string | undefined> {
    if (!result.ok && result.error.errorCode === "CLI_NOT_FOUND") return undefined;
    // Cached from the validate run, so this doesn't start the CLI again.
    const cli = await resolveDatabricksCli(currentConfiguredCliPath());
    return cli.ok ? telemetryCliVersion(cli.versionOutput) : undefined;
  }

  async function checkCliVersion(result: BundleResult): Promise<boolean | undefined> {
    if (!result.ok && result.error.errorCode === "CLI_NOT_FOUND") return undefined;
    // Cached from the validate run, so this doesn't start the CLI again.
    const cli = await resolveDatabricksCli(currentConfiguredCliPath());
    if (!cli.ok) return undefined;
    const version = cli.versionOutput;
    if (!version || !isOlderThanSupported(version)) return false;
    if (!warnedCliVersions.has(version)) {
      warnedCliVersions.add(version);
      const update = "Open Update Guide";
      void vscode.window
        .showWarningMessage(
          `Databricks CLI ${version} is older than ${MIN_SUPPORTED_CLI_VERSION}, the oldest version this inspector is tested with. Results may be incomplete. Update the Databricks CLI.`,
          update,
        )
        .then((choice) => {
          if (choice === update) {
            // The cached CLI keeps the old version; check again on the next Inspect.
            invalidateDatabricksCliCache();
            void vscode.env.openExternal(vscode.Uri.parse(databricksCliUpdateUrl(process.platform)));
          }
        });
    }
    return true;
  }

  async function inspectBundle(
    requestedTarget?: string,
    options?: { focusIssues?: boolean | "notChecked"; trigger?: InspectTrigger },
    bundleDirOverride?: string,
  ) {
    const startedAt = Date.now();
    const logInspect = (
      outcome: string,
      properties: Record<string, string | number | boolean> = {},
    ) =>
      telemetry?.logUsage("inspect_bundle", {
        trigger: options?.trigger ?? "command",
        from_resource_file: fromResourceFile,
        outcome,
        duration_ms: Date.now() - startedAt,
        ...properties,
      });
    const editor = vscode.window.activeTextEditor;
    const bundleDir = bundleDirOverride ?? bundleOfEditor(editor);
    // Started from a resource file `include` loads, not from the bundle file.
    const fromResourceFile =
      !bundleDirOverride && bundleDir !== undefined && !getBundleDirFromEditor(editor);
    const initialResource =
      fromResourceFile && editor
        ? resourceAtLine(editor.document.getText(), editor.selection.active.line)
        : undefined;

    if (!bundleDir) {
      const openPanel = livePanel();
      if (options?.focusIssues && openPanel && displayedInspection.current) {
        openPanel.reveal(vscode.ViewColumn.One);
        void send(openPanel.webview, options.focusIssues === "notChecked" ? { type: "focusIssues", focusList: "notChecked" } : { type: "focusIssues" });
        return;
      }
      // No bundle file in front, as from the Get Started page (#982): the bundle the
      // extension found, or the one picked when there are several.
      if (!bundleDirOverride && foundBundles.size > 0) {
        const found = foundBundles.size === 1 ? [...foundBundles][0] : await pickFoundBundle(statusBarBundle());
        if (found) await inspectBundle(requestedTarget, options, found);
        return;
      }
      logInspect("no_bundle_file");
      vscode.window.showInformationMessage(
        "Open a databricks.yml file, or a resource file it includes, then use Open Graph.",
      );
      return;
    }

    const request = panelRequests.begin();
    const panelAtStart = livePanel();
    // A close that is already under way belongs to the previous request. Only a tab
    // still open when this request starts can cancel it by being closed afterward.
    const tabWasOpen = panelAtStart && vscode.window.tabGroups.all.some(group => group.tabs.some(tab =>
      tab.input instanceof vscode.TabInputWebview && tab.label === panelAtStart.title && tab.input.viewType.endsWith(panelAtStart.viewType),
    ));
    const closeListener = tabWasOpen ? panelAtStart.onDidDispose(() => request.cancel()) : undefined;
    const isCurrent = () => request.isCurrent();
    try {
      panelNavigation.begin(bundleDir, requestedTarget);
      await trackBundleFiles(bundleDir, fileToBundleRoot);
      if (!isCurrent()) return;
      const cliPath = currentConfiguredCliPath();
      const generation = bundleChecks.generationOf(bundleDir);
      const inspection = await whileChecking(() =>
        inspectBundleAtTarget(bundleDir, requestedTarget, true),
      );
      if (!isCurrent()) return;
      panelNavigation.setFallback(fallbackOf(inspection));
      const { result } = inspection;
      // The Problems panel and the status bar always show the structural preview, which
      // needs no login, so a save never flips them to another target. A real target picked
      // in the graph changes the graph only. A target that fell back to the preview counts.
      const showsPreview = inspection.inspectedTargetMode === "probe";
      if (showsPreview && inspection.diagnosticCheck?.isCurrent()) {
        const diagnosticsGraph = await updateBundleDiagnostics(
          result,
          bundleDir,
          diagnosticCollection,
          fileToBundleRoot,
          inspection.diagnosticCheck,
        );
        if (!isCurrent()) return;
        const recorded = inspection.diagnosticCheck.isCurrent() && recordCheck(bundleDir, result, diagnosticsGraph, { inspected: true, cliPath, generation });
        if (recorded && result.ok && diagnosticsGraph) {
          await watchBundle(bundleDir, result.data, diagnosticsGraph);
        }
      }

      const cliOutdated = await checkCliVersion(result);
      if (!isCurrent()) return;
      const cliVersion = await cliVersionForTelemetry(result);
      const cliVersionProperty = {
        ...(cliOutdated === undefined ? {} : { cli_outdated: cliOutdated }),
        ...(cliVersion ? { cli_version: cliVersion } : {}),
        ...(inspection.fallbackCode ? { fallback_reason: inspection.fallbackCode } : {}),
      };

      if (!result.ok) {
        logInspect(result.error.errorCode?.toLowerCase() ?? "validation_failed", {
          ...cliVersionProperty,
          has_diagnostics: Boolean(result.error.diagnostics?.length),
          // `no_answer` is not a value telemetry knows, so nothing is sent for it.
          ...(result.error.cliProblem && result.error.cliProblem !== "no_answer" ? { cli_problem: result.error.cliProblem } : {}),
        });
        // Not the error's text or details, which can carry the CLI's output (#318).
        console.error("[inspectBundle] validation failed", {
          bundleDir: result.error.bundleDir,
          errorCode: result.error.errorCode,
          cliProblem: result.error.cliProblem,
          diagnostics: result.error.diagnostics?.length ?? 0,
        });
        if (result.error.errorCode === "CLI_NOT_FOUND") {
          void showCliNotFound(result.error.error, result.error.cliProblem, () =>
            inspectBundle(requestedTarget, options, bundleDir),
          );
        } else if (result.error.diagnostics?.length) {
          void vscode.commands.executeCommand("workbench.actions.view.problems");
          vscode.window.showWarningMessage(
            "Bundle has errors — see the Problems panel for details.",
          );
        } else {
          vscode.window.showErrorMessage(
            result.error.details
              ? `${result.error.error}: ${result.error.details}`
              : result.error.error,
          );
        }
        return;
      }

      const errorDiagnostics =
        result.issues
          ?.filter((issue) => issue.code !== "AUTH_NOT_CONFIGURED")
          .flatMap((i) => i.diagnostics ?? [])
          .filter((d) => d.severity === "error") ?? [];
      // A picked target's errors are listed in the graph, which is on screen, so no pop-up.
      if (errorDiagnostics.length > 0 && showsPreview) {
        const suffix = errorDiagnostics.length > 1 ? ` (and ${errorDiagnostics.length - 1} more)` : "";
        const firstMessage = errorDiagnostics[0]?.message ?? "Unknown error";
        void vscode.window.showWarningMessage(
          `The bundle has validation errors, so the graph may be incomplete. ${firstMessage}${suffix}`,
          "Show Problems",
        ).then((choice) => {
          if (choice === "Show Problems") {
            void vscode.commands.executeCommand("workbench.actions.view.problems");
          }
        });
      }

      const graphNodes = inspection.enrichedGraph?.nodes ?? [];
      logInspect(errorDiagnostics.length > 0 ? "ok_with_errors" : "ok", {
        ...cliVersionProperty,
        target_mode: inspection.inspectedTargetMode,
        fell_back_to_probe: inspection.fallbackMessage !== undefined,
        // A target that failed for lack of a login falls back to the preview, whose result
        // has no auth issue, so the reason for the fallback counts too.
        auth_configured:
          inspection.fallbackErrorCode !== "AUTH_NOT_CONFIGURED" &&
          !(result.issues ?? []).some((issue) => issue.code === "AUTH_NOT_CONFIGURED"),
        target_count: countBucket(inspection.targetOptions?.length ?? 0),
        job_count: countBucket(graphNodes.filter((n) => n.nodeType === "job").length),
        pipeline_count: countBucket(graphNodes.filter((n) => n.resourceGroup === "pipelines").length),
        task_count: countBucket(graphNodes.filter((n) => n.nodeType === "task").length),
        task_kinds: taskKinds(graphNodes),
        issue_count: countBucket(inspection.inspectorIssues?.length ?? 0),
      });
      logBundleResourceTypes(graphNodes);

      panelNavigation.remember(inspection);
      const bundleMessageData = bundleMessageDataFromInspection(
        bundleDir,
        inspection,
        requestedTarget,
        { ...options, initialResource, preserveView: options?.trigger === "target_switch" },
      );
      if (!bundleMessageData) return;

      // Ticks the Get Started steps (#982), however the graph was opened.
      void vscode.commands.executeCommand("setContext", "databricksBundleInspector.graphOpened", true);
      if (requestedTarget && !showsPreview) {
        void vscode.commands.executeCommand("setContext", "databricksBundleInspector.targetChecked", true);
      }

      // Create or show webview panel
      const shown = livePanel();
      if (shown) {
        shown.reveal(vscode.ViewColumn.One);
        postBundleData(bundleMessageData);
      } else {
        const created = vscode.window.createWebviewPanel(
          "bundleInspector",
          "Databricks Bundle Inspector",
          vscode.ViewColumn.One,
          {
            enableScripts: true,
            localResourceRoots: [
              getWebviewPaths(extensionContext.extensionUri).webviewRoot,
            ],
            retainContextWhenHidden: true,
          },
        );
        activePanel = created;
        // Before anything awaits: a panel closed while its HTML loads must not stay active.
        // Only this panel's own close clears it, not an older panel's late one.
        created.onDidDispose(() => {
          if (activePanel === created) activePanel = undefined;
          // The SQL hover goes back to values outside any target.
          if (activePanel === undefined) sqlPreviewIndex.setPicked("", undefined);
          // A target picked in a closed graph no longer applies to its bundle's row.
          refreshSidebar?.();
        });

        created.webview.onDidReceiveMessage((message: unknown) => {
          routeWebviewMessage(message, {
            webviewReady: () => {
              sendDisplayedBundleData(created);
              if (showsYearEndThanks(extensionContext.globalState.get(THANKS_CLOSED_KEY) === true, new Date())) {
                void send(created.webview, { type: "showThanks" });
              }
            },
            selectTarget: (m) => void selectTarget(m.target ?? undefined),
            chooseProfile: (message) => void chooseProfileFromGraph(message.profile),
            // The sign-in banner. The target is the one the banner names, checked against the flow.
            openSignInTerminal: (m) => {
              if (panelNavigation.current.bundleRoot) void signInFlow.openTerminal(panelNavigation.current.bundleRoot, m.target, "graph");
            },
            checkTargetAgain: (m) => {
              if (panelNavigation.current.bundleRoot) void checkTargetAgain(panelNavigation.current.bundleRoot, m.target);
            },
            openSignInGuide: () => {
              void vscode.env.openExternal(vscode.Uri.parse(`${usageDocsUrl(extensionVersion)}#signing-in-for-a-target`));
            },
            openFile: (m) => {
              const file = openFileFromPanel(m, panelNavigation.current.bundleRoot);
              if (file === undefined) return;
              telemetry?.logUsage("file_opened", {
                file_kind: fileKind(file),
                ...(m.resourceType !== undefined ? { resource_type: telemetryResourceType(m.resourceType) } : {}),
              });
            },
            copyReviewReport: (m) => {
              telemetry?.logUsage("review_summary_copied", { format: "report" });
              void reviewReportFor(m.jobKey).then((markdown) =>
                markdown === undefined
                  ? vscode.window.showWarningMessage("Could not copy the review report: the graph has no checked bundle yet.")
                  : vscode.env.clipboard.writeText(markdown).then(
                      () => vscode.window.showInformationMessage("Bundle review report copied as Markdown. Paste it into GitHub or GitLab to see the tables and diagram."),
                      (error: unknown) =>
                        vscode.window.showWarningMessage(
                          `Could not copy the review report: ${error instanceof Error ? error.message : String(error)}`,
                        ),
                    ),
              ).catch((error: unknown) => {
                // Building the report failed: say so rather than copy nothing.
                console.warn("[BundleInspector] review report failed:", error);
                void vscode.window.showWarningMessage(
                  `Could not build the review report: ${error instanceof Error ? error.message : String(error)}`,
                );
              });

            },
            copyReviewSummary: (m) => {
              telemetry?.logUsage("review_summary_copied", { format: "summary" });
              void vscode.env.clipboard
                .writeText(m.markdown)
                .then(
                  () =>
                    vscode.window.showInformationMessage(
                      "Bundle review summary copied as Markdown.",
                    ),
                  (error: unknown) =>
                    vscode.window.showWarningMessage(
                      `Could not copy bundle review summary: ${
                        error instanceof Error ? error.message : String(error)
                      }`,
                    ),
                );

            },
            contextMenuSelection: (m) => {
              contextMenuSelection = m.text;
            },
            closeThanks: () => void extensionContext.globalState.update(THANKS_CLOSED_KEY, true),
            telemetry: (m) => {
              const parsed = parseWebviewTelemetryMessage(m);
              if (parsed) telemetry?.logUsage(parsed.event, parsed.properties);
            },
          });
        });

        // Kept even if the panel closes while its page loads (a quick close, or a close
        // still under way from before): the next panel then gets it on "webviewReady".
        displayedInspection.publish(withLatestSignIn(bundleMessageData), new Date());
        try {
          created.webview.html = await getWebviewContent(
            created.webview,
            extensionContext.extensionUri,
          );
        } catch (error) {
          if (livePanel() !== created) return;
          throw error;
        }
        // Closed while loading: nothing to show it in.
        if (!isCurrent() || livePanel() !== created) return;

        sendDisplayedBundleData(created);
      }
    } catch (error) {
      if (!isCurrent()) return;
      logInspect("exception");
      vscode.window.showErrorMessage(
        `Error: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      closeListener?.dispose();
    }
  }

  /** The sign-in banner's Check again: the banner says "Checking" until the check ends. */
  async function checkTargetAgain(root: string, target: string): Promise<void> {
    signInFlow.markChecking(root, target);
    await inspectBundle(target, { trigger: "sign_in_retry" }, root);
  }

  /** A target picked in the graph's dropdown, or the structural preview for `undefined`. */
  async function selectTarget(target: string | undefined): Promise<void> {
    const bundleDirForPanel = panelNavigation.current.bundleRoot;
    if (!bundleDirForPanel) return;
    await inspectBundle(target, { trigger: "target_switch" }, bundleDirForPanel);
  }

  /** The graph's "Choose profile" button: pick one of the matching profiles, then check the target again. */
  async function chooseProfileFromGraph(profile?: string): Promise<void> {
    const match = displayedInspection.current?.data.profileChoice;
    if (profile !== undefined) {
      // A "Use <profile>" button (#983): only a name the banner on screen offers is saved.
      if (!match?.names.includes(profile)) return;
      if (getConfiguredProfile(getConfiguration()) !== profile) {
        await getConfiguration().update("profile", profile, vscode.ConfigurationTarget.Global);
      }
      await selectTarget(panelNavigation.current.requestedTarget);
      return;
    }
    if (await chooseProfile(match ?? undefined)) await selectTarget(panelNavigation.current.requestedTarget);
  }

  // Only when VS Code runs the e2e tests (--extensionTestsPath), never for users: the
  // tests cannot click in the graph, so they pick a target the way its dropdown does and
  // read what the graph was last sent.
  if (extensionContext.extensionMode === vscode.ExtensionMode.Test) {
    extensionContext.subscriptions.push(
      vscode.commands.registerCommand(
        "databricksBundleInspector.test.selectTarget",
        async (target?: string) => {
          await selectTarget(target);
          await signInFlow.planned();
          return displayedInspection.current?.data;
        },
      ),
      // The sign-in banner of the bundle in the graph, and its Check again as the graph sends it.
      // Both wait for the banner's plan: the Databricks CLI lists the profiles after the check (#1060).
      vscode.commands.registerCommand("databricksBundleInspector.test.signIn", async () => {
        await signInFlow.planned();
        return panelNavigation.current.bundleRoot ? (signInFlow.bannerOf(panelNavigation.current.bundleRoot) ?? null) : null;
      }),
      vscode.commands.registerCommand("databricksBundleInspector.test.checkTargetAgain", async (target: string) => {
        if (panelNavigation.current.bundleRoot) await checkTargetAgain(panelNavigation.current.bundleRoot, target);
        await signInFlow.planned();
        return displayedInspection.current?.data;
      }),
      vscode.commands.registerCommand(
        "databricksBundleInspector.test.graphData",
        () => displayedInspection.current?.data,
      ),
      // Metadata from the same snapshot as graphData, for pending/failed navigation races.
      vscode.commands.registerCommand("databricksBundleInspector.test.displayedInspection", () => {
        const shown = displayedInspection.current;
        return shown ? { bundleRoot: shown.data.bundleRoot, checkedAt: shown.checkedAt.toISOString() } : undefined;
      }),
      // What the Bundle Changes tab was last sent (#1145).
      vscode.commands.registerCommand("databricksBundleInspector.test.changesMessage", () => changesPanel.lastSent),
      // What the sidebar shows: its rows' text, as the views are built from it.
      vscode.commands.registerCommand("databricksBundleInspector.test.telemetryEvents", () => [...loggedEvents]),
      vscode.commands.registerCommand("databricksBundleInspector.test.sidebar", () => {
        const bundles = sidebarBundles();
        return {
          message: bundlesMessage(bundles),
          bundles: bundles.map((bundle) => ({
            root: bundle.root,
            ...bundleRow(bundle),
            graph: graphRow(bundle),
            changes: changesRow(branchStarts.known(bundle.root) ?? {}),
            problems: problemsRow(bundle),
            notChecked: notCheckedRow(bundle),
            targets: targetsRow(bundle),
          })),
          settings: { cli: cliRow(sidebarCli), profile: profileRow(getConfiguredProfile(getConfiguration())) },
        };
      }),
      vscode.commands.registerCommand("databricksBundleInspector.test.statusBar", () => ({
        view: shownStatusBar,
        folderCount: folderProblemCount(foundBundles, diagnosticCollection),
        checksPending: checksRunning > 0 || refreshScheduler.hasPending || refreshQueue.hasPending,
      })),
      vscode.commands.registerCommand(
        "databricksBundleInspector.test.chooseProfileFromGraph",
        async (profile?: string) => {
          await chooseProfileFromGraph(profile);
          return displayedInspection.current?.data;
        },
      ),
    );
  }

  extensionContext.subscriptions.push(
    vscode.commands.registerCommand("databricksBundleInspector.chooseProfile", async (origin?: unknown) => {
      if (origin === SIDEBAR_ORIGIN) logSidebarAction("choose_profile");
      // A graph showing a real target checks it again with the new profile.
      if ((await chooseProfile()) && livePanel() && panelNavigation.current.requestedTarget) {
        await selectTarget(panelNavigation.current.requestedTarget);
      }
    }),
    // The graph's own Copy menu item. VS Code's built-in one copies nothing when its
    // native menu takes focus from the webview (microsoft/vscode#141080).
    vscode.commands.registerCommand("databricksBundleInspector.copySelection", async () => {
      if (contextMenuSelection) await vscode.env.clipboard.writeText(contextMenuSelection);
    }),
  );

  // The sidebar: every bundle found, what the graph checks each against, and the CLI and
  // profile the checks use. Rows are things; their actions are icons (see package.json).
  function bundleFilePath(root: string): string {
    const yml = path.join(root, "databricks.yml");
    return existsSync(yml) ? yml : path.join(root, "databricks.yaml");
  }
  function sidebarBundles(): SidebarBundle[] {
    // A target only applies to the row of the bundle the graph shows.
    const shownRoot = displayedInspection.current?.data.bundleRoot;
    const graphBundle = livePanel() !== undefined && shownRoot === panelNavigation.current.bundleRoot ? shownRoot : undefined;
    const places = [...foundBundles].map((root) => ({
      root,
      name: path.basename(root),
      displayPath: vscode.workspace.asRelativePath(bundleFilePath(root), true),
    }));
    const hints = pathHints(places);
    return places.map(({ root, name, displayPath }) => {
      const check = bundleChecks.get(root);
      const target = graphBundle === root ? panelNavigation.current.requestedTarget : undefined;
      const pathHint = hints.get(root);
      return {
        root,
        name,
        displayPath,
        ...(pathHint ? { pathHint } : {}),
        state: check?.state,
        count: bundleProblemCount(root),
        contents: check?.contents,
        cliIssue: check?.cliIssue,
        checking: refreshQueue.isChecking(root),
        targets: check?.targets ?? [],
        ...(target
          ? { graphTarget: { target, fellBack: panelNavigation.current.fallback !== undefined, signIn: signInFlow.bannerOf(root) } }
          : {}),
      };
    });
  }
  const bundlesTree = new BundlesTreeProvider(sidebarBundles, {
    light: vscode.Uri.joinPath(extensionContext.extensionUri, "resources", "inspect-light.svg"),
    dark: vscode.Uri.joinPath(extensionContext.extensionUri, "resources", "inspect-dark.svg"),
  }, (root) => branchStarts.known(root));
  const settingsTree = new SettingsTreeProvider(() => ({
    cli: sidebarCli,
    profile: getConfiguredProfile(getConfiguration()),
  }));
  const bundlesView = vscode.window.createTreeView(BUNDLES_VIEW, { treeDataProvider: bundlesTree });
  const settingsView = vscode.window.createTreeView(SETTINGS_VIEW, { treeDataProvider: settingsTree });

  // Once per window, the first time either view shows. Showing within a few seconds of
  // the start, it was most likely left open and reopened by VS Code, not opened by hand.
  let sidebarShown = false;
  const noteSidebarShown = (visible: boolean) => {
    if (!visible || sidebarShown) return;
    sidebarShown = true;
    telemetry?.logUsage("sidebar_opened", { at_start: Date.now() - activatedAt < SIDEBAR_AT_START_MS });
  };
  noteSidebarShown(bundlesView.visible || settingsView.visible);

  // One at a time, as on open, so many bundles never start many CLI runs at once.
  /**
   * Searches the open folders again first: on Linux, VS Code can miss a bundle file written
   * the instant its folder was made (`cp -r`), and then only this finds it.
   */
  async function checkAllBundles(): Promise<void> {
    const roots = await findBundleRoots(vscode.workspace.workspaceFolders ?? []);
    const added = roots.filter((root) => !foundBundles.has(root));
    for (const root of added) foundBundles.add(root);
    if (added.length > 0) renderStatusBar();
    for (const root of [...foundBundles]) await refreshBundle(root, checkAgainFlags);
  }
  refreshSidebar = () => {
    bundlesTree.refresh();
    settingsTree.refresh();
    // An empty message shows nothing above the rows.
    bundlesView.message = bundlesMessage(sidebarBundles()) ?? "";
  };

  /** Selects the open file's bundle, as the Explorer selects the open file. Never takes focus. */
  function revealOpenFileBundle(): void {
    if (!bundlesView.visible) return;
    const editor = vscode.window.activeTextEditor;
    const root =
      bundleOfEditor(editor) ?? bundleForFile([...foundBundles], editor?.document.uri.fsPath, path.sep);
    if (!root || !foundBundles.has(root)) return;
    bundlesView.reveal(bundlesTree.element("bundle", root), { select: true, focus: false }).then(
      undefined,
      (error: unknown) => console.warn("[BundleInspector] revealing the bundle in the sidebar failed:", error),
    );
  }

  /** Opens where a target is defined: the bundle file, or a file its `include` loads. */
  async function openTarget(root: string, target: string): Promise<void> {
    const files = [bundleFilePath(root), ...(bundleLoadedFiles().get(root) ?? [])];
    for (const file of files) {
      // An open file as the editor has it, unsaved edits included, so the line is the one shown.
      const open = vscode.workspace.textDocuments.find((document) => document.uri.fsPath === file);
      let text: string;
      try {
        text = open ? open.getText() : readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const line = targetLine(text, target);
      if (line === undefined) continue;
      const position = new vscode.Position(line, 0);
      await vscode.window.showTextDocument(vscode.Uri.file(file), { selection: new vscode.Range(position, position) });
      return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(bundleFilePath(root)));
  }

  /**
   * The sidebar's Graph row. A graph already open on this bundle comes to the front as it
   * is, with the target it shows, as the row says; otherwise it opens on the structural preview.
   */
  /** The graph of a bundle, from the sidebar. */
  async function openGraph(root: string): Promise<void> {
    const panel = livePanel();
    // Only a graph that shows this bundle: a failed check of it leaves the one before on screen.
    if (panel && displayedInspection.current?.data.bundleRoot === root && panelNavigation.current.bundleRoot === root) {
      panel.reveal();
      return;
    }
    await inspectBundle(undefined, { trigger: "sidebar" }, root);
  }

  /** Opens a problem where it is, with its explanation below the line, as F8 does. */
  async function openProblem(problem: BundleProblem): Promise<void> {
    const start = problem.range.start;
    await vscode.window.showTextDocument(problem.uri, { selection: new vscode.Range(start, start) });
    // From a cursor on the problem, VS Code's own "next problem" opens that one.
    await vscode.commands.executeCommand("editor.action.marker.next");
  }

  /**
   * The Problems row: one problem opens where it is. Several, often in several files, are
   * listed first, by file, so the count matches what can be picked; moving through the
   * list shows each one in the editor. Problems with no line in a file are in the graph.
   */
  async function openBundleProblems(root: string): Promise<void> {
    const problems = bundleProblems(root);
    // A bundle with nothing worse than notes lists its notes (#957).
    const notesOnly = problems.inFiles.length === 0 && problems.graphOnly === 0;
    const { inFiles, graphOnly } = notesOnly ? bundleProblems(root, "notes") : problems;
    const word = notesOnly ? "note" : "problem";
    if (inFiles.length === 1 && graphOnly === 0) return openProblem(inFiles[0]!);
    if (inFiles.length === 0) {
      if (graphOnly > 0) await openGraph(root);
      return;
    }
    type Item = vscode.QuickPickItem & { problem?: BundleProblem; graph?: true };
    const items: Item[] = [];
    // Headings name the file only, so the messages keep their room; two files with the
    // same name get their folder too.
    const files = [...new Set(inFiles.map((problem) => problem.uri.fsPath))];
    const sameName = (file: string) => files.filter((other) => path.basename(other) === path.basename(file)).length > 1;
    let file: string | undefined;
    for (const problem of inFiles) {
      if (problem.uri.fsPath !== file) {
        file = problem.uri.fsPath;
        const name = path.basename(file);
        items.push({
          label: sameName(file) ? `${name} (${path.basename(path.dirname(file))})` : name,
          kind: vscode.QuickPickItemKind.Separator,
        });
      }
      // The task first: several tasks often share one message, such as the same missing file.
      const icon = problem.severity === vscode.DiagnosticSeverity.Error ? "$(error)" : notesOnly ? "$(info)" : "$(warning)";
      items.push({
        label: `${icon} ${problem.owner ? `${problem.owner} · ` : ""}${problem.message}`,
        description: `Ln ${problem.range.start.line + 1}`,
        problem,
      });
    }
    if (graphOnly > 0) {
      items.push(
        { label: "Only in the graph", kind: vscode.QuickPickItemKind.Separator },
        {
          label: `$(type-hierarchy) ${graphOnly === 1 ? `1 ${word} has` : `${graphOnly} ${word}s have`} no line in a file`,
          description: "opens the graph",
          graph: true,
        },
      );
    }
    const total = inFiles.length + graphOnly;
    const picked = await vscode.window.showQuickPick(items, {
      title: `${path.basename(root)}: ${total} ${word}s · structural preview`,
      placeHolder: `Go to a ${word}…`,
      matchOnDescription: true,
      onDidSelectItem: (item) => {
        const problem = (item as Item).problem;
        if (!problem) return;
        const start = problem.range.start;
        void vscode.window.showTextDocument(problem.uri, {
          preview: true,
          preserveFocus: true,
          selection: new vscode.Range(start, start),
        });
      },
    });
    if (picked?.problem) {
      logSidebarAction("pick_problem");
      await openProblem(picked.problem);
    }
    else if (picked?.graph) await openGraph(root);
  }

  /** Checks every bundle again, after the CLI changed. */
  function recheckAllBundles(): Promise<void> {
    for (const root of foundBundles) scheduleRefresh(root, "config");
    return Promise.resolve();
  }

  /**
   * The Settings CLI row: every Databricks CLI found, with its version and where it is from,
   * the one in use ticked. Picking one saves it to the cliPath setting.
   */
  async function chooseCli(): Promise<void> {
    const candidates = await cliCandidateList(true);
    const checked = await Promise.all(
      candidates.map(async (candidate) => {
        const result = await verifyCliPath(candidate.path);
        return { ...candidate, isDatabricksCli: result.ok, slow: !result.ok && result.timedOut === true, version: result.ok ? result.versionOutput : undefined };
      }),
    );
    const inUse = sidebarCli?.ok ? sidebarCli.path : undefined;
    const choices = cliChoices(checked, inUse);
    type Item = vscode.QuickPickItem & { path?: string; action?: "browse" | "clear" | "install" | "typed" };
    const items: Item[] = [
      ...choices.map((choice) => ({
        label: choice.inUse ? `$(check) ${choice.label}` : choice.label,
        description: choice.description,
        detail: choice.path,
        path: choice.path,
      })),
      { label: "", kind: vscode.QuickPickItemKind.Separator },
      { label: "$(folder-opened) Browse for the Databricks CLI…", description: "saves to the cliPath setting", action: "browse" },
      ...(currentConfiguredCliPath()
        ? [{ label: "$(discard) Use the one on PATH", description: "clears the cliPath setting", action: "clear" as const }]
        : []),
      ...(choices.length === 0
        ? [{ label: "$(link-external) Open the Databricks CLI Install Guide", action: "install" as const }]
        : []),
    ];
    const picker = vscode.window.createQuickPick<Item>();
    picker.title = "Choose the Databricks CLI";
    picker.placeholder =
      choices.length > 0
        ? "Pick a CLI, type its full path, or browse for one"
        : "No Databricks CLI found. Type its full path, browse for one, or install it";
    picker.matchOnDetail = true;
    picker.items = items;
    // A full path typed in becomes the first row, so Enter uses it.
    picker.onDidChangeValue((value) => {
      const typed = typedCliPath(value, process.platform, os.homedir());
      picker.items = typed
        ? [{ label: `$(file) Use ${typed}`, description: "saves to the cliPath setting", path: typed, action: "typed", alwaysShow: true }, ...items]
        : items;
    });
    const picked = await new Promise<Item | undefined>((resolve) => {
      picker.onDidAccept(() => {
        resolve(picker.selectedItems[0]);
        picker.hide();
      });
      picker.onDidHide(() => resolve(undefined));
      picker.show();
    });
    picker.dispose();
    if (!picked) return;
    if (picked.action === "browse") return locateCli(recheckAllBundles);
    if (picked.action === "typed" && picked.path) return useCliFile(picked.path, recheckAllBundles);
    if (picked.action === "install") {
      void vscode.env.openExternal(vscode.Uri.parse(databricksCliInstallUrl(process.platform)));
      return;
    }
    if (picked.action === "clear") {
      await getConfiguration().update("cliPath", undefined, vscode.ConfigurationTarget.Global);
    } else if (picked.path && picked.path !== inUse) {
      await getConfiguration().update("cliPath", picked.path, vscode.ConfigurationTarget.Global);
    } else {
      return;
    }
    invalidateDatabricksCliCache();
    await recheckAllBundles();
  }

  const checkAgainFlags = { config: true, saved: false, bundleFileSaved: false };
  extensionContext.subscriptions.push(
    bundlesTree,
    settingsTree,
    bundlesView,
    settingsView,
    vscode.window.onDidChangeActiveTextEditor(() => revealOpenFileBundle()),
    bundlesView.onDidChangeVisibility((event) => {
      if (event.visible) revealOpenFileBundle();
    }),
    bundlesView.onDidChangeVisibility((event) => noteSidebarShown(event.visible)),
    settingsView.onDidChangeVisibility((event) => noteSidebarShown(event.visible)),
    vscode.commands.registerCommand("databricksBundleInspector.sidebar.inspect", (element?: BundlesElement) => {
      if (!element) return undefined;
      logSidebarAction("open_graph");
      return openGraph(element.root);
    }),
    vscode.commands.registerCommand(CHANGES_COMMAND, (element?: BundlesElement) => element && changesPanel.open(element.root)),
    vscode.commands.registerCommand(COMPARE_WITH_COMMAND, (element?: BundlesElement) => element && changesPanel.pickBranch(element.root)),
    vscode.commands.registerCommand("databricksBundleInspector.openChanges", () => openChanges()),
    vscode.commands.registerCommand("databricksBundleInspector.sidebar.checkAgain", (element?: BundlesElement) => {
      if (!element) return undefined;
      logSidebarAction("check_again");
      return refreshBundle(element.root, checkAgainFlags);
    }),
    vscode.commands.registerCommand("databricksBundleInspector.checkAllBundles", () => checkAllBundles()),
    // The same, from the button at the top of the sidebar.
    vscode.commands.registerCommand("databricksBundleInspector.sidebar.checkAll", () => {
      logSidebarAction("check_all");
      return checkAllBundles();
    }),
    vscode.commands.registerCommand(OPEN_TARGET_COMMAND, (root: string, target: string) => {
      logSidebarAction("open_target");
      return openTarget(root, target);
    }),
    vscode.commands.registerCommand(SIGN_IN_COMMAND, (element?: BundlesElement) => {
      const target = element ? sidebarBundles().find((bundle) => bundle.root === element.root)?.graphTarget?.target : undefined;
      if (!element || !target) return undefined;
      logSidebarAction("open_sign_in_terminal");
      return signInFlow.openTerminal(element.root, target, "sidebar");
    }),
    vscode.commands.registerCommand(OPEN_PROBLEMS_COMMAND, (element?: BundlesElement) => {
      if (!element) return undefined;
      logSidebarAction("open_problems");
      return openBundleProblems(element.root);
    }),
    vscode.commands.registerCommand(OPEN_NOT_CHECKED_COMMAND, (element?: BundlesElement) => {
      if (!element) return undefined;
      return inspectBundle(undefined, { focusIssues: "notChecked", trigger: "sidebar" }, element.root);
    }),
    vscode.commands.registerCommand("databricksBundleInspector.openGuide", () =>
      vscode.env.openExternal(vscode.Uri.parse(usageDocsUrl(extensionVersion))),
    ),
    vscode.commands.registerCommand("databricksBundleInspector.reportIssue", () =>
      vscode.env.openExternal(vscode.Uri.parse(NEW_ISSUE_URL)),
    ),
    vscode.commands.registerCommand("databricksBundleInspector.locateCli", () =>
      // locateCli re-checks every bundle that waited for the CLI, except the graph's,
      // which is the one it hands back here.
      locateCli(async () => {
        if (panelNavigation.current.bundleRoot && bundleChecks.get(panelNavigation.current.bundleRoot)?.state === "cli_missing") {
          scheduleRefresh(panelNavigation.current.bundleRoot, "config");
        }
      }),
    ),
    vscode.commands.registerCommand("databricksBundleInspector.openCliInstallGuide", () =>
      vscode.env.openExternal(vscode.Uri.parse(databricksCliInstallUrl(process.platform))),
    ),
    vscode.commands.registerCommand(CHOOSE_CLI_COMMAND, (origin?: unknown) => {
      if (origin === SIDEBAR_ORIGIN) logSidebarAction("choose_cli");
      return chooseCli();
    }),
    vscode.commands.registerCommand("databricksBundleInspector.sidebar.openBundleFile", (element?: BundlesElement) => {
      if (!element) return undefined;
      logSidebarAction("open_bundle_file");
      return vscode.window.showTextDocument(vscode.Uri.file(bundleFilePath(element.root)));
    }),
  );
  refreshSidebar();
  void updateSidebarCli();

  const disposable = vscode.commands.registerCommand(
    "databricksBundleInspector.inspectBundle",
    () => inspectBundle(),
  );
  const openIssuesDisposable = vscode.commands.registerCommand(
    "databricksBundleInspector.openBundleIssues",
    () => inspectBundle(undefined, { focusIssues: true, trigger: "issues_command" }),
  );
  // A click on the status bar item. Inspect does the rest: it opens the graph with the
  // issues, or says what is wrong (for a missing CLI, with the install guide button).
  // With several bundles in the folder it first asks which one, the one in view on top.
  const sqlPreviewProvider = new SqlPreviewContentProvider(sqlPreviewIndex);
  extensionContext.subscriptions.push(
    sqlPreviewProvider,
    vscode.languages.registerHoverProvider([{ scheme: "file", pattern: "**/*.sql" }, { scheme: "file", language: "sql" }], new SqlPreviewHoverProvider(sqlPreviewIndex)),
    vscode.workspace.registerTextDocumentContentProvider(SQL_PREVIEW_SCHEME, sqlPreviewProvider),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.scheme === "file" && event.document.fileName.toLowerCase().endsWith(".sql")) {
        sqlPreviewProvider.refresh(event.document.fileName);
      }
    }),
    vscode.commands.registerCommand(SQL_PREVIEW_COMMAND, (uri?: unknown) => openSqlPreview(sqlPreviewIndex, uri)),
    vscode.languages.registerCodeActionsProvider(
      // Code files get only the entry that ignores a line's warnings (issue 760).
      [{ scheme: "file", language: "yaml" }, { scheme: "file", pattern: "**/*.{py,sql}" }],
      new InspectorQuickFixProvider(),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
    // Runs after a quick fix is applied: counts which kind of fix, never the values.
    vscode.commands.registerCommand(QUICK_FIX_APPLIED_COMMAND, (kind: unknown) => {
      if (typeof kind === "string" && QUICK_FIX_KINDS.includes(kind)) {
        telemetry?.logUsage("quick_fix_applied", { kind });
      }
    }),
  );

  /** From the Command Palette: the open file's bundle, or the one picked when that isn't clear. */
  async function openChanges(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const root =
      bundleOfEditor(editor) ??
      bundleForFile([...foundBundles], editor?.document.uri.fsPath, path.sep) ??
      (foundBundles.size > 1 ? await pickFoundBundle(statusBarBundle(), "Which bundle's changes do you want to see?") : [...foundBundles][0]);
    if (root) await changesPanel.open(root);
    else if (foundBundles.size === 0) vscode.window.showInformationMessage("Open the folder that holds your databricks.yml, then use Open Bundle Changes.");
  }

  /** Asks which of the found bundles to open; undefined when the pick is closed. */
  async function pickFoundBundle(preferred: string | undefined, question = "Which bundle do you want to open in the graph?"): Promise<string | undefined> {
    const picked = await vscode.window.showQuickPick(
      orderForPicking([...foundBundles], preferred).map((root) => {
        const check = bundleChecks.get(root);
        return {
          label: path.basename(root),
          description: vscode.workspace.asRelativePath(root, true),
          detail: bundleSummary(check?.state, bundleProblemCount(root), check?.cliIssue),
          root,
        };
      }),
      {
        title: "Databricks Bundle Inspector",
        placeHolder: question,
        matchOnDescription: true,
      },
    );
    return picked?.root;
  }

  const statusBarDisposable = vscode.commands.registerCommand(STATUS_BAR_COMMAND, async () => {
    let bundleRoot = statusBarBundle();
    if (foundBundles.size > 1) {
      bundleRoot = await pickFoundBundle(bundleRoot);
      if (!bundleRoot) return;
    }
    // With nothing found and something a target would check, the item says so: open that list (#979).
    const list = statusBarList(bundleRoot ? bundleProblemCount(bundleRoot) : undefined);
    await inspectBundle(undefined, { focusIssues: list === "notChecked" ? "notChecked" : true, trigger: "status_bar" }, bundleRoot);
  });
  extensionContext.subscriptions.push(
    disposable,
    openIssuesDisposable,
    statusBarDisposable,
  );

  // A day the extension checked bundles is reported on the next day it starts, even before a check.
  if (telemetry?.isEnabled()) {
    const event = progress.rollOverDay();
    if (event) telemetry.logUsage("bundle_progress", event);
  } else {
    progress.clear();
  }
  void checkBundlesIn(vscode.workspace.workspaceFolders ?? []).then((check) =>
    telemetry?.logUsage("extension_activated", {
      bundle_count: countBucket(check.bundleCount),
      bundle_at_root: check.bundleAtRoot,
      ...(check.cliFound === undefined ? {} : { cli_found: check.cliFound }),
      ...(check.cliVersion ? { cli_version: check.cliVersion } : {}),
      ...(check.issueCount === undefined ? {} : { issue_count: countBucket(check.issueCount) }),
    }),
  );
}

export function deactivate(): Promise<void> | undefined {
  const pending = telemetry?.shutdown();
  telemetry = undefined;
  return pending;
}
