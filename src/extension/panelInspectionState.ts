/** Last inspection supplied to the panel, distinct from a request that is still running. */
import type { OutOfDateReason } from "../shared/outOfDate.js";
import type { BundleData, SignInBanner } from "../shared/webviewMessages.js";

export interface DisplayedInspection {
  /** Bundle identity, graph, inspected target and fallback are already part of BundleData. */
  readonly data: BundleData;
  readonly checkedAt: Date;
}

/** Retained for panel readiness/reopening and copied reports; no VS Code dependency. */
export class PanelInspectionState {
  private shown: DisplayedInspection | undefined;
  /** The panel's page has not asked for the inspection yet, so it misses anything sent to it. */
  private loading = false;

  get current(): DisplayedInspection | undefined {
    return this.shown;
  }

  /**
   * Publish a completed inspection and its time together, including before HTML is ready.
   * A refresh asks for no view of its own. While the page loads it keeps the one asked for
   * before, which the page has not opened on yet (#1256).
   */
  publish(data: BundleData, checkedAt: Date): void {
    const asked = this.loading && data.preserveView && this.shown?.data.bundleRoot === data.bundleRoot ? this.shown.data : undefined;
    this.shown = {
      data: asked
        ? { ...data, focusIssuesNonce: asked.focusIssuesNonce, focusList: asked.focusList ?? null, initialResource: asked.initialResource }
        : data,
      checkedAt,
    };
  }

  /** A new panel's page starts to load. It gets the published inspection once it is ready. */
  panelLoading(): void {
    this.loading = true;
  }

  /** The page listens now, and has been sent the published inspection. */
  panelReady(): void {
    this.loading = false;
  }

  /**
   * Has a page that is still loading open on its Issues or Not checked list.
   * @returns False when no page is loading: the panel can be told directly.
   */
  openOnList(list: "notChecked" | null, nonce: number): boolean {
    if (!this.loading || !this.shown) return false;
    this.shown = { ...this.shown, data: { ...this.shown.data, focusIssuesNonce: nonce, focusList: list } };
    return true;
  }

  /** A banner update is not another check and must not change the inspection's time. */
  updateSignIn(bundleRoot: string, signIn: SignInBanner | null): boolean {
    const shown = this.shown;
    if (!shown || shown.data.bundleRoot !== bundleRoot) return false;
    this.shown = { ...shown, data: { ...shown.data, signIn } };
    return true;
  }

  /**
   * A newer check of the bundle on screen gave nothing to draw, so what is shown stays and is out
   * of date. The next inspection that is published isn't.
   * @returns False when another bundle is shown, or none.
   */
  markOutOfDate(bundleRoot: string, reason: OutOfDateReason): boolean {
    const shown = this.shown;
    if (!shown || shown.data.bundleRoot !== bundleRoot) return false;
    this.shown = { ...shown, data: { ...shown.data, outOfDate: reason } };
    return true;
  }
}
