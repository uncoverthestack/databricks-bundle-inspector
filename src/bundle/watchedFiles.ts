import { existsSync } from "node:fs";
import ignore from "ignore";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, sep } from "node:path";
import type { BundleGraph, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { hasGlobCharacters, includeSelects, matchGoSegment } from "./goGlob.js";
import { CLI_NOTEBOOK_EXTENSIONS } from "./notebookFiles.js";
import { resourcePath } from "./resourcePathChecks.js";
import { unquote } from "./runTargets.js";
import { createSyncFilter, type SyncFilter } from "./syncRules.js";

/**
 * The local files a bundle's checks depend on, so the inspector can re-check when
 * one of them is created, changed or deleted, not only when bundle YAML is saved.
 */
export interface BundleWatchSpec {
  bundleRoot: string;
  /** Files the bundle points at, whether or not they exist yet. */
  files: ReadonlySet<string>;
  /** Folders whose contents are checked (pipeline globs, directory references). */
  folders: readonly string[];
  /**
   * Absolute Go glob patterns the checks match files with: library and environment
   * dependency globs such as `dist/*.whl` (#590). Not subject to the sync rules: deploy
   * uploads libraries even when `.gitignore` skips their folder.
   */
  patterns: readonly string[];
  /**
   * Whether a YAML file, given relative to the root with `/`, is one the bundle's `include`
   * patterns are about, so creating it changes what the checks find. True when the CLI's
   * Go glob rules select it (goGlob.ts: `./resources/*.yml` selects `resources/new.yml`),
   * and also when the looser .gitignore reading does (`resources/**` reaching a deeper
   * file the CLI leaves out), so the "not included" warning still appears for it.
   */
  includes: (relativePath: string) => boolean;
  isSynced: SyncFilter;
  /**
   * Whether the file system ignores letter case here. The file watcher can then report
   * a file under another spelling than the one the bundle was opened with (`C:\Proj`
   * for `c:\proj`), and both mean the same file.
   */
  ignoresCase: boolean;
}

export type BundleChange = "config" | "source";

function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  // ".." or "../x" leaves `dir`; a child named "..data" doesn't.
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function toPosix(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

/** A notebook path without its extension, so `task.py` matches a reference to `task`. */
function withoutExtension(path: string): string {
  const extension = extname(path);
  return extension ? path.slice(0, -extension.length) : path;
}

/**
 * Collects the files and folders a bundle points at from the last check's result.
 *
 * @param includePatterns The raw `include` patterns from `databricks.yml`, so YAML files
 *   added later are picked up (the CLI's `include` output lists only files that matched).
 */
export function collectWatchSpec(
  graph: BundleGraph,
  config: Pick<ParsedBundleConfig, "include" | "sync">,
  bundleRoot: string,
  includePatterns: readonly string[],
  options: { ignoresCase?: boolean } = {},
): BundleWatchSpec {
  const files = new Set<string>([
    join(bundleRoot, "databricks.yml"),
    join(bundleRoot, "databricks.yaml"),
  ]);
  const folders: string[] = [];
  const patterns: string[] = [];
  // A path with glob characters is matched as a pattern; any other is watched as a file.
  const addPath = (path: string) => (hasGlobCharacters(path) ? patterns.push(path) : files.add(path));

  // project_environment files and local environment dependencies (#590).
  for (const path of graph.environmentPaths ?? []) addPath(path);
  for (const artifact of graph.wheelArtifactChecks ?? []) {
    files.add(artifact.projectFile);
    files.add(artifact.setupFile);
  }

  for (const included of config.include ?? []) {
    files.add(isAbsolute(included) ? included : join(bundleRoot, included));
  }
  // An entry can lead out of the bundle folder (`../shared/*.yml`), where `includes` below doesn't look.
  for (const entry of includePatterns) {
    const path = isAbsolute(entry) ? entry : join(bundleRoot, entry);
    if (isInside(path, bundleRoot)) continue;
    if (hasGlobCharacters(entry)) patterns.push(path);
    else files.add(path);
  }

  for (const node of graph.nodes) {
    // A dashboard's, alert's or app's own file or folder: creating a missing one clears its finding.
    const own = resourcePath(node);
    if (own) files.add(own.resolvedPath);
    const taskData = node.taskData;
    const checked = taskData
      ? taskData.nestedTask
        ? [taskData, taskData.nestedTask]
        : [taskData]
      : [];
    for (const data of checked) {
      for (const ref of data.fileReferences) {
        if (!ref.resolvedPath) continue;
        if (ref.referenceType === "directory" || ref.referenceType === "dbt_project") {
          folders.push(ref.resolvedPath);
        } else {
          files.add(ref.resolvedPath);
        }
      }
      if (data.alertFile) files.add(data.alertFile.resolvedPath);
      for (const ref of data.libraryReferences) {
        if (ref.isLocal && ref.resolvedPath) addPath(ref.resolvedPath);
      }
    }
    // Notebooks a task's notebook runs with %run or dbutils.notebook.run: their widgets and
    // whether they exist change what the checks find.
    for (const file of node.codeFacts?.widgetUsage?.runFiles ?? []) files.add(file);
    for (const file of node.codeFacts?.widgetUsage?.importFiles ?? []) files.add(file);
    for (const file of node.codeFacts?.localImports?.modules ?? []) files.add(file);
    for (const run of node.codeFacts?.runTargets ?? []) {
      for (const file of run.childFiles ?? []) files.add(file);
      if (run.target === null) continue;
      const written = unquote(run.target);
      if (written.startsWith("./") || written.startsWith("../")) files.add(join(dirname(run.file), written));
    }
    // Modules a pipeline's sources import may set the settings they read (#1125).
    for (const file of node.pipelineSettingUse?.modules ?? []) files.add(file);
    // And they may create its tables or read their inputs (#437).
    for (const file of node.pipelineDataFlow?.modules ?? []) files.add(file);
    for (const imports of node.pipelineLocalImports ?? []) for (const file of imports.modules) files.add(file);
    for (const ref of node.pipelineLibraries ?? []) {
      if (!ref.checked || !ref.resolvedPath) continue;
      if (ref.kind === "glob") folders.push(ref.resolvedPath);
      else files.add(ref.resolvedPath);
    }
  }

  return {
    bundleRoot,
    files,
    folders,
    patterns,
    includes: includeMatcher(includePatterns, options.ignoresCase ?? false),
    isSynced: createSyncFilter(bundleRoot, config.sync),
    ignoresCase: options.ignoresCase ?? false,
  };
}

/**
 * What to watch while no check has succeeded: `databricks.yml` and what its `include` entries
 * select, so fixing a mistake in one of those files checks the bundle again (#1206).
 *
 * @param options.checked What the last check that succeeded found, which still counts.
 */
export function collectIncludeSpec(
  bundleRoot: string,
  includePatterns: readonly string[],
  options: { ignoresCase?: boolean; checked?: BundleWatchSpec | undefined } = {},
): BundleWatchSpec {
  const { checked } = options;
  const included = collectWatchSpec({ nodes: [], edges: [] }, {}, bundleRoot, includePatterns, options);
  if (!checked) return included;
  return {
    ...checked,
    files: new Set([...checked.files, ...included.files]),
    patterns: [...new Set([...checked.patterns, ...included.patterns])],
    includes: (relativePath) => checked.includes(relativePath) || included.includes(relativePath),
  };
}

/** Whether one of the bundle's `include` entries selects the file, by the CLI's own rules only. */
export function includeEntriesSelect(
  bundleRoot: string,
  includePatterns: readonly string[],
  file: string,
  options: { ignoresCase?: boolean } = {},
): boolean {
  const key = (path: string) => (options.ignoresCase ? path.toLowerCase() : path);
  const wanted = key(relative(bundleRoot, file));
  return includePatterns.some((entry) => matchesGlobPattern(key(normalize(entry)), wanted));
}

function includeMatcher(patterns: readonly string[], ignoreCase: boolean): (relativePath: string) => boolean {
  const loose = ignore().add([...patterns]);
  return (relativePath) =>
    patterns.some((pattern) => includeSelects(pattern, relativePath, { ignoreCase })) || loose.ignores(relativePath);
}

interface ComparableSpec {
  root: string;
  files: ReadonlySet<string>;
  folders: readonly string[];
  patterns: readonly string[];
}

/**
 * Whether `path` matches an absolute Go glob `pattern`, one path segment at a time as
 * `filepath.Glob` does: `*` never crosses a separator, and there is no `**`.
 */
export function matchesGlobPattern(pattern: string, path: string): boolean {
  const patternParts = pattern.split(sep);
  const pathParts = path.split(sep);
  if (patternParts.length !== pathParts.length) return false;
  return patternParts.every((part, index) =>
    hasGlobCharacters(part) ? matchGoSegment(part, pathParts[index]!) === true : part === pathParts[index],
  );
}

/** The part of a glob pattern before its first segment with glob characters: the folder to watch. */
export function patternFolder(pattern: string): string {
  const parts = pattern.split(sep);
  const first = parts.findIndex((part) => hasGlobCharacters(part));
  return first <= 0 ? dirname(pattern) : parts.slice(0, first).join(sep) || sep;
}

const comparableSpecs = new WeakMap<BundleWatchSpec, ComparableSpec>();

/** The spec's paths in the form they are compared in: lower case where case is ignored. */
function comparable(spec: BundleWatchSpec): ComparableSpec {
  let cached = comparableSpecs.get(spec);
  if (!cached) {
    const key = (path: string) => (spec.ignoresCase ? path.toLowerCase() : path);
    cached = {
      root: key(spec.bundleRoot),
      files: new Set([...spec.files].map(key)),
      folders: spec.folders.map(key),
      patterns: spec.patterns.map(key),
    };
    comparableSpecs.set(spec, cached);
  }
  return cached;
}

/**
 * Whether a created, changed or deleted file affects the bundle's checks, and whether
 * it is bundle config (so targets and includes may have changed) or a source file.
 */
export function classifyChange(
  spec: BundleWatchSpec,
  changedPath: string,
): BundleChange | undefined {
  const { root, files, folders, patterns } = comparable(spec);
  const changed = spec.ignoresCase ? changedPath.toLowerCase() : changedPath;
  const isYaml = /\.ya?ml$/i.test(changedPath);
  const insideRoot = isInside(changed, root);
  // The sync rules read `.gitignore` files below the root, so they get the root as the
  // bundle spells it. A spelling that differs only in case has the same length.
  const forSyncRules =
    insideRoot && changedPath.length >= spec.bundleRoot.length
      ? spec.bundleRoot + changedPath.slice(spec.bundleRoot.length)
      : changedPath;

  if (files.has(changed)) return isYaml ? "config" : "source";

  // A file a library or dependency glob matches, such as a wheel built into `dist/` (#590).
  // Or one an `include` entry outside the bundle folder matches.
  if (patterns.some((pattern) => matchesGlobPattern(pattern, changed))) return isYaml ? "config" : "source";

  if (isYaml && insideRoot) {
    const rel = toPosix(relative(root, changed));
    if (spec.includes(rel)) return "config";
  }

  // A notebook referenced without its extension, created as `name.py` or `name.ipynb`. Not any
  // extension: `job.yml.swp` is an editor's own copy, written again and again while it is open.
  if (CLI_NOTEBOOK_EXTENSIONS.includes(extname(changed).toLowerCase()) && files.has(withoutExtension(changed))) return "source";

  // A `.gitignore` edit changes which files are deployed. Its rules apply even when it
  // skips itself (`.gitignore` listed in it), so what counts is that its folder is read:
  // the root always is, and a folder the rules skip is not (#590).
  if (basename(changedPath) === ".gitignore" && insideRoot) {
    const folder = dirname(forSyncRules);
    if (folder === spec.bundleRoot || spec.isSynced(folder, true)) return "source";
  }

  if (
    folders.some((folder) => changed === folder || isInside(changed, folder)) &&
    spec.isSynced(forSyncRules)
  ) {
    return "source";
  }

  // A deleted or renamed folder that holds referenced files.
  if (changed === root || !insideRoot) {
    return undefined;
  }
  let holdsSource = false;
  for (const file of files) {
    if (!isInside(file, changed)) continue;
    if (/\.ya?ml$/i.test(file)) return "config";
    holdsSource = true;
  }
  if (holdsSource) return "source";
  for (const folder of folders) {
    if (isInside(folder, changed)) return "source";
  }

  // Any uploaded file or folder, referenced or not, can take the workspace path of another
  // (same_workspace_path, #370): `a.py` and `a.sql` both deploy to `a`, and so does a folder `a`.
  if (spec.isSynced(forSyncRules) && sharesWorkspacePath(changedPath)) return "source";

  return undefined;
}

/**
 * Whether something else on disk could deploy to the same workspace path as `changedPath`:
 * the same name with another notebook extension, with none, or a folder of that name. Checked
 * on disk, so a create, an edit (a notebook header added) and a delete of either one count.
 */
function sharesWorkspacePath(changedPath: string): boolean {
  const extension = extname(changedPath).toLowerCase();
  const stem = CLI_NOTEBOOK_EXTENSIONS.includes(extension) ? changedPath.slice(0, -extension.length) : changedPath;
  return [stem, ...CLI_NOTEBOOK_EXTENSIONS.map((other) => stem + other)].some(
    (candidate) => candidate !== changedPath && existsSync(candidate),
  );
}

/**
 * What to watch outside the bundle root, where its own watcher doesn't look: the files the
 * bundle points at, and the folders whose contents are checked, such as a pipeline glob
 * `../external/**` (#590).
 */
export function watchersOutsideRoot(spec: BundleWatchSpec): Array<{ folder: string; pattern: string }> {
  const isOutside = (path: string) => path !== spec.bundleRoot && !isInside(path, spec.bundleRoot);
  return [
    ...[...spec.files].filter(isOutside).map((file) => ({ folder: dirname(file), pattern: basename(file) })),
    ...spec.folders.filter(isOutside).map((folder) => ({ folder, pattern: "**/*" })),
    ...spec.patterns.flatMap((path) => {
      const folder = patternFolder(path);
      // `../*.yml` matches files in that folder only, so the folders next to the bundle aren't watched.
      return isOutside(folder) ? [{ folder, pattern: relative(folder, path).includes(sep) ? "**/*" : "*" }] : [];
    }),
  ];
}
