/** Structural check results only: panel targets, scheduling and diagnostics stay with their owners. */
import type { BundleResult } from "../bundle/validateBundle.js";
import { bundleContents, checkStateOf, type BundleCheckState, type BundleContents, type CliIssue } from "./statusBar.js";

export interface BundleCheckRecord {
  readonly state: BundleCheckState;
  /** Failed checks keep the last successfully discovered targets. */
  readonly targets: readonly string[];
  readonly contents: BundleContents | undefined;
  readonly cliIssue: CliIssue | undefined;
}

/** Owns each bundle's complete structural check record, independently of other bundles. */
export class BundleChecks {
  private readonly records = new Map<string, BundleCheckRecord>();
  // Keep lifetime counters after removal: an in-flight result must not revive a forgotten
  // bundle, including one re-added at the same path. These are not visible check records.
  // Diagnostic request ownership still decides which check wins within one lifetime.
  private readonly generations = new Map<string, number>();

  get(bundleRoot: string): BundleCheckRecord | undefined {
    return this.records.get(bundleRoot);
  }

  entries(): IterableIterator<[string, BundleCheckRecord]> {
    return this.records.entries();
  }

  /** Capture before starting work, including time spent waiting for a check slot. */
  generationOf(bundleRoot: string): number {
    return this.generations.get(bundleRoot) ?? 0;
  }

  /** Publish all fields together, unless the bundle was removed after the work started. */
  record(
    bundleRoot: string,
    result: BundleResult,
    graph: Parameters<typeof bundleContents>[0] | undefined,
    generation: number,
  ): boolean {
    if (this.generationOf(bundleRoot) !== generation) return false;
    const previous = this.records.get(bundleRoot);
    this.records.set(bundleRoot, {
      state: checkStateOf(result),
      targets: result.ok ? [...(result.targetOptions ?? [])] : previous?.targets ?? [],
      contents: result.ok && graph ? bundleContents(graph) : undefined,
      cliIssue: !result.ok && result.error.cliProblem
        ? {
            problem: result.error.cliProblem,
            ...(result.error.cliVersionOutput !== undefined ? { versionOutput: result.error.cliVersionOutput } : {}),
          }
        : undefined,
    });
    return true;
  }

  forget(bundleRoot: string): void {
    this.generations.set(bundleRoot, this.generationOf(bundleRoot) + 1);
    this.records.delete(bundleRoot);
  }
}
