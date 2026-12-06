/** Last inspection supplied to the panel, distinct from a request that is still running. */
import type { BundleData, SignInBanner } from "../shared/webviewMessages.js";

export interface DisplayedInspection {
  /** Bundle identity, graph, inspected target and fallback are already part of BundleData. */
  readonly data: BundleData;
  readonly checkedAt: Date;
}

/** Retained for panel readiness/reopening and copied reports; no VS Code dependency. */
export class PanelInspectionState {
  private shown: DisplayedInspection | undefined;

  get current(): DisplayedInspection | undefined {
    return this.shown;
  }

  /** Publish a completed inspection and its time together, including before HTML is ready. */
  publish(data: BundleData, checkedAt: Date): void {
    this.shown = { data, checkedAt };
  }

  /** A banner update is not another check and must not change the inspection's time. */
  updateSignIn(bundleRoot: string, signIn: SignInBanner | null): boolean {
    const shown = this.shown;
    if (!shown || shown.data.bundleRoot !== bundleRoot) return false;
    this.shown = { ...shown, data: { ...shown.data, signIn } };
    return true;
  }
}
