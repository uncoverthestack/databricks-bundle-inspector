/**
 * The files each bundle's checks depend on, and the watchers on them. No VS Code
 * dependency: the caller makes the watchers, so what is watched when can be tested.
 */
import type { BundleGraph, ParsedBundleConfig } from "../bundle/graph/bundleGraph.js";
import { folderIgnoresCase } from "../bundle/pathCase.js";
import {
  classifyChange,
  collectIncludeSpec,
  collectWatchSpec,
  includeEntriesSelect,
  watchersOutsideRoot,
  type BundleChange,
  type BundleWatchSpec,
} from "../bundle/watchedFiles.js";
import { readIncludePatterns } from "./bundleIncludes.js";

/** Starts watching the files in `folder` that match `pattern`, for one bundle. */
export type WatchFiles = (bundleRoot: string, folder: string, pattern: string) => { dispose(): void };

interface BundleWatch {
  spec: BundleWatchSpec;
  /** The `include` entries of `databricks.yml` when the last check began. */
  patterns: readonly string[];
  /** From the last check that succeeded, which knows the tasks' files as well. */
  checked: BundleWatchSpec | undefined;
  /** By folder and pattern, so a check that finds one more file leaves the other watchers alone. */
  watchers: Map<string, { dispose(): void }>;
}

export class BundleWatches {
  private readonly watches = new Map<string, BundleWatch>();

  constructor(private readonly watchFiles: WatchFiles) {}

  /** Whether the bundle's folder ignores letter case. False for a bundle nobody watches. */
  ignoresCase(bundleRoot: string): boolean {
    return this.watches.get(bundleRoot)?.spec.ignoresCase ?? false;
  }

  /**
   * Watches `databricks.yml` and what it includes before the check runs. When the check
   * fails, this is what notices the fix: only a check that succeeds says more (#1206).
   *
   * @param stillOpen Whether the bundle is still there. Its folder can be removed while this
   *   reads the disk, and watching it then would bring it back.
   */
  async beforeCheck(bundleRoot: string, stillOpen: () => boolean): Promise<void> {
    const { patterns, ignoresCase } = await this.read(bundleRoot);
    if (!stillOpen()) return;
    const checked = this.watches.get(bundleRoot)?.checked;
    this.watch(bundleRoot, patterns, collectIncludeSpec(bundleRoot, patterns, { ignoresCase, checked }), checked);
  }

  /** Watches every file a check that succeeded found the bundle points at. */
  async afterCheck(
    bundleRoot: string,
    config: ParsedBundleConfig,
    graph: BundleGraph,
    stillOpen: () => boolean,
  ): Promise<void> {
    const { patterns, ignoresCase } = await this.read(bundleRoot);
    if (!stillOpen()) return;
    const checked = collectWatchSpec(graph, config, bundleRoot, patterns, { ignoresCase });
    this.watch(bundleRoot, patterns, checked, checked);
  }

  /** What a change to the file means for one bundle, or undefined when it means nothing. */
  changeFor(bundleRoot: string, filePath: string): BundleChange | undefined {
    const spec = this.watches.get(bundleRoot)?.spec;
    return spec && classifyChange(spec, filePath);
  }

  /**
   * The bundle whose `include` entries select the file, for when no check has said yet which
   * files it loaded: the first one is running, or it failed. The deepest bundle wins.
   */
  bundleIncluding(filePath: string, among: (bundleRoot: string) => boolean = () => true): string | undefined {
    return [...this.watches]
      .filter(([bundleRoot, { patterns, spec }]) => among(bundleRoot) && includeEntriesSelect(bundleRoot, patterns, filePath, spec))
      .map(([bundleRoot]) => bundleRoot)
      .sort((a, b) => b.length - a.length)[0];
  }

  /** Every bundle a change to the file matters to: several can load the same file. */
  changesFrom(filePath: string): Array<{ bundleRoot: string; change: BundleChange }> {
    return [...this.watches.keys()].flatMap((bundleRoot) => {
      const change = this.changeFor(bundleRoot, filePath);
      return change ? [{ bundleRoot, change }] : [];
    });
  }

  /**
   * Whether a bundle no check has looked at yet includes the file. Read when asked: in a folder
   * with hundreds of bundles, a branch switch must not check the ones left alone on open.
   */
  async uncheckedIncludes(bundleRoot: string, filePath: string): Promise<boolean> {
    if (this.watches.has(bundleRoot)) return false;
    const { patterns, ignoresCase } = await this.read(bundleRoot);
    return classifyChange(collectIncludeSpec(bundleRoot, patterns, { ignoresCase }), filePath) === "config";
  }

  forget(bundleRoot: string): void {
    for (const watcher of this.watches.get(bundleRoot)?.watchers.values() ?? []) watcher.dispose();
    this.watches.delete(bundleRoot);
  }

  dispose(): void {
    for (const bundleRoot of [...this.watches.keys()]) this.forget(bundleRoot);
  }

  private async read(bundleRoot: string): Promise<{ patterns: string[]; ignoresCase: boolean }> {
    const known = this.watches.get(bundleRoot)?.spec.ignoresCase;
    return {
      patterns: await readIncludePatterns(bundleRoot),
      ignoresCase: known ?? (await folderIgnoresCase(bundleRoot)),
    };
  }

  private watch(
    bundleRoot: string,
    patterns: readonly string[],
    spec: BundleWatchSpec,
    checked: BundleWatchSpec | undefined,
  ): void {
    const watchers = this.watches.get(bundleRoot)?.watchers ?? new Map<string, { dispose(): void }>();
    const wanted = new Map(
      [{ folder: bundleRoot, pattern: "**/*" }, ...watchersOutsideRoot(spec)].map((watcher) => [
        `${watcher.folder}\n${watcher.pattern}`,
        watcher,
      ]),
    );
    for (const [key, watcher] of watchers) {
      if (wanted.has(key)) continue;
      watcher.dispose();
      watchers.delete(key);
    }
    for (const [key, { folder, pattern }] of wanted) {
      if (!watchers.has(key)) watchers.set(key, this.watchFiles(bundleRoot, folder, pattern));
    }
    this.watches.set(bundleRoot, { spec, patterns, checked, watchers });
  }
}
