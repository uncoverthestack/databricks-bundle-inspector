/**
 * What a commit has, written into a folder of our own (#1269). To see what is ahead on another
 * branch, its files are read as if it were checked out, and nothing in the user's repository or
 * folder is touched. The folder is a small repository that borrows the objects of the real one, so
 * everything that reads the files on disk reads these the same way.
 */
import { appendFile, copyFile, lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FileReason } from "./bundleDiff.js";
import { GitError, isBundleYaml, list, MAX_FILE_BYTES, must, noPrograms, placeIn, runGit, sizesOf, SMALL_FILE_BYTES } from "./gitVersions.js";

/** Needed whatever is read: how Git stores a file, and which files a deploy leaves out. */
const RULE_FILES = [".gitignore", ".gitattributes"];
/** Read line by line for the drawing. A notebook with its results can be large. */
const CODE = /\.(?:py|ipynb|sql|r|scala|sh|toml|txt)$/i;

const LINK = "120000";
const SUBMODULE = "160000";

/** So a repository with a very large number of files, or very large ones, can't fill the disk. The bundle's own folder goes first. */
const MOST_CODE_FILES = 20_000;
const MOST_CODE_BYTES = 512 * 1024 * 1024;
/** How many files are looked at together. */
const AT_ONCE = 500;

/**
 * No hook of the user's own Git settings runs here. A file whose path is longer than Windows allows
 * by default is written and read too.
 */
const SETTINGS = "[core]\n\thooksPath = .git/no-hooks\n\tlongpaths = true\n\tsplitIndex = false\n";

export interface CopyOptions {
  /** With the code of the bundle in this folder, from the repository's top. Without it, only the files a bundle is written in. */
  codeOf?: string;
  /** For the tests. */
  mostCodeFiles?: number;
}

/**
 * Writes a commit into an empty folder. A file that isn't written counts there as one a sparse
 * checkout leaves out: Git still knows what it has, so it is never taken for a removed one.
 *
 * @returns The bundle files that aren't written, and why.
 */
export async function copyCommit(repository: string, commit: string, into: string, { codeOf, mostCodeFiles = MOST_CODE_FILES }: CopyOptions = {}): Promise<Map<string, FileReason>> {
  const gitPath = async (name: string) => path.resolve(repository, (await must(repository, ["rev-parse", "--git-path", name])).toString("utf8").replace(/\r?\n$/, ""));
  const [objects, exclude, shallow] = await Promise.all([gitPath("objects"), gitPath("info/exclude"), gitPath("shallow")]);
  // Making the repository can already start a hook, before its own settings are there.
  await must(into, [...(await noPrograms(into)), "init", "-q", "--template="], undefined, { GIT_DEFAULT_HASH: commit.length === 64 ? "sha256" : "sha1" });
  await appendFile(path.join(into, ".git", "config"), SETTINGS);
  await mkdir(path.join(into, ".git", "objects", "info"), { recursive: true });
  await writeFile(path.join(into, ".git", "objects", "info", "alternates"), `${objects.split(path.sep).join("/")}\n`);
  await mkdir(path.join(into, ".git", "info"), { recursive: true });
  // A repository can have neither. The second says where the history ends in a clone without all of it.
  await copyFile(exclude, path.join(into, ".git", "info", "exclude")).catch(() => undefined);
  await copyFile(shallow, path.join(into, ".git", "shallow")).catch(() => undefined);
  // Its own settings can bring in more of the user's: some are only for certain folders.
  const withoutPrograms = await noPrograms(into);
  await must(into, [...withoutPrograms, "update-ref", "--no-deref", "HEAD", commit]);
  await must(into, [...withoutPrograms, "read-tree", commit]);

  const names = await must(into, ["ls-files", "-z"]);
  const entries = list(await must(into, ["ls-files", "-z", "-s"])).map((entry) => {
    const tab = entry.indexOf("\t");
    const [mode, id] = entry.slice(0, tab).split(" ");
    return { name: entry.slice(tab + 1), mode: mode!, id: id! };
  });
  const files = entries.filter(({ mode }) => mode !== SUBMODULE);
  // A submodule that isn't there would look removed.
  for (const { name, mode } of entries) if (mode === SUBMODULE && placeIn(into, name) !== undefined) await mkdir(path.join(into, ...name.split("/")), { recursive: true });

  const sizes = await sizesOf(into, [...new Set(files.map(({ id }) => id))]);
  const written = new Set<string>();
  const leftOut = new Map<string, FileReason>();
  const code: { name: string; size: number }[] = [];
  for (const { name, mode, id } of files) {
    const size = sizes.get(id);
    // Not in this clone: nothing is downloaded.
    if (size === undefined) {
      if (isBundleYaml(name)) leftOut.set(name, "notDownloaded");
    } else if (mode === LINK || RULE_FILES.includes(path.posix.basename(name)) || isBundleYaml(name)) {
      if (size <= MAX_FILE_BYTES) written.add(name);
      else if (isBundleYaml(name)) leftOut.set(name, "tooLarge");
    } else if (codeOf !== undefined && size <= (CODE.test(name) ? MAX_FILE_BYTES : SMALL_FILE_BYTES)) code.push({ name, size });
  }
  const isOwn = ({ name }: { name: string }) => codeOf === "" || name.startsWith(`${codeOf}/`);
  let bytes = 0;
  for (const { name, size } of [...code.filter(isOwn), ...code.filter((file) => !isOwn(file))].slice(0, mostCodeFiles)) {
    if ((bytes += size) > MOST_CODE_BYTES) break;
    written.add(name);
  }

  // Git goes on after a file it can't write, such as one with a name Windows doesn't allow.
  const { stderr } = await runGit(into, [...withoutPrograms, "checkout-index", "-z", "--stdin", "-u", "-f"], [...written].join("\0"));
  const isThere = await areThere(into, [...written]);
  if (written.size > 0 && isThere.length === 0) throw new GitError(stderr || "git checkout-index failed");
  // All of them first, in Git's own bytes: a name that isn't UTF-8 can't be asked for from here.
  // Git reads the files it has just written once more here, which would start a filter's program too.
  await must(into, [...withoutPrograms, "update-index", "--skip-worktree", "-z", "--stdin"], names);
  await must(into, [...withoutPrograms, "update-index", "--no-skip-worktree", "-z", "--stdin"], isThere.join("\0"));
  return leftOut;
}

async function areThere(folder: string, names: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (let at = 0; at < names.length; at += AT_ONCE) {
    await Promise.all(
      names.slice(at, at + AT_ONCE).map(async (name) => {
        if (await lstat(path.join(folder, ...name.split("/"))).catch(() => undefined)) found.push(name);
      }),
    );
  }
  return found;
}
