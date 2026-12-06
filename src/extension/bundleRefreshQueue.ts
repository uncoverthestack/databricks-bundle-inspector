import { createCheckLimiter } from "./checkLimiter.js";

/** Owns slot admission and running refreshes; busy-bundle retry policy stays with the caller. */
export class BundleRefreshQueue {
  private readonly states = new Map<string, "waiting" | "checking">();
  private readonly slots: ReturnType<typeof createCheckLimiter>;

  constructor(max: number, private readonly changed: () => void) {
    this.slots = createCheckLimiter(max);
  }

  /** Includes checks waiting for a slot, so another refresh cannot overtake them. */
  has(bundleRoot: string): boolean {
    return this.states.has(bundleRoot);
  }

  get hasPending(): boolean {
    return this.states.size > 0;
  }

  /** The sidebar shows a spinner only after the check has a slot. */
  isChecking(bundleRoot: string): boolean {
    return this.states.get(bundleRoot) === "checking";
  }

  /** Reserve before awaiting a slot; release state and capacity even when work fails. */
  async run<T>(bundleRoot: string, check: () => Promise<T>): Promise<T | undefined> {
    if (this.has(bundleRoot)) return undefined;
    this.states.set(bundleRoot, "waiting");
    await this.slots.acquire();
    try {
      this.states.set(bundleRoot, "checking");
      this.changed();
      return await check();
    } finally {
      this.slots.release();
      this.states.delete(bundleRoot);
      this.changed();
    }
  }
}
