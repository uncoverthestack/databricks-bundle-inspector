/** Finds the bundles under the paths given on the command line, by the extension's rules (#348). */

import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { hasBundleFile, pathWithin, selectBundleRoots, SKIPPED_FOLDERS, withoutWorktreeCopies } from "../bundle/bundleDiscovery.js";

const BUNDLE_FILE_NAMES = new Set(["databricks.yml", "databricks.yaml"]);

export type Discovery = { ok: true; roots: string[] } | { ok: false; message: string };

/** Every bundle file below a folder. Skips SKIPPED_FOLDERS and never follows links, so it can't loop. */
function bundleFilesBelow(folder: string, found: string[]): void {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return; // A folder it can't read holds no bundle it can check.
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.includes(entry.name)) bundleFilesBelow(path.join(folder, entry.name), found);
    } else if (entry.isFile() && BUNDLE_FILE_NAMES.has(entry.name)) {
      found.push(path.join(folder, entry.name));
    }
  }
}

/**
 * The bundle folders to check, closest to the top first. A path can be a folder (searched
 * below) or a bundle file. A path that doesn't exist, or a file that isn't a bundle file, is
 * wrong usage.
 */
export function discoverBundles(paths: readonly string[], cwd: string): Discovery {
  const walkedFiles: string[] = [];
  const explicitFiles: string[] = [];
  for (const given of paths) {
    const full = path.resolve(cwd, given);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      return { ok: false, message: `No such file or folder: ${given}` };
    }
    if (stat.isDirectory()) {
      if (hasBundleFile(full)) {
        for (const name of BUNDLE_FILE_NAMES) {
          const candidate = path.join(full, name);
          if (isFile(candidate)) explicitFiles.push(candidate);
        }
      }
      bundleFilesBelow(full, walkedFiles);
    } else if (stat.isFile() && BUNDLE_FILE_NAMES.has(path.basename(full))) {
      explicitFiles.push(full);
    } else {
      return { ok: false, message: `Not a bundle file or a folder: ${given} (expected databricks.yml or databricks.yaml)` };
    }
  }
  const searched = paths.map((given) => path.resolve(cwd, given));
  // What the names are held against starts where the command runs: `check node_modules/pkg` is about
  // that package and not what is in it (#608), and a project below a `venv` is one like any other.
  const within = [path.resolve(cwd), ...searched.filter((folder) => pathWithin(path.resolve(cwd), folder) === undefined)];
  const roots = withoutWorktreeCopies(selectBundleRoots(walkedFiles, Infinity, { explicitFilePaths: explicitFiles, within }), searched);
  if (roots.length === 0) {
    return { ok: false, message: `No databricks.yml or databricks.yaml found under: ${paths.join(", ")}` };
  }
  return { ok: true, roots };
}

const CLIMBS_MULTIPLE_PARENTS_RE = /^\.\.(?:\/\.\.)+(?:\/|$)/;

/** A path as the report shows it: relative to where the command ran (or absolute when outside it), with `/` on every OS. */
export function displayPath(file: string, cwd: string): string {
  const relative = path.relative(cwd, file) || ".";
  const posixRelative = relative.split(path.sep).join("/");
  if (CLIMBS_MULTIPLE_PARENTS_RE.test(posixRelative) || path.isAbsolute(relative)) {
    return path.resolve(file).split(path.sep).join("/");
  }
  return posixRelative;
}

/**
 * A file as GitHub looks it up for a note on its line: from the top of the checkout, wherever the
 * command ran. The top is the highest folder with a `.git`, as a submodule has one of its own, and
 * no higher than the run's workspace. A checkout made without Git has none: then it is the workspace.
 *
 * @param shown The path as the report has it, from where the command ran.
 * @param workspace `GITHUB_WORKSPACE`, in GitHub Actions.
 */
export function repositoryPath(shown: string, cwd: string, workspace: string | undefined): string {
  const file = path.resolve(cwd, shown);
  const below = (folder: string) => {
    const relative = path.relative(folder, file);
    return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const highest = workspace && below(path.resolve(workspace)) ? path.resolve(workspace) : undefined;
  let top = highest;
  for (let folder = path.dirname(file); ; folder = path.dirname(folder)) {
    if (existsSync(path.join(folder, ".git"))) top = folder;
    if (folder === highest || folder === path.dirname(folder)) break;
  }
  return top === undefined ? shown : path.relative(top, file).split(path.sep).join("/");
}

/** Whether a path names an existing file (not a folder). */
export function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
