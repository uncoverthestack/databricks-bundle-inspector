import { branchStart, commitOf, type BranchStart } from "../bundle/diff/gitVersions.js";
import { gitHead } from "../telemetry/bundleProgress.js";
import type { PickedBranch } from "./changesSession.js";

/** What a bundle is compared with, as its row in the sidebar knows it. */
export interface RowStart {
  /** Nothing before Git has answered, or when it can't. */
  start?: BranchStart;
  /** The branch the user picked, while it exists. */
  picked?: PickedBranch;
}

export interface BranchStartsParts {
  onChange(): void;
  pickedBranch(bundleRoot: string): PickedBranch | undefined;
  branchStart: typeof branchStart;
  commitOf: typeof commitOf;
}

/**
 * Which branch each bundle's changes are counted from, for its row in the sidebar (#1145). Asking
 * Git takes about ten calls, so it is asked for a row that shows, once for each branch checked out.
 */
export class BranchStarts {
  private readonly found = new Map<string, { head: string; row: RowStart }>();
  private readonly parts: BranchStartsParts;

  constructor(parts: Pick<BranchStartsParts, "onChange" | "pickedBranch"> & Partial<BranchStartsParts>) {
    this.parts = { branchStart, commitOf, ...parts };
  }

  /** Nothing outside a Git repository. The branch comes later, when it isn't known yet. */
  known(bundleRoot: string): RowStart | undefined {
    const head = gitHead(bundleRoot);
    if (head === "") return undefined;
    const found = this.found.get(bundleRoot);
    if (found?.head !== head) void this.look(bundleRoot);
    return found?.row ?? {};
  }

  async look(bundleRoot: string): Promise<BranchStart | undefined> {
    const head = gitHead(bundleRoot);
    const before = this.found.get(bundleRoot)?.row ?? {};
    this.found.set(bundleRoot, { head, row: before });
    const pick = this.parts.pickedBranch(bundleRoot);
    // Without Git there is no branch to name. The tab says what is wrong.
    const [start, exists] = await Promise.all([
      this.parts.branchStart(bundleRoot).catch(() => undefined),
      pick ? this.parts.commitOf(bundleRoot, pick.ref).catch(() => undefined) : undefined,
    ]);
    if (this.found.get(bundleRoot)?.head !== head) return start;
    const row: RowStart = { ...(start ? { start } : {}), ...(pick && exists !== undefined ? { picked: pick } : {}) };
    this.found.set(bundleRoot, { head, row });
    if (JSON.stringify(row) !== JSON.stringify(before)) this.parts.onChange();
    return start;
  }
}
