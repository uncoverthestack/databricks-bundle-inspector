/** Clean-up for a command that is stopped before it is done: Ctrl-C, or a CI run that is cancelled (#1355). */

import { rmSync } from "node:fs";

/** What this needs of `process`, so a test can stand in for it. */
export interface StoppableProcess {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  off(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  kill(pid: number, signal: NodeJS.Signals): boolean;
}

/**
 * Removes the folders it is told of when the command is stopped, then stops it as the signal
 * would have, so whoever started it still sees a stopped program. Call `done` at the end.
 */
export function removeWhenStopped(running: StoppableProcess = process): { remember: (folder: string) => void; done: () => void } {
  // Node can't send SIGHUP on Windows.
  const signals: NodeJS.Signals[] = running.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];
  const folders = new Set<string>();
  const done = () => {
    for (const signal of signals) running.off(signal, stop);
  };
  function stop(signal: NodeJS.Signals): void {
    done();
    for (const folder of folders) {
      try {
        // Git or the Databricks CLI may still be writing there for a moment.
        rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Stopping matters more than a folder that can't be removed.
      }
    }
    running.kill(running.pid, signal);
  }
  for (const signal of signals) running.on(signal, stop);
  return { remember: (folder) => void folders.add(folder), done };
}
