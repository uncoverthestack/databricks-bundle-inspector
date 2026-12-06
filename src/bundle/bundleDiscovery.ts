import { existsSync } from "node:fs";
import path from "node:path";

/** Matches a bundle file anywhere below a folder. */
export const BUNDLE_FILE_GLOB = "**/databricks.{yml,yaml}";

/** Whether a folder still holds a bundle file, for example after one was deleted. */
export function hasBundleFile(bundleRoot: string): boolean {
  return ["databricks.yml", "databricks.yaml"].some((name) => existsSync(path.join(bundleRoot, name)));
}

/** Folders that hold installed or generated files, never a bundle the user is working on. */
export const SKIPPED_FOLDERS: readonly string[] = [
  "node_modules",
  ".git",
  ".databricks",
  ".venv",
  "venv",
  "site-packages",
  ".tox",
  "__pycache__",
];

/** Glob for the folders in {@link SKIPPED_FOLDERS}, at any depth. */
export const SKIPPED_FOLDERS_GLOB = `**/{${SKIPPED_FOLDERS.join(",")}}/**`;

/** How many bundles are checked when a folder opens. The rest are checked on save. */
export const MAX_BUNDLES_CHECKED_ON_OPEN = 10;

export interface SelectBundleRootsOptions {
  /** When true, keep bundle files even when an ancestor folder matches {@link SKIPPED_FOLDERS}. */
  includeSkipped?: boolean;
  /** Bundle files explicitly targeted by the caller; kept even under {@link SKIPPED_FOLDERS}. */
  explicitFilePaths?: readonly string[];
}

/**
 * Picks the bundle roots to check from the bundle files found in the open folders.
 *
 * A folder with both `databricks.yml` and `databricks.yaml` counts once. Bundles
 * closest to the top of the folder come first, so a limit keeps the ones the user
 * most likely opened the folder for.
 */
export function selectBundleRoots(
  bundleFilePaths: readonly string[],
  limit: number = MAX_BUNDLES_CHECKED_ON_OPEN,
  options: SelectBundleRootsOptions = {},
): string[] {
  const depth = (dir: string) => dir.split(/[\\/]+/).length;
  const roots = new Set<string>();
  const includeSkipped = options.includeSkipped ?? false;

  const addIfAllowed = (filePath: string, allowSkipped: boolean) => {
    const dir = path.dirname(filePath);
    if (!allowSkipped && dir.split(/[\\/]+/).some((segment) => SKIPPED_FOLDERS.includes(segment))) return;
    roots.add(dir);
  };

  for (const filePath of bundleFilePaths) {
    addIfAllowed(filePath, includeSkipped);
  }
  for (const filePath of options.explicitFilePaths ?? []) {
    addIfAllowed(filePath, true);
  }
  return [...roots]
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))
    .slice(0, Math.max(0, limit));
}
