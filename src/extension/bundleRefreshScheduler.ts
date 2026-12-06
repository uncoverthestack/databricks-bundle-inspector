/** Reasons accumulated from save and watcher events during one bundle's debounce. */
export interface RefreshFlags {
  config: boolean;
  saved: boolean;
  bundleFileSaved: boolean;
}

interface PendingRefresh {
  timer: ReturnType<typeof setTimeout>;
  flags: RefreshFlags;
}

/** Owns pending refreshes only; running checks and CLI concurrency keep their own owners. */
export class BundleRefreshScheduler {
  private readonly pending = new Map<string, PendingRefresh>();

  constructor(
    private readonly delayMs: number,
    private readonly refresh: (bundleRoot: string, flags: RefreshFlags) => void,
  ) {}

  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  schedule(bundleRoot: string, flags: RefreshFlags): void {
    const previous = this.pending.get(bundleRoot);
    if (previous) clearTimeout(previous.timer);
    const merged: RefreshFlags = {
      config: Boolean(previous?.flags.config) || flags.config,
      saved: Boolean(previous?.flags.saved) || flags.saved,
      bundleFileSaved: Boolean(previous?.flags.bundleFileSaved) || flags.bundleFileSaved,
    };
    const timer = setTimeout(() => {
      // Remove before calling back, so a busy check can schedule another refresh.
      this.pending.delete(bundleRoot);
      this.refresh(bundleRoot, merged);
    }, this.delayMs);
    this.pending.set(bundleRoot, { timer, flags: merged });
  }

  forget(bundleRoot: string): void {
    const previous = this.pending.get(bundleRoot);
    if (previous) clearTimeout(previous.timer);
    this.pending.delete(bundleRoot);
  }

  dispose(): void {
    for (const pending of this.pending.values()) clearTimeout(pending.timer);
    this.pending.clear();
  }
}
