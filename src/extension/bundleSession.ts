/**
 * What the extension knows about each bundle (#652): its last check, the files it watches,
 * and what the panel asked for and shows. No VS Code dependency, so what happens when a
 * bundle comes, changes or goes can be tested directly.
 */
import { BundleChecks } from "./bundleCheckState.js";
import { BundleWatches, type WatchFiles } from "./bundleWatches.js";
import { PanelInspectionState } from "./panelInspectionState.js";
import { PanelNavigationState } from "./panelNavigationState.js";
import { RequestOwner } from "./requestOwnership.js";

export class BundleSession {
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
    this.checks.forget(bundleRoot);
    this.watches.forget(bundleRoot);
  }

  /** Whether the bundle is still open as it is now, for work that has to wait in between. */
  stillOpen(bundleRoot: string): () => boolean {
    const generation = this.checks.generationOf(bundleRoot);
    return () => this.checks.generationOf(bundleRoot) === generation;
  }
}
