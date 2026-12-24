/** How long a check runs before the status bar shows it, so a quick one doesn't flicker. */
export const CHECKING_DELAY_MS = 500;

/** Whether any bundle's check is running, for the status bar and the progress bar on the Bundles view. */
export class CheckActivity {
  private count = 0;
  private slow = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private endProgress: (() => void) | undefined;

  constructor(
    private readonly ports: {
      /** What the status bar shows has changed. */
      changed: () => void;
      /** Shows the one progress bar until the promise settles. */
      showProgress: (until: Promise<void>) => void;
    },
  ) {}

  /** A check is running now, however short. */
  get running(): boolean {
    return this.count > 0;
  }

  /** Checks have been running for longer than a moment. */
  get showing(): boolean {
    return this.slow;
  }

  /** Runs a check. Overlapping checks share one progress bar, which ends with the last of them. */
  async during<T>(check: () => Promise<T>): Promise<T> {
    this.count++;
    this.timer ??= setTimeout(() => {
      this.slow = true;
      this.ports.changed();
    }, CHECKING_DELAY_MS);
    if (!this.endProgress) {
      // Made before the bar is shown, so a second check never starts a second bar.
      const finished = new Promise<void>((resolve) => (this.endProgress = resolve));
      this.ports.showProgress(finished);
    }
    try {
      return await check();
    } finally {
      this.count--;
      if (this.count === 0) {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.slow = false;
        this.endProgress?.();
        this.endProgress = undefined;
        this.ports.changed();
      }
    }
  }
}
