import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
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

/** How many bundles of a folder the sidebar lists at first, and how many more each Show More adds (#1343). */
export const BUNDLES_SHOWN_AT_ONCE = 200;

export interface SelectBundleRootsOptions {
  /** When true, keep bundle files even when an ancestor folder matches {@link SKIPPED_FOLDERS}. */
  includeSkipped?: boolean;
  /** Bundle files explicitly targeted by the caller; kept even under {@link SKIPPED_FOLDERS}. */
  explicitFilePaths?: readonly string[];
  /**
   * The folders that were searched. Only names below them are held against {@link SKIPPED_FOLDERS}:
   * a project in `~/venv/shop` is not an installed one (#1353). Without them, the whole path is.
   */
  within?: readonly string[];
}

/** A folder's path from another it is in, `""` for that one itself. Nothing when it is not in there. */
export function pathWithin(folder: string, inside: string): string | undefined {
  const relative = path.relative(folder, inside);
  return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? undefined : relative;
}

/** The part of a folder's path that was searched: from the closest of the searched folders it is in. */
function searchedPart(dir: string, searched: readonly string[]): string {
  const parts = searched.flatMap((folder) => pathWithin(folder, dir) ?? []);
  return parts.length === 0 ? dir : parts.reduce((shortest, part) => (part.length < shortest.length ? part : shortest));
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
    if (!allowSkipped && searchedPart(dir, options.within ?? []).split(/[\\/]+/).some((segment) => SKIPPED_FOLDERS.includes(segment))) return;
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

/**
 * The folder of the repository a linked Git worktree was made from. Nothing for the repository
 * itself, whose `.git` is a folder, for a submodule, and for a worktree of a bare repository.
 */
function mainCheckoutOf(worktree: string): string | undefined {
  try {
    const link = path.join(worktree, ".git");
    if (!statSync(link).isFile()) return undefined;
    const gitFolder = /^gitdir: (.+)$/m.exec(readFileSync(link, "utf8"))?.[1]?.trim();
    if (!gitFolder) return undefined;
    const worktrees = path.dirname(path.resolve(worktree, gitFolder));
    const shared = path.dirname(worktrees);
    return path.basename(worktrees) === "worktrees" && path.basename(shared) === ".git" ? path.dirname(shared) : undefined;
  } catch {
    return undefined;
  }
}

/** Where the repository itself has a bundle that is in one of its worktrees. Nothing for any other bundle. */
function originalOf(bundleRoot: string, searched: readonly string[]): string | undefined {
  const holds = (folder: string, inside: string) => inside === folder || inside.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);
  for (let folder = bundleRoot; ; folder = path.dirname(folder)) {
    if (folder === path.dirname(folder) || searched.some((each) => holds(folder, each))) return undefined;
    if (!existsSync(path.join(folder, ".git"))) continue;
    const main = mainCheckoutOf(folder);
    return main === undefined ? undefined : path.join(main, path.relative(folder, bundleRoot));
  }
}

/** Says whether a folder is one of `bundleRoots`, also when a link leads to it. */
function lookupIn(bundleRoots: readonly string[]): (folder: string) => boolean {
  const real = (folder: string) => {
    try {
      return realpathSync.native(folder);
    } catch {
      return folder;
    }
  };
  const asFound = new Set(bundleRoots);
  let resolved: Set<string> | undefined;
  return (folder) => {
    if (asFound.has(folder)) return true;
    if (!existsSync(folder)) return false;
    // Reads the disk for every bundle, so only when the path as written isn't there.
    resolved ??= new Set(bundleRoots.map(real));
    return resolved.has(real(folder));
  };
}

/**
 * Leaves out the same bundle found again in Git worktrees inside its own repository, such as
 * `.worktrees/feature` or `.claude/worktrees/task` (#1332). Each is a whole copy of the repository.
 *
 * Kept: a bundle only the worktree has, and everything in a worktree that was searched itself.
 *
 * @param searched The folders that were opened, or given on the command line.
 */
export function withoutWorktreeCopies(bundleRoots: readonly string[], searched: readonly string[]): string[] {
  const isFound = lookupIn(bundleRoots);
  return bundleRoots.filter((bundleRoot) => {
    const original = originalOf(bundleRoot, searched);
    return original === undefined || !isFound(original);
  });
}

/**
 * Whether one new bundle is such a copy of one in `known`. `git worktree add` makes hundreds at
 * once in a large repository, so this looks at the new one only, not at every known bundle again.
 */
export function isWorktreeCopy(bundleRoot: string, known: readonly string[], searched: readonly string[]): boolean {
  const original = originalOf(bundleRoot, searched);
  return original !== undefined && lookupIn(known)(original);
}
