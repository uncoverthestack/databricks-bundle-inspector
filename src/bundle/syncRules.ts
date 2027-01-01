import { posix } from "node:path";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import type { SourceDocument } from "./workspacePaths.js";
import { resolveExpressionForTarget } from "./targetResolution.js";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ignore from "ignore";
import { cliGitignore, type CliGitignore } from "./cliGitignore.js";
import type { Sync } from "./graph/bundleGraph.js";
import { own } from "./ownKeys.js";

/**
 * Whether `bundle deploy` would upload a local file, following the CLI's sync rules
 * (verified with `databricks bundle sync --dry-run` on CLI v1.17.0):
 *
 * - Files matched by a `.gitignore` are skipped, including nested `.gitignore` files,
 *   whether or not the folder is a git repository. A nested `!name` does not bring
 *   back a file a parent `.gitignore` skipped.
 * - `sync.include` adds back files a `.gitignore` skipped.
 * - `sync.exclude` skips files, and wins over `sync.include`.
 * - Both lists are read with the CLI's own matcher, not Git's (#1369, checked with
 *   `bundle sync --dry-run` on CLI v0.299.0, v1.17.0 and v1.34.0): `tests/*` matches at any
 *   depth, a leading slash doesn't anchor, letter case counts, and each file is matched on
 *   its own, so `!src/**` brings files back after `*`.
 * - Two ignore files that aren't committed count too (CLI v1.28.0, `libs/git/repository.go`,
 *   checked with `bundle sync --dry-run`, #747): the global git ignore file, even outside a
 *   git repository, and `.git/info/exclude` inside one. Their patterns are read from the
 *   repository root, or the bundle root outside a repository. `sync.include` brings their
 *   files back too.
 * - Symbolic links are skipped, files and folders alike, whatever `sync.include` says:
 *   the CLI's walk keeps only regular files and folders (`libs/fileset/fileset.go`,
 *   v1.24.0, "Skip non-regular files (e.g. symlinks)"). Checked on a workspace
 *   2026-11-06: a task on a symlinked notebook deploys, then fails with "Unable to
 *   access the notebook" (#372).
 *
 * Files outside the bundle root are reported as synced; they are only uploaded
 * through `sync.paths`, which is not modelled here.
 */
export type SyncFilter = (absolutePath: string, folder?: boolean) => boolean;

// The CLI never uploads these, whatever the bundle config says.
const ALWAYS_SKIPPED = [".git/", ".databricks/"];

export function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  // ".." or "../x" leaves `dir`; a child named "..data" doesn't.
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The git repository root containing `bundleRoot`, so a parent `.gitignore` applies too. */
function findGitRoot(bundleRoot: string): string | undefined {
  let dir = bundleRoot;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function toPosix(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

/** Why `bundle deploy` would skip a file. */
export type SyncExclusion =
  /** `link` is the file itself, or with `folder`, the folder above it that is a link. */
  | { rule: "symlink"; link: string; folder: boolean }
  /**
   * `source` is set for an ignore file that isn't committed, so it applies on this
   * computer only: the global git ignore file, or `.git/info/exclude`.
   */
  | { rule: "gitignore"; gitignoreFile: string; source?: "global" | "info_exclude" }
  /**
   * `pattern` is the `sync.exclude` pattern that left the file out, as the CLI reads it (from
   * the bundle root); `origin` is where it is written, when that is known, and `alsoIn` the
   * other places that write the same pattern, which leave the file out just as well (#869).
   */
  | { rule: "sync_exclude"; pattern?: string; origin?: SyncPatternOrigin; alsoIn?: SyncPatternOrigin[] }
  /**
   * Not under any `sync.paths` entry, and no `sync.include` brings it in: deploy uploads only
   * those folders (live, CLI v1.30.0, 2 runs: validate and deploy pass, the run fails with
   * "Unable to access the notebook"). `paths` are from the bundle root, with `/`; none for an
   * empty `sync.paths: []`, which uploads nothing at all (#1405).
   */
  | { rule: "sync_paths"; paths: string[]; origin?: { file: string; line?: number } }
  | { rule: "always" };

/** Opt-in rules for {@link createSyncExclusion}. */
export interface SyncExclusionOptions {
  /** What `sync.paths` uploads when it is only part of the bundle root: {@link bundleSyncPathFolders}. */
  syncPathFolders?: readonly string[];
  /** Where `sync.paths` is written, to name it in a finding. */
  syncPathsOrigin?: { file: string; line?: number };
}

/** Where a sync pattern is written: as written, in which YAML file, on which line. */
export interface SyncPatternOrigin {
  written: string;
  file: string;
  line?: number;
}

/** Where git keeps a user's own settings, as the CLI reads them (`libs/git/config.go`). */
export interface GitUserDirs {
  home: string;
  /** `$XDG_CONFIG_HOME`; `~/.config` when unset. */
  xdgConfigHome?: string;
}

function machineGitUserDirs(): GitUserDirs {
  const xdgConfigHome = process.env.XDG_CONFIG_HOME;
  return xdgConfigHome ? { home: homedir(), xdgConfigHome } : { home: homedir() };
}

let gitUserDirs: () => GitUserDirs = machineGitUserDirs;

/**
 * Points the git user settings at other folders. Tests use it so the machine's own
 * global git ignore file can't change what they expect; `undefined` restores the default.
 */
export function useGitUserDirs(dirs: GitUserDirs | undefined): void {
  gitUserDirs = dirs ? () => dirs : machineGitUserDirs;
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * `core.excludesfile` from one git config file, if it sets it, with `~/` expanded as the
 * CLI does. A relative path is left out: the CLI would read it from wherever it was started.
 */
export function excludesFileSetting(configText: string, home: string): string | undefined {
  let section = "";
  let found: string | undefined;
  for (const raw of configText.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      section = /^\[\s*core\s*\]\s*(?:[#;].*)?$/i.test(line) ? "core" : "";
      continue;
    }
    if (section !== "core") continue;
    const setting = /^excludesfile\s*=\s*(.*)$/i.exec(line);
    if (!setting) continue;
    // A comment after the closing quote is separate from a # or ; in the filename.
    const written = setting[1]!.trim();
    const quoted = /^"((?:\\.|[^"\\])*)"\s*(?:[#;].*)?$/.exec(written);
    let value = quoted?.[1] ?? written.replace(/\s*[#;].*$/, "").trim();
    if (value.startsWith("~/")) value = join(home, value.slice(2));
    if (isAbsolute(value)) found = value;
  }
  return found;
}

/** The repository's shared git folder: `.git`, or for a worktree, the folder its `commondir` names. */
function gitCommonDir(gitRoot: string): string | undefined {
  const dotGit = join(gitRoot, ".git");
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
  } catch {
    return undefined;
  }
  const gitDirValue = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? "")?.[1]?.trim();
  if (!gitDirValue) return undefined;
  const gitDir = resolve(gitRoot, gitDirValue);
  const common = readText(join(gitDir, "commondir"))?.trim();
  return common ? resolve(gitDir, common) : gitDir;
}

/**
 * The global git ignore file: `core.excludesfile` from `$XDG_CONFIG_HOME/git/config`, then
 * `~/.gitconfig`, then the repository's own config, the last one set winning, or else
 * `$XDG_CONFIG_HOME/git/ignore` (`coreExcludesFile`, CLI v1.28.0).
 */
function globalExcludesFile(dirs: GitUserDirs, commonDir: string | undefined): string {
  const xdg = dirs.xdgConfigHome || join(dirs.home, ".config");
  const configs = [join(xdg, "git", "config"), join(dirs.home, ".gitconfig")];
  if (commonDir) configs.push(join(commonDir, "config"));
  let setting: string | undefined;
  for (const file of configs) {
    const text = readText(file);
    if (text !== undefined) setting = excludesFileSetting(text, dirs.home) ?? setting;
  }
  return setting ?? join(xdg, "git", "ignore");
}

/**
 * How a finding names the ignore file that skips a file: from the bundle root, or for the
 * global git ignore file, from the home folder (`~/.config/git/ignore`).
 */
export function ignoreFileLabel(
  exclusion: { gitignoreFile: string; source?: "global" | "info_exclude" },
  bundleRoot: string,
): string {
  const file = exclusion.gitignoreFile;
  if (exclusion.source === "global") {
    const { home } = gitUserDirs();
    return isInside(file, home) ? `~/${toPosix(relative(home, file))}` : toPosix(file);
  }
  return toPosix(relative(bundleRoot, file));
}

export type UploadSyncLimitation =
  | "outside_bundle_root"
  | "unresolved_paths"
  /** `sync.include` or `sync.exclude` uses a variable that isn't filled in: the text isn't the pattern (#1380). */
  | "unresolved_include"
  | "unresolved_exclude";

/** The list of `sync` a limitation is about. */
export function syncListOf(limitation?: UploadSyncLimitation): "paths" | "include" | "exclude" {
  return limitation === "unresolved_include" ? "include" : limitation === "unresolved_exclude" ? "exclude" : "paths";
}

function hasUnescapedTemplate(value: string): boolean {
  return /(?:^|[^$])\$\{/.test(value);
}

function collectRawSyncPaths(
  rawPaths: unknown,
  dir: string,
  entries: Array<{ dir: string; entry: string }>,
): boolean {
  if (rawPaths === undefined || rawPaths === null) return false;
  if (Array.isArray(rawPaths)) {
    for (const entry of listAsRead(rawPaths)) entries.push({ dir, entry });
    return true;
  }
  if (typeof rawPaths === "string" && hasUnescapedTemplate(rawPaths)) {
    entries.push({ dir, entry: rawPaths });
    return true;
  }
  return false;
}

/** Every `sync.paths` entry as written, with the folder it is counted from, and whether any file sets the list. */
function writtenSyncPaths(
  sourceDocuments: readonly SourceDocument[],
  target: string | undefined,
): { entries: Array<{ dir: string; entry: string }>; defined: boolean } {
  // The CLI joins every file's `sync.paths`, then adds the target's after them: a target's list
  // doesn't replace the root's (`MergeTargetOverrides` merges `sync`, and lists are joined).
  const entries: Array<{ dir: string; entry: string }> = [];
  let defined = false;
  for (const { file, doc } of sourceDocuments) {
    const rawPaths = (doc as { sync?: { paths?: unknown } } | null)?.sync?.paths;
    if (collectRawSyncPaths(rawPaths, dirname(file), entries)) defined = true;
  }
  if (target) {
    for (const { file, doc } of sourceDocuments) {
      const targets = (doc as { targets?: Record<string, { sync?: { paths?: unknown } } | null> } | null)?.targets;
      const rawPaths = targets && Object.hasOwn(targets, target) ? targets[target]?.sync?.paths : undefined;
      if (collectRawSyncPaths(rawPaths, dirname(file), entries)) defined = true;
    }
  }
  return { entries, defined };
}

/**
 * The folder deploy uploads from: the bundle folder, or the closest folder above it that also holds
 * every `sync.paths` entry. The CLI picks it before it fills variables in, so an entry such as
 * `${var.shared}` counts as a folder with that name, wherever the variable leads
 * (`sync_infer_root.go`; seen with validate on CLI v0.299.2 and v1.34.0, 2026-12-31).
 */
export function uploadRoot(bundleRoot: string, sourceDocuments: readonly SourceDocument[], target: string): string {
  const start = resolve(bundleRoot);
  let root = start;
  for (const { dir, entry } of writtenSyncPaths(sourceDocuments, target).entries) {
    const path = resolve(dir, entry);
    let folder = start;
    while (path !== folder && !isInside(path, folder) && dirname(folder) !== folder) folder = dirname(folder);
    if (folder.length < root.length) root = folder;
  }
  return root;
}

/**
 * Inspects effective `sync.paths` for the active target (or base config in structural preview),
 * resolving entries relative to each defining YAML file's directory (#639).
 *
 * Returns a limitation classification when `sync.paths` escapes `bundleRoot` or still holds
 * an unresolved `${...}` variable; returns `undefined` when every entry is inside `bundleRoot`.
 * Entries that upload only part of it are checked: see {@link syncPathFolders}.
 */
export function inspectBundleSyncPaths(
  bundleRoot: string,
  parsedBundle: ParsedBundleConfig,
  sourceDocuments: readonly SourceDocument[],
  activeTarget?: string | null,
): UploadSyncLimitation | undefined {
  return readSyncPaths(bundleRoot, parsedBundle, sourceDocuments, activeTarget).limitation;
}

/**
 * The folders (or files) `sync.paths` uploads when, as written in the YAML files, every entry
 * is inside the bundle root and none is the root itself; otherwise `undefined`. Only from the
 * files: with a target, validate prints the paths from the sync root, so `["bundle", "common"]`
 * may be the bundle folder and `../common`, not two of its folders.
 * An empty list is no folder at all: nothing is uploaded (#1405).
 */
export function bundleSyncPathFolders(
  bundleRoot: string,
  parsedBundle: ParsedBundleConfig,
  sourceDocuments: readonly SourceDocument[],
  activeTarget?: string | null,
): string[] | undefined {
  return readSyncPaths(bundleRoot, parsedBundle, sourceDocuments, activeTarget).folders;
}

/** The folders (or files) outside the bundle folder that `sync.paths` uploads too. None when a variable in the list isn't filled in. */
export function syncPathsOutside(
  bundleRoot: string,
  parsedBundle: ParsedBundleConfig,
  sourceDocuments: readonly SourceDocument[],
  activeTarget?: string | null,
): string[] {
  return readSyncPaths(bundleRoot, parsedBundle, sourceDocuments, activeTarget).outside ?? [];
}

function readSyncPaths(
  bundleRoot: string,
  parsedBundle: ParsedBundleConfig,
  sourceDocuments: readonly SourceDocument[],
  activeTarget?: string | null,
): { limitation?: UploadSyncLimitation; outside?: string[]; folders?: string[] } {
  const root = resolve(bundleRoot);
  const rawTarget = activeTarget === undefined ? parsedBundle.bundle?.target : activeTarget;
  const target =
    typeof rawTarget === "string" && rawTarget !== "" && rawTarget !== "__bundle_inspector_probe__"
      ? rawTarget
      : undefined;

  const { entries, defined: sourceDefinesPaths } = writtenSyncPaths(sourceDocuments, target);
  // No YAML file at hand (the files weren't read): the parsed root `sync.paths`, from the root.
  // Not with a target: validate prints the paths from the sync root, which may be above the
  // bundle root (live, CLI v1.30.0: [".", "../shared"] printed as ["bundle", "shared"]).
  if (!sourceDefinesPaths && !target) collectRawSyncPaths(parsedBundle.sync?.paths, root, entries);

  // `sync.paths: []` uploads nothing (live, CLI v1.34.0, 2026-12-30, two runs; the same upload list
  // from every CLI from v0.299.0 to v1.17.0). A blank `sync.paths:` is not a list, and counts as not set.
  if (entries.length === 0) return sourceDefinesPaths ? { folders: [] } : {};

  const resolvedEntries: Array<{ dir: string; entry: string }> = [];
  for (const { dir, entry } of entries) {
    if (!hasUnescapedTemplate(entry)) {
      resolvedEntries.push({ dir, entry });
      continue;
    }
    if (!target) return { limitation: "unresolved_paths" };
    const resolved = resolveExpressionForTarget(entry, parsedBundle, target);
    if (resolved.unresolvedVariables.length === 0 && !hasUnescapedTemplate(resolved.value)) {
      resolvedEntries.push({ dir, entry: resolved.value });
      continue;
    }
    return { limitation: "unresolved_paths" };
  }

  const paths = resolvedEntries.map(({ dir, entry }) => resolve(dir, entry));
  const outside = paths.filter((path) => path !== root && !isInside(path, root));
  if (outside.length > 0) return { limitation: "outside_bundle_root", outside };
  if (!sourceDefinesPaths || paths.includes(root)) return {};
  return { folders: [...new Set(paths)] };
}

/**
 * Source file and line of the effective `sync.paths` definition, or of the `sync` list a limitation
 * is about. Several files can have that list: the one that uses the variable is meant, if one does.
 */
export function findSyncPathsLocation(
  sourceDocuments: readonly SourceDocument[],
  lineOf: (file: string, path: string) => number | undefined,
  activeTarget?: string | null,
  limitation?: UploadSyncLimitation,
): { file: string; line?: number } | undefined {
  const list = syncListOf(limitation);
  const target =
    typeof activeTarget === "string" && activeTarget !== "" && activeTarget !== "__bundle_inspector_probe__"
      ? activeTarget
      : undefined;
  type Settings = { sync?: Sync } | null | undefined;
  const written = (settingsOf: (doc: unknown) => Settings, prefix: string) =>
    sourceDocuments.flatMap(({ file, doc }) => {
      const entries: unknown = settingsOf(doc)?.sync?.[list];
      return entries === undefined || entries === null ? [] : [{ file, entries, path: `${prefix}sync.${list}` }];
    });
  const places = [
    ...(target ? written((doc) => own((doc as { targets?: Record<string, Settings> } | null)?.targets, target), `targets.${target}.`) : []),
    ...written((doc) => doc as Settings, ""),
  ];
  const usesVariable = ({ entries }: { entries: unknown }) => listAsRead(entries).some(hasUnescapedTemplate);
  const place = (limitation?.startsWith("unresolved_") ? places.find(usesVariable) : undefined) ?? places[0];
  if (!place) return undefined;
  const line = lineOf(place.file, place.path);
  return { file: place.file, ...(line !== undefined ? { line } : {}) };
}

/**
 * Whether the deploy uploads from the bundle root, as these rules assume. The CLI fills
 * in `sync.paths: ["."]` when the bundle sets none (`sync_default_path.go`, v1.24.0), so a
 * real target's output always has it (#374). Any entry that isn't the bundle root moves
 * the sync root (`sync_infer_root.go`), and the CLI then writes every entry relative to
 * the new root: `[".", "../common"]` comes back as `["<bundle folder>", "common"]`.
 * Checked with `bundle validate -o json` on a workspace, 2026-11-06. In the preview,
 * an entry in an included file is relative to that file, so `[".."]` in
 * `resources/sync.yml` reads as outside, and the rules stay off there.
 */
export function syncsFromBundleRoot(bundleRoot: string, sync?: Sync): boolean {
  const root = resolve(bundleRoot);
  return (sync?.paths ?? []).every((entry) => resolve(root, entry) === root);
}


/** `sync.include` or `sync.exclude`, each pattern cleaned as the CLI does before it matches. */
function syncList(patterns: readonly string[]): CliGitignore {
  return cliGitignore(patterns.map((pattern) => goJoin("", pattern)));
}

/**
 * Whether `sync.exclude` leaves out a file beside the bundle folder, when `sync.paths` uploads these
 * folders there. The CLI then counts from the folder above all of them, and puts the way from there
 * to the bundle folder before each pattern (`bundle sync --dry-run`, CLI v1.34.0), so `*.py` is only about
 * the bundle's own files. `sync.include` doesn't bring back what is excluded.
 */
export function syncExcludeBeside(bundleRoot: string, folders: readonly string[], exclude: readonly string[]): (absolutePath: string) => boolean {
  let top = resolve(bundleRoot);
  while (dirname(top) !== top && !folders.every((folder) => folder === top || isInside(folder, top))) top = dirname(top);
  const excluded = syncList(exclude.map((pattern) => goJoin(toPosix(relative(top, bundleRoot)), pattern)));
  return (absolutePath) => excluded.ignores(toPosix(relative(top, absolutePath)));
}

export function createSyncFilter(bundleRoot: string, sync?: Sync): SyncFilter {
  const exclusionOf = createSyncExclusion(bundleRoot, sync);
  return (absolutePath, folder) => exclusionOf(absolutePath, folder) === undefined;
}

/**
 * Like {@link createSyncFilter}, but says which rule skips a file, so an issue can
 * point at the `.gitignore` or `sync.exclude` to change.
 */
export function createSyncExclusion(
  bundleRoot: string,
  sync?: Sync,
  origins?: Readonly<Record<string, readonly SyncPatternOrigin[]>>,
  options: SyncExclusionOptions = {},
): (absolutePath: string, folder?: boolean) => SyncExclusion | undefined {
  const pathFolders = options.syncPathFolders;
  const pathsRule: SyncExclusion | undefined = pathFolders
    ? {
        rule: "sync_paths",
        paths: pathFolders.map((folder) => toPosix(relative(resolve(bundleRoot), folder))),
        // Named from the bundle root, as the other findings name their files.
        ...(options.syncPathsOrigin
          ? { origin: { ...options.syncPathsOrigin, file: toPosix(relative(resolve(bundleRoot), options.syncPathsOrigin.file)) } }
          : {}),
      }
    : undefined;
  /** Under an uploaded entry; for a folder, also one holding an uploaded entry. */
  const underSyncPaths = (path: string, folder: boolean) =>
    pathFolders!.some((entry) => path === entry || isInside(path, entry) || (folder && isInside(entry, path)));
  const gitRoot = findGitRoot(bundleRoot);
  const topDir = gitRoot && isInside(bundleRoot, gitRoot) ? gitRoot : bundleRoot;
  const gitignoreByDir = new Map<string, CliGitignore | undefined>();

  function gitignoreIn(dir: string): CliGitignore | undefined {
    if (gitignoreByDir.has(dir)) return gitignoreByDir.get(dir);
    let rules: CliGitignore | undefined;
    try {
      rules = cliGitignore(readFileSync(join(dir, ".gitignore"), "utf8"));
    } catch {
      rules = undefined;
    }
    gitignoreByDir.set(dir, rules);
    return rules;
  }

  // Ignore files that aren't committed, read once, with patterns from the top folder.
  // `.git/info/exclude` only counts in a git repository; the global file always does.
  let uncommitted: { file: string; source: "global" | "info_exclude"; rules: CliGitignore }[] | undefined;
  function uncommittedRules() {
    if (uncommitted) return uncommitted;
    const commonDir = gitRoot ? gitCommonDir(gitRoot) : undefined;
    const files: { file: string; source: "global" | "info_exclude" }[] = [];
    if (commonDir) files.push({ file: join(commonDir, "info", "exclude"), source: "info_exclude" });
    files.push({ file: globalExcludesFile(gitUserDirs(), commonDir), source: "global" });
    uncommitted = files.flatMap(({ file, source }) => {
      const text = readText(file);
      return text === undefined ? [] : [{ file, source, rules: cliGitignore(text) }];
    });
    return uncommitted;
  }

  // Unlike git, a deeper `.gitignore` cannot re-include (`!name`) a file that a
  // parent `.gitignore` skipped: the CLI skips a file if any level matches it.
  // A committed `.gitignore` is named first, as the one everyone deploying shares.
  function gitignoreMatching(
    path: string,
    folder: boolean,
  ): { gitignoreFile: string; source?: "global" | "info_exclude" } | undefined {
    const slash = folder ? "/" : "";
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      if (gitignoreIn(dir)?.ignores(toPosix(relative(dir, path)) + slash)) {
        return { gitignoreFile: join(dir, ".gitignore") };
      }
      if (dir === topDir || dirname(dir) === dir) break;
    }
    const fromTop = toPosix(relative(topDir, path)) + slash;
    const match = uncommittedRules().find(({ rules }) => rules.ignores(fromTop));
    return match ? { gitignoreFile: match.file, source: match.source } : undefined;
  }

  const alwaysSkipped = ignore().add(ALWAYS_SKIPPED);
  const included = syncList(sync?.include ?? []);
  const excluded = syncList(sync?.exclude ?? []);
  const bringsBack = (sync?.exclude ?? []).some((pattern) => pattern.startsWith("!"));
  // Each pattern alone, to name the one that left a file out: the last one that matches it,
  // as a later `!` pattern would otherwise have brought the file back.
  const excludePatterns = (sync?.exclude ?? []).filter((pattern) => !pattern.startsWith("!"))
    .map((pattern) => ({ pattern, rules: syncList([pattern]) }));
  function excludedBy(rel: string): Extract<SyncExclusion, { rule: "sync_exclude" }> {
    const pattern = excludePatterns.filter(({ rules }) => rules.ignores(rel)).at(-1)?.pattern;
    const [origin, ...alsoIn] = pattern !== undefined && origins && Object.hasOwn(origins, pattern) ? origins[pattern]! : [];
    return {
      rule: "sync_exclude",
      ...(pattern !== undefined ? { pattern } : {}),
      ...(origin ? { origin } : {}),
      ...(alsoIn.length ? { alsoIn } : {}),
    };
  }

  const linkByPath = new Map<string, boolean>();
  function isLink(path: string): boolean {
    let link = linkByPath.get(path);
    if (link === undefined) {
      try {
        link = lstatSync(path).isSymbolicLink();
      } catch {
        link = false;
      }
      linkByPath.set(path, link);
    }
    return link;
  }
  /** The file, or a folder between it and the bundle root, that is a symbolic link. */
  function linkOnTheWay(path: string): string | undefined {
    for (let current = path; isInside(current, bundleRoot); current = dirname(current)) {
      if (isLink(current)) return current;
    }
    return undefined;
  }

  // `folder`: the path is a folder, so rules written for folders (`build/`) match it too (#590).
  return (absolutePath, folder = false) => {
    if (!isInside(absolutePath, bundleRoot)) return undefined;
    const link = linkOnTheWay(absolutePath);
    if (link) return { rule: "symlink", link, folder: link !== absolutePath };
    const rel = toPosix(relative(bundleRoot, absolutePath)) + (folder ? "/" : "");
    if (alwaysSkipped.ignores(rel)) return { rule: "always" };
    // The CLI matches files, never folders: with a `!` pattern, a folder that matches can
    // still hold a file that is uploaded, so only its files can tell (#1369).
    if (excluded.ignores(rel) && !(folder && bringsBack)) return excludedBy(rel);
    if (included.ignores(rel)) return undefined;
    // The CLI uploads (files under sync.paths, less .gitignore) plus sync.include, less sync.exclude.
    if (pathsRule && !underSyncPaths(resolve(absolutePath), folder)) return pathsRule;
    for (let current = absolutePath; isInside(current, bundleRoot); current = dirname(current)) {
      const match = gitignoreMatching(current, current !== absolutePath || folder);
      if (match) return { rule: "gitignore", ...match };
    }
    return undefined;
  };
}

/**
 * Rules from the YAML folder that defines them, as the CLI rewrites them once a target is
 * picked: Go's `filepath.Join(folder, rule)`, `!` included. So `!../src/a.py` written in
 * `resources/sync.yml` becomes `resources/!../src/a.py`, which no longer re-includes anything
 * (CLI v1.30.0, 2026-12-06: the file wasn't uploaded and the run failed). The preview output
 * leaves the rules as written, so they are rewritten here; a picked target's are already.
 */
export function bundleSyncRules(bundleRoot: string, bundle: ParsedBundleConfig, files: readonly SourceDocument[]): { sync: Sync; needsTarget: boolean; limitation?: UploadSyncLimitation } {
  const rules = readSyncRules(bundleRoot, bundle, files);
  // With a target the CLI fills them in. Without one, no value is certain: a target or the environment can change it.
  const unresolved = (["include", "exclude"] as const).find((list) => listAsRead(rules.sync[list]).some(hasUnescapedTemplate));
  return unresolved ? { ...rules, limitation: `unresolved_${unresolved}` } : rules;
}

function readSyncRules(bundleRoot: string, bundle: ParsedBundleConfig, files: readonly SourceDocument[]): { sync: Sync; needsTarget: boolean } {
  const target = bundle.bundle?.target;
  const selected = target !== undefined && target !== "__bundle_inspector_probe__";
  const needsTarget = !selected && Object.values(bundle.targets ?? {}).some((settings) => settings?.sync !== undefined);
  if (selected || files.length === 0) return { sync: bundle.sync ?? {}, needsTarget };
  const include: string[] = [];
  const exclude: string[] = [];
  const paths: string[] = [];
  let found = false;
  for (const { file, doc } of files) {
    const settings = (doc as { sync?: Sync } | null)?.sync;
    if (!settings) continue;
    found = true;
    const folder = toPosix(relative(bundleRoot, dirname(file)));
    include.push(...listAsRead(settings.include).map((rule) => goJoin(folder, rule)));
    exclude.push(...listAsRead(settings.exclude).map((rule) => goJoin(folder, rule)));
    paths.push(...listAsRead(settings.paths).map((entry) => resolve(dirname(file), entry)));
  }
  const effectivePaths = paths.length ? paths : bundle.sync?.paths;
  return { sync: found ? { include, exclude, ...(effectivePaths ? { paths: effectivePaths } : {}) } : bundle.sync ?? {}, needsTarget };
}

/**
 * A list of `sync` as the CLI reads it from YAML, which can hold any value: something that isn't a
 * list is left out, so is an entry that is empty, a list or a map, and a number or `true` becomes
 * text. The CLI warns about what it leaves out (`bundle validate -o json`, CLI v1.34.0, #1351).
 */
function listAsRead(written: unknown): string[] {
  if (!Array.isArray(written)) return [];
  return written.filter((entry) => ["string", "number", "boolean"].includes(typeof entry)).map(String);
}

/** Go's `path.Join` then `Clean`: no trailing slash, and "." for nothing. */
function goJoin(folder: string, rule: string): string {
  const joined = posix.normalize(posix.join(folder || ".", rule));
  return joined.length > 1 && joined.endsWith("/") ? joined.slice(0, -1) : joined;
}

/**
 * Where each `sync.exclude` pattern is written, keyed by the pattern as the CLI reads it (see
 * {@link bundleSyncRules}): the base `sync` of every YAML file, and a picked target's `sync`.
 * A pattern written in more than one place lists each, in the order the files are read.
 */
export function syncExcludeOrigins(
  bundleRoot: string,
  files: readonly SourceDocument[],
  lineOf: (file: string, path: string) => number | undefined,
  target?: string,
): Record<string, SyncPatternOrigin[]> {
  // A pattern can be named like something every object has, such as `constructor`.
  const origins = new Map<string, SyncPatternOrigin[]>();
  for (const { file, doc } of files) {
    const folder = toPosix(relative(bundleRoot, dirname(file)));
    const shown = toPosix(relative(bundleRoot, file));
    const scopes: Array<[string, unknown]> = [["sync", (doc as { sync?: unknown } | null)?.sync]];
    if (target) {
      const targets = (doc as { targets?: Record<string, { sync?: unknown } | null> } | null)?.targets;
      if (targets && Object.hasOwn(targets, target)) scopes.push([`targets.${target}.sync`, targets[target]?.sync]);
    }
    for (const [path, settings] of scopes) {
      const exclude = (settings as Sync | null | undefined)?.exclude;
      if (!Array.isArray(exclude)) continue;
      exclude.forEach((written, index) => {
        if (typeof written !== "string") return;
        const pattern = goJoin(folder, written);
        const line = lineOf(file, `${path}.exclude[${index}]`);
        const places = origins.get(pattern) ?? [];
        places.push({ written, file: shown, ...(line !== undefined ? { line } : {}) });
        origins.set(pattern, places);
      });
    }
  }
  return Object.fromEntries(origins);
}
