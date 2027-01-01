import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isAtLeastVersion } from "../../databricksCli/parsing.js";
import { resolveCurrentDatabricksCli, type VerifiedDatabricksCli } from "../../databricksCli/validateDatabricksCli.js";
import { selectBundleRoots } from "../bundleDiscovery.js";
import { parseBundleYaml } from "../bundleYaml.js";
import { hasGlobCharacters, includeSelects } from "../goGlob.js";
import { BUNDLE_FILE_NAMES, includeEntriesOf } from "../includeFiles.js";
import { cliNotFoundMessage } from "../validateBundle.js";
import {
  BUNDLE_DIFF_SCHEMA_VERSION,
  type BundleDiff,
  type CannotCompare,
  type ChangedFile,
  type DiffVersion,
  type FileReason,
} from "./bundleDiff.js";
import { copyCommit } from "./commitCopy.js";
import { compareVersions } from "./compareVersions.js";
import {
  bundleFilesOnDisk,
  changedFiles,
  commitOf,
  copyFilesOnDisk,
  folderInRepository,
  GitError,
  ignoredByGit,
  lastCommit,
  lineCounts,
  linksOnDisk,
  placeIn,
  readOldFiles,
  repositoryRoot,
  startingPoint,
  trackedOffLimits,
  untrackedOffLimits,
  writeOldFiles,
  type OldFiles,
} from "./gitVersions.js";
import { loadVersion, rootFileIn, type Loaded } from "./loadVersion.js";
import { isRecord, type BundleVersion } from "./resolvedResources.js";
import { uploadRules } from "./uploadedFiles.js";

/**
 * From v1.20.0 there is no Terraform engine, so one way of deploying to describe. From v1.26.0 the
 * CLI also prints every setting written as `false`: before, adding one looked like no change.
 */
const OLDEST_CLI_FOR_DIFF = "v1.26.0";

export interface CompareOptions {
  /** The folder with `databricks.yml`. */
  bundleRoot: string;
  /** Compare with where the work split from this branch, such as `origin/develop`, instead of what `startingPoint` finds. */
  branch?: string;
  /** Compare with this commit instead: `HEAD` for what isn't committed yet. */
  commit?: string;
  /** Compare what this commit has instead of the files on disk, as if its branch were checked out. Needs `commit`. */
  newCommit?: string;
  /** The `cliPath` setting. */
  cliPath?: string;
  /** Told of the temporary folder the older version is put in. It is removed at the end; a program that can be stopped before that removes it itself. */
  onTempFolder?: (folder: string) => void;
}

export interface Compared {
  diff: BundleDiff;
  /** Only when they were compared. */
  versions?: Record<DiffVersion, BundleVersion>;
  /** As the CLI prints it: what a notebook is depends on it. */
  cliVersion?: string;
  /** The commit the old version is from, once it is found: also when the two couldn't be compared. */
  oldCommit?: string;
  /** The commit the new version is from, when it isn't the files on disk. */
  newCommit?: string;
  /** Why the new version doesn't load, when the comparison had already stopped at the old one. */
  brokenNow?: NotLoaded;
}

type NotLoaded = Extract<CannotCompare, { code: "notLoaded" }>;

/** Stops the comparison with the reason, from any depth. */
class Stop extends Error {
  constructor(
    readonly reason: CannotCompare,
    readonly brokenNow?: NotLoaded,
  ) {
    super(reason.code);
  }
}

const DEVELOPMENT_BUILD = /^v0\.0\.0-dev/;

async function findCli(cliPath: string | undefined): Promise<VerifiedDatabricksCli> {
  const cli = await resolveCurrentDatabricksCli(cliPath);
  if (!cli.ok) throw new Stop({ code: "noCli", message: cliNotFoundMessage(cli) });
  const version = cli.versionOutput;
  if (version === undefined || !(DEVELOPMENT_BUILD.test(version) || isAtLeastVersion(version, OLDEST_CLI_FOR_DIFF))) {
    throw new Stop({ code: "cliTooOld", ...(version !== undefined ? { version } : {}), needed: OLDEST_CLI_FOR_DIFF });
  }
  return cli;
}

async function findOldCommit(folder: string, { branch, commit }: CompareOptions): Promise<{ branch?: string; commit: string }> {
  const head = await lastCommit(folder);
  if (!head) throw new Stop({ code: "noCommits" });
  if (commit !== undefined) {
    const found = await commitOf(folder, commit);
    if (!found) throw new Stop({ code: "noBranch", branch: commit, lastCommit: head });
    return { commit: found };
  }
  const start = await startingPoint(folder, branch);
  if (start.commit !== undefined) return start;
  const asked = start.branch ?? branch;
  throw new Stop(
    start.branch !== undefined
      ? { code: "noCommonCommit", branch: start.branch, lastCommit: head }
      : { code: "noBranch", ...(asked !== undefined ? { branch: asked } : {}), lastCommit: head },
  );
}

/** A file's path from the repository's top. */
const fromTop = (folder: string, file: string) => path.posix.normalize(path.posix.join(folder, file));

/** An empty folder for a copy, far enough down that `../` in an include can't reach another program's files. */
async function copyFolder(temp: string, name: string): Promise<string> {
  const folder = path.join(temp, name, ...Array.from({ length: 12 }, () => "_"));
  await mkdir(folder, { recursive: true });
  return folder;
}

/** Whether a bundle file says that it is another bundle than `name`. Not so when a variable or a folder of its own decides where it is deployed. */
function isOtherBundle(text: string, name: string): boolean {
  if (/\b(?:root|state)_path\b/.test(text)) return false;
  let parsed: unknown;
  try {
    parsed = parseBundleYaml(text);
  } catch {
    return false;
  }
  const written = isRecord(parsed) && isRecord(parsed.bundle) ? parsed.bundle.name : undefined;
  return typeof written === "string" && !written.includes("${") && written !== name;
}

/**
 * The bundle files the old version had that are gone now, in any folder: a bundle that wasn't in its
 * folder before may be one of them, moved (#1261). A deploy goes by the bundle's name and not by its
 * folder, so a file with another name in it is left out.
 */
async function goneBundles(root: string, { files, offLimits, notRead, read }: OldFiles, notOnDisk: ReadonlyMap<string, FileReason>, name: unknown): Promise<string[]> {
  const isHere = (file: string) => notOnDisk.has(file) || existsSync(path.join(root, ...file.split("/")));
  const bundleFiles = [...files.keys()].filter((file) => BUNDLE_FILE_NAMES.includes(path.posix.basename(file)));
  const gone = selectBundleRoots(bundleFiles, Infinity).flatMap((folder) => {
    const both = BUNDLE_FILE_NAMES.map((file) => fromTop(folder, file));
    return both.some(isHere) ? [] : both.filter((file) => files.has(file)).slice(0, 1);
  });
  if (typeof name !== "string") return gone;
  const readable = gone.filter((file) => !offLimits.has(file) && !notRead.includes(file));
  const texts = await read(readable.map((file) => files.get(file)!));
  const others = new Set(readable.filter((_, index) => isOtherBundle(texts[index]!.toString("utf8"), name)));
  return gone.filter((file) => !others.has(file));
}

async function compare(options: CompareOptions, temp: string, onOldCommit: (commit: string) => void, notWritten: ReadonlyMap<string, FileReason> = new Map()): Promise<Compared> {
  const { bundleRoot } = options;
  // Before Git is asked: in a folder that is gone, starting any program fails as if it weren't installed.
  const rootFile = rootFileIn((name) => existsSync(path.join(bundleRoot, name)));
  if (!rootFile) throw new Stop({ code: "noBundle", version: "new" });
  const cli = await findCli(options.cliPath);
  const [root, folder] = await Promise.all([repositoryRoot(bundleRoot), folderInRepository(bundleRoot)]);
  const base = await findOldCommit(bundleRoot, options);
  onOldCommit(base.commit);

  const [oldFiles, tracked, onDisk] = await Promise.all([
    readOldFiles(root, base.commit, folder, temp),
    trackedOffLimits(root).then((found) => new Map([...found].map(([file, reason]) => [file, notWritten.get(file) ?? reason] as const))),
    loadVersion("new", bundleRoot, root, cli, temp),
  ]);
  const usedNow = onDisk.ok ? onDisk.files.map((file) => fromTop(folder, file)) : [fromTop(folder, rootFile)];
  // A file the comparison can't have both versions of is left out of both: on one side only, its
  // resources would look added or removed.
  const offLimits = new Map<string, FileReason>([...oldFiles.offLimits, ...tracked, ...(await untrackedOffLimits(root, usedNow, tracked))]);
  // A folder that was a link: which files it had isn't known, so none of today's can be called new.
  const isBehind = (file: string, name: string) => file.startsWith(`${name}/`) || includeSelects(name, file);
  for (const file of usedNow) {
    const stop = oldFiles.stoppedAt.find((name) => isBehind(file, name));
    if (stop !== undefined && !offLimits.has(file)) offLimits.set(file, oldFiles.offLimits.get(stop)!);
  }
  const loadWithout = async (leftOut: Iterable<string>, name: string): Promise<Loaded> => {
    const copy = await copyFolder(temp, name);
    await copyFilesOnDisk(root, onDisk.ok ? usedNow : await bundleFilesOnDisk(root), leftOut, copy);
    return loadVersion("new", path.join(copy, folder), copy, cli, temp);
  };
  /**
   * The new version. The files on disk are read where they are, unless one is left out. A sparse
   * checkout can also fail there only because a file isn't on disk.
   */
  const loadNow = async (used: ReadonlySet<string>): Promise<Loaded> => {
    const needsCopy = [...used].some((file) => offLimits.has(file)) || (!onDisk.ok && (notWritten.size > 0 || [...tracked.values()].includes("notOnDisk")));
    return needsCopy ? loadWithout(offLimits.keys(), "new") : onDisk;
  };
  /**
   * Why the bundle doesn't load now, whatever its old version is. No reason when that is only for a
   * file that isn't on disk as it really is: not in this checkout, or stored through a filter.
   */
  const whyBrokenNow = async (): Promise<NotLoaded | undefined> => {
    if (onDisk.ok) return undefined;
    const notWhole = [...offLimits].flatMap(([file, reason]) => (notWritten.has(file) || reason === "notOnDisk" || reason === "gitFilter" ? [file] : []));
    if (notWhole.includes(fromTop(folder, rootFile))) return undefined;
    const now = notWhole.length > 0 ? await loadWithout(notWhole, "whole") : onDisk;
    return !now.ok && now.reason.code === "notLoaded" ? now.reason : undefined;
  };
  /** Stops before the new version is looked at. That the bundle doesn't load now is still said. */
  const stopAtOld = async (reason: CannotCompare): Promise<Stop> => new Stop(reason, await whyBrokenNow());
  for (const name of BUNDLE_FILE_NAMES) {
    const file = fromTop(folder, name);
    const reason = offLimits.get(file);
    if (reason) throw await stopAtOld({ code: "file", file, reason });
  }
  if (!rootFileIn((name) => oldFiles.files.has(fromTop(folder, name)))) {
    const movedFrom = await goneBundles(root, oldFiles, tracked, onDisk.ok ? onDisk.version.config.bundle?.name : undefined);
    throw await stopAtOld({ code: "noBundle", version: "old", ...(movedFrom.length > 0 ? { movedFrom } : {}) });
  }

  const oldCopy = await copyFolder(temp, "old");
  await writeOldFiles(oldFiles, offLimits.keys(), oldCopy);
  const old = await loadVersion("old", path.join(oldCopy, folder), oldCopy, cli, temp);
  if (!old.ok) throw await stopAtOld(old.reason);

  const used = new Set([...usedNow, ...old.files.map((file) => fromTop(folder, file))]);
  const now = await loadNow(used);
  if (!now.ok) throw new Stop(now.reason);
  // It can load without the files that are left out, and not as it is.
  const broken = await whyBrokenNow();
  if (broken) throw new Stop(broken);
  for (const file of now.files) used.add(fromTop(folder, file));

  // Such a folder is named itself when none of the files behind it is.
  const isHidden = (name: string) => oldFiles.stoppedAt.includes(name) && ![...offLimits.keys()].some((file) => used.has(file) && isBehind(file, name));
  const changed = await changedFiles(root, base.commit);
  const inRepository = changed.filter(({ file }) => !used.has(file));
  const fromBundle = (file: string) => path.posix.relative(folder, file);
  const bundleFiles = changed.flatMap(({ file, change }) => (used.has(file) && !offLimits.has(file) && change !== "changed" ? [{ file: fromBundle(file), change }] : []));
  const compared = compareVersions({
    old: old.version,
    new: now.version,
    cliVersion: cli.versionOutput !== undefined && !DEVELOPMENT_BUILD.test(cli.versionOutput) ? cli.versionOutput : undefined,
    leftOut: [...offLimits].filter(([file]) => used.has(file) || isHidden(file)).map(([file, reason]) => ({ file, reason })),
    changedFiles: inRepository.map((changed) => ({ ...changed, file: fromBundle(changed.file) })),
    links: await linksOnDisk(root, folder, inRepository.flatMap(({ file, change }) => (change === "added" ? [file] : []))),
    notUploaded: uploadRules(bundleRoot, now.version),
  });
  const code = compared.notAnalyzed.flatMap((entry) => (entry.code === "codeFiles" ? entry.files : []));
  const counts = await lineCounts(root, base.commit, [...compared.files, ...code].map((changed) => ({ ...changed, file: fromTop(folder, changed.file) })));
  const counted = (files: readonly ChangedFile[]) =>
    files.map((changed) => {
      const lines = counts.get(fromTop(folder, changed.file));
      return lines ? { ...changed, lines } : changed;
    });
  return {
    diff: {
      schemaVersion: BUNDLE_DIFF_SCHEMA_VERSION,
      status: "compared",
      base,
      ...compared,
      files: counted(compared.files),
      ...(bundleFiles.length > 0 ? { bundleFiles } : {}),
      notAnalyzed: compared.notAnalyzed.map((entry) => (entry.code === "codeFiles" ? { ...entry, files: counted(entry.files) } : entry)),
    },
    versions: { old: old.version, new: now.version },
    ...(cli.versionOutput !== undefined ? { cliVersion: cli.versionOutput } : {}),
    oldCommit: base.commit,
  };
}

/**
 * What changed in a bundle since the current branch started, as a pull request compares: the files
 * on disk now, saved but not necessarily committed, against the last commit shared with the branch
 * it was made from. Reads only: nothing in the repository or the workspace is written, nothing is
 * downloaded, no code in the bundle runs, and no sign-in is needed.
 */
export async function compareWithGit(options: CompareOptions): Promise<BundleDiff> {
  return (await compareToDraw(options)).diff;
}

/** A folder of ours with what a commit has. The bundle in it can be missing: the commit then doesn't have it. */
export async function commitFolder(bundleRoot: string, commit: string, temp: string, withCode = false): Promise<{ root: string; bundleRoot: string; folder: string; notWritten: Map<string, FileReason> }> {
  // As Git and Node name it, so a path in it is always written the same way.
  const root = await copyFolder(await realpath(temp), "commit");
  const folder = await folderInRepository(bundleRoot);
  const notWritten = await copyCommit(bundleRoot, commit, root, withCode ? { codeOf: folder } : {});
  const copy = { root, bundleRoot: path.join(root, ...folder.split("/")), folder, notWritten };
  await addIgnoredIncludes(bundleRoot, copy);
  return copy;
}

/**
 * A file that Git ignores stays where it is when another branch is checked out. When `include` names
 * it, the bundle doesn't load without it. Its text is never compared, so an empty one will do.
 */
async function addIgnoredIncludes(bundleRoot: string, copy: { root: string; bundleRoot: string; folder: string }): Promise<void> {
  const rootFile = rootFileIn((name) => existsSync(path.join(copy.bundleRoot, name)));
  if (!rootFile) return;
  const names = includeEntriesOf(await readFile(path.join(copy.bundleRoot, rootFile), "utf8")).filter(
    (entry) => !hasGlobCharacters(entry) && !existsSync(path.join(copy.bundleRoot, entry)) && existsSync(path.join(bundleRoot, entry)),
  );
  const places = (await Promise.all(names.map((entry) => realPlaceIn(copy.root, fromTop(copy.folder, entry))))).flatMap((place) => place ?? []);
  for (const name of await ignoredByGit(copy.root, places)) {
    const file = placeIn(copy.root, name)!;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "");
  }
}

/** Where a file that isn't there yet would go, links followed. Nothing when that is outside the folder: a commit can hold a link to anywhere. */
async function realPlaceIn(root: string, name: string): Promise<string | undefined> {
  const file = placeIn(root, name);
  if (file === undefined) return undefined;
  let there = path.dirname(file);
  while (there !== root && !(await lstat(there).catch(() => undefined))) there = path.dirname(there);
  const real = await realpath(there).catch(() => undefined);
  if (real === undefined) return undefined;
  const place = path.relative(root, path.join(real, path.relative(there, file))).split(path.sep).join("/");
  return placeIn(root, place) === undefined ? undefined : place;
}

/** The same, with the two versions a view needs to draw what changed (`versionToDraw`). They hold secrets: never send them on. */
export async function compareToDraw(options: CompareOptions): Promise<Compared> {
  let oldCommit: string | undefined;
  const cannotCompare = (reason: CannotCompare, brokenNow?: NotLoaded): Compared => ({
    diff: { schemaVersion: BUNDLE_DIFF_SCHEMA_VERSION, status: "cannotCompare", reason },
    ...(oldCommit !== undefined ? { oldCommit } : {}),
    ...(brokenNow ? { brokenNow } : {}),
  });
  const { newCommit, ...asked } = options;
  const temp = await mkdtemp(path.join(os.tmpdir(), "databricks-bundle-inspector-diff-"));
  options.onTempFolder?.(temp);
  try {
    if (newCommit === undefined) return await compare(options, temp, (commit) => (oldCommit = commit));
    const { bundleRoot, folder, notWritten } = await commitFolder(options.bundleRoot, newCommit, temp);
    for (const file of BUNDLE_FILE_NAMES.map((name) => fromTop(folder, name))) {
      const reason = notWritten.get(file);
      if (reason) throw new Stop({ code: "file", file, reason });
    }
    return { ...(await compare({ ...asked, bundleRoot }, temp, (commit) => (oldCommit = commit), notWritten)), newCommit };
  } catch (error) {
    if (error instanceof Stop) return cannotCompare(error.reason, error.brokenNow);
    if (error instanceof GitError) return cannotCompare({ code: "noGit", message: error.message });
    throw error;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
