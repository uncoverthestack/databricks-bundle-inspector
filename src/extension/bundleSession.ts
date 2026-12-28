/**
 * What the extension knows about each bundle (#652): that it was found, its last check, the
 * files it watches, and what the panel asked for and shows. No VS Code dependency, so what happens when a
 * bundle comes, changes or goes can be tested directly.
 */
import path from "path";
import { BUNDLES_SHOWN_AT_ONCE } from "../bundle/bundleDiscovery.js";
import { bundleThatLoaded } from "../bundle/resourceFiles.js";
import { BundleChecks } from "./bundleCheckState.js";
import { BundleWatches, type WatchFiles } from "./bundleWatches.js";
import { PanelInspectionState } from "./panelInspectionState.js";
import { PanelNavigationState } from "./panelNavigationState.js";
import { RequestOwner } from "./requestOwnership.js";
import { bundleForFile } from "./statusBar.js";

const isWithin = (root: string, folder: string) =>
  root === folder || root.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);

export class BundleSession {
  /** Every bundle found in the open folders, checked or not, in the order found. */
  readonly found = new Set<string>();
  /** Bundles past the first {@link BUNDLES_SHOWN_AT_ONCE} of a folder, nearest first, until the user asks for more (#1343). */
  private readonly beyondFirst = new Set<string>();
  private lastInView: string | undefined;
  readonly checks = new BundleChecks();
  readonly panelInspection = new PanelInspectionState();
  readonly panelNavigation = new PanelNavigationState();
  readonly panelRequests = new RequestOwner();
  readonly watches: BundleWatches;

  constructor(watchFiles: WatchFiles) {
    this.watches = new BundleWatches(watchFiles);
  }

  /**
   * Takes what a search found in `folders`, nearest first, and returns the bundles to list: the
   * first ones of each folder and those listed already. The rest wait for {@link takeMore}.
   */
  takeFound(searched: readonly string[], folders: readonly string[]): string[] {
    const roots = searched.filter((root) => folders.some((folder) => isWithin(root, folder)));
    this.forgetNotShown(folders);
    const first = new Set(
      folders.flatMap((folder) => roots.filter((root) => isWithin(root, folder)).slice(0, BUNDLES_SHOWN_AT_ONCE)),
    );
    const listed = roots.filter((root) => first.has(root) || this.found.has(root));
    for (const root of listed) this.found.add(root);
    for (const root of roots) if (!this.found.has(root)) this.beyondFirst.add(root);
    return listed;
  }

  /** The bundles found but not listed, nearest first. One the user saved or opened is listed by then. */
  notShown(): string[] {
    return [...this.beyondFirst].filter((root) => !this.found.has(root));
  }

  /** Lists the next bundles, leaving out those deleted since the search. Checks none of them. */
  takeMore(stillThere: (root: string) => boolean): void {
    let added = 0;
    for (const root of this.notShown()) {
      if (added === BUNDLES_SHOWN_AT_ONCE) return;
      this.beyondFirst.delete(root);
      if (!stillThere(root)) continue;
      this.found.add(root);
      added++;
    }
  }

  /** Forgets the bundles not listed in these folders, closed or about to be searched again. */
  forgetNotShown(folders: readonly string[]): void {
    for (const root of [...this.beyondFirst]) {
      if (folders.some((folder) => isWithin(root, folder))) this.beyondFirst.delete(root);
    }
  }

  /** Forgets a removed bundle, so neither a check still running nor a saved file brings it back. */
  forgetBundle(bundleRoot: string): void {
    this.found.delete(bundleRoot);
    this.beyondFirst.delete(bundleRoot);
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
