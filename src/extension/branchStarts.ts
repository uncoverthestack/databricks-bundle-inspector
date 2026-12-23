import { branchStart, type BranchStart } from "../bundle/diff/gitVersions.js";
import { gitHead } from "../telemetry/bundleProgress.js";

/**
 * Which branch each bundle's changes are counted from, for its row in the sidebar (#1145). Asking
 * Git takes about ten calls, so it is asked for a row that shows, once for each branch checked out.
 */
export class BranchStarts {
  private readonly found = new Map<string, { head: string; start: BranchStart | undefined }>();

  constructor(
    private readonly onChange: () => void,
    private readonly ask: typeof branchStart = branchStart,
  ) {}

  /** Nothing outside a Git repository. The branch comes later, when it isn't known yet. */
  known(bundleRoot: string): BranchStart | undefined {
    const head = gitHead(bundleRoot);
    if (head === "") return undefined;
    const found = this.found.get(bundleRoot);
    if (found?.head !== head) void this.look(bundleRoot);
    return found?.start ?? { leftIt: false };
  }

  async look(bundleRoot: string): Promise<BranchStart | undefined> {
    const head = gitHead(bundleRoot);
    const before = this.found.get(bundleRoot);
    this.found.set(bundleRoot, { head, start: before?.start });
    // Without Git there is no branch to name. The tab says what is wrong.
    const start = await this.ask(bundleRoot).catch(() => undefined);
    if (this.found.get(bundleRoot)?.head !== head) return start;
    this.found.set(bundleRoot, { head, start });
    if (before?.start?.branch !== start?.branch || before?.start?.leftIt !== start?.leftIt) this.onChange();
    return start;
  }
}
