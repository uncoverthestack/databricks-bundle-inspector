/**
 * Unified per-extension bundle session state (#652): composes structural check records,
 * panel navigation/inspection state, and request-ownership guards into one object with
 * no VS Code dependency so lifecycle transitions can be tested directly.
 */
import { BundleChecks } from "./bundleCheckState.js";
import { PanelInspectionState } from "./panelInspectionState.js";
import { PanelNavigationState } from "./panelNavigationState.js";
import { BundleRequestOwners, RequestOwner } from "./requestOwnership.js";

export class BundleSession {
  readonly checks = new BundleChecks();
  readonly panelInspection = new PanelInspectionState();
  readonly panelNavigation = new PanelNavigationState();
  readonly panelRequests = new RequestOwner();
  readonly diagnosticRequests = new BundleRequestOwners();

  /**
   * Forget a removed bundle across check records and in-flight diagnostic requests,
   * preventing stale completions from reviving it.
   */
  forgetBundle(bundleRoot: string): void {
    this.diagnosticRequests.forget(bundleRoot);
    this.checks.forget(bundleRoot);
  }
}
