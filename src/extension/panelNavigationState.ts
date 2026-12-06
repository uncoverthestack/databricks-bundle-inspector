import type { ParsedBundleConfig } from "../bundle/graph/bundleGraph.js";
import type { TargetFallback } from "../bundle/fallbackReason.js";

export interface PanelNavigation {
  readonly bundleRoot: string | undefined;
  readonly requestedTarget: string | undefined;
  readonly fallback: TargetFallback | undefined;
  readonly targetOptions: readonly string[];
  readonly structuralResolutionBundle: ParsedBundleConfig | undefined;
}

/** Requested navigation, distinct from the last displayed inspection. No VS Code dependency. */
export class PanelNavigationState {
  private state: PanelNavigation = {
    bundleRoot: undefined, requestedTarget: undefined, fallback: undefined,
    targetOptions: [], structuralResolutionBundle: undefined,
  };

  get current(): PanelNavigation {
    return this.state;
  }

  /** Target changes retain context; another bundle starts with none of the previous one's. */
  begin(bundleRoot: string, requestedTarget: string | undefined): void {
    const sameBundle = this.state.bundleRoot === bundleRoot;
    this.state = {
      bundleRoot, requestedTarget, fallback: undefined,
      targetOptions: sameBundle ? this.state.targetOptions : [],
      structuralResolutionBundle: sameBundle ? this.state.structuralResolutionBundle : undefined,
    };
  }

  /** Called only after the extension's request-ownership guard accepts a completion. */
  remember(inspection: {
    result: { ok: boolean };
    targetOptions?: readonly string[] | undefined;
    structuralResolutionBundle?: ParsedBundleConfig | undefined;
  }): void {
    if (!inspection.result.ok) return;
    this.state = {
      ...this.state,
      targetOptions: [...(inspection.targetOptions ?? [])],
      structuralResolutionBundle: inspection.structuralResolutionBundle,
    };
  }

  setFallback(fallback: TargetFallback | undefined): void {
    this.state = { ...this.state, fallback };
  }

  /** A target removed from configuration cannot retain its old fallback banner. */
  clearTarget(): void {
    this.state = { ...this.state, requestedTarget: undefined, fallback: undefined };
  }
}
