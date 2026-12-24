/**
 * What the extension knows about each bundle (#652): that it was found, its last check, the
 * files it watches, and what the panel asked for and shows. No VS Code dependency, so what happens when a
 * bundle comes, changes or goes can be tested directly.
 */
import path from "path";
import { bundleThatLoaded } from "../bundle/resourceFiles.js";
import { BundleChecks } from "./bundleCheckState.js";
import { BundleWatches, type WatchFiles } from "./bundleWatches.js";
import { PanelInspectionState } from "./panelInspectionState.js";
import { PanelNavigationState } from "./panelNavigationState.js";
import { RequestOwner } from "./requestOwnership.js";
import { bundleForFile } from "./statusBar.js";

export class BundleSession {
  /** Every bundle found in the open folders, checked or not, in the order found. */
  readonly found = new Set<string>();
  private lastInView: string | undefined;
  readonly checks = new BundleChecks();
  readonly panelInspection = new PanelInspectionState();
  readonly panelNavigation = new PanelNavigationState();
  readonly panelRequests = new RequestOwner();
  readonly watches: BundleWatches;

  constructor(watchFiles: WatchFiles) {
    this.watches = new BundleWatches(watchFiles);
  }

  /** Forgets a removed bundle, so neither a check still running nor a saved file brings it back. */
  forgetBundle(bundleRoot: string): void {
    this.found.delete(bundleRoot);
    if (this.lastInView === bundleRoot) this.lastInView = undefined;
    this.checks.forget(bundleRoot);
    this.watches.forget(bundleRoot);
  }

  /**
   * The bundle a file belongs to: the deepest one that loaded it, by its last successful check.
   * A bundle with no such check yet (still running, or failed) has no list, so its `include`
   * entries speak for it: else an outer bundle that loads the same file would take it (#1228).
   */
  bundleOfFile(filePath: string, loadedFiles: ReadonlyMap<string, ReadonlySet<string>>): string | undefined {
    const loaded = bundleThatLoaded(filePath, loadedFiles, (root) => this.watches.ignoresCase(root));
    const unchecked = this.watches.bundleIncluding(filePath, (root) => !loadedFiles.has(root));
    return [loaded, unchecked].filter((root) => root !== undefined).sort((a, b) => b.length - a.length)[0];
  }

  /** The user is looking at this bundle: its graph was just opened. */
  lookAt(bundleRoot: string): void {
    this.lastInView = bundleRoot;
  }

  /**
   * The bundle the status bar is about, and a click there opens: the open file's. With no file
   * in front (the graph, Settings), it stays on the bundle it was last about, so it does not
   * jump to another bundle while the user looks at this one's graph.
   */
  bundleInView(openFile: string | undefined): string | undefined {
    const roots = [...this.found];
    const remembered = this.lastInView && this.found.has(this.lastInView) ? this.lastInView : undefined;
    this.lastInView = bundleForFile(roots, openFile, path.sep) ?? remembered ?? roots[0];
    return this.lastInView;
  }

  /** Whether the bundle is still open as it is now, for work that has to wait in between. */
  stillOpen(bundleRoot: string): () => boolean {
    const generation = this.checks.generationOf(bundleRoot);
    return () => this.checks.generationOf(bundleRoot) === generation;
  }
}
