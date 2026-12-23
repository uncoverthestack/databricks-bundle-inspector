import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChangedFile, FileReason } from "./bundleDiff.js";

/** The kinds of file a bundle's configuration can be written in. */
const BUNDLE_YAML = ["*.yml", "*.yaml", "*.json"];
function isBundleYaml(file: string): boolean {
  return /\.(?:ya?ml|json)$/i.test(file);
}

const GIT_TIMEOUT_MS = 30_000;
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024;

export class GitError extends Error {}

interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/**
 * Git reads only: no command here writes to the repository, its settings or its index. Nothing is
 * downloaded either, so a partial clone reports a missing file instead of fetching it, and no
 * program the repository's settings name is started.
 */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Set while a Git hook runs, and would point these commands at another repository or index.
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]) delete env[name];
  return {
    ...env,
    GIT_NO_LAZY_FETCH: "1",
    // The same for a Git older than that setting: no way to reach a server is allowed.
    GIT_ALLOW_PROTOCOL: "none",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };
}

function runGit(cwd: string, args: readonly string[], input?: string): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-c", "core.fsmonitor=false", ...args], { cwd, env: gitEnv(), timeout: GIT_TIMEOUT_MS, windowsHide: true });
    const out: Buffer[] = [];
    let size = 0;
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_GIT_OUTPUT_BYTES) child.kill();
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 10_000) stderr += chunk.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(new GitError(error.code === "ENOENT" ? "Git was not found on this computer." : error.message)),
    );
    child.on("close", (code) => {
      if (code === null) reject(new GitError(`Git was stopped before it finished: git ${args[0]}`));
      else resolve({ code, stdout: Buffer.concat(out), stderr: stderr.trim() });
    });
    // Git may stop reading early; the exit code says why.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/** What Git printed, or nothing when it said no. */
async function ask(cwd: string, ...args: string[]): Promise<string | undefined> {
  const { code, stdout } = await runGit(cwd, args);
  const text = stdout.toString("utf8").trim();
  return code === 0 && text !== "" ? text : undefined;
}

async function must(cwd: string, args: readonly string[], input?: string): Promise<Buffer> {
  const { code, stdout, stderr } = await runGit(cwd, args, input);
  if (code !== 0) throw new GitError(stderr || `git ${args[0]} failed`);
  return stdout;
}

const list = (output: Buffer) => output.toString("utf8").split("\0").filter((entry) => entry !== "");

/** The top folder of the repository a folder is in, as Git writes it. */
export async function repositoryRoot(folder: string): Promise<string> {
  return path.resolve((await must(folder, ["rev-parse", "--show-toplevel"])).toString("utf8").replace(/\r?\n$/, ""));
}

/** The bundle folder from the repository's top, with `/`: empty at the top. Asked from Git, so links and letter case don't matter. */
export async function folderInRepository(folder: string): Promise<string> {
  return (await must(folder, ["rev-parse", "--show-prefix"])).toString("utf8").replace(/\r?\n$/, "").replace(/\/$/, "");
}

export async function lastCommit(folder: string): Promise<string | undefined> {
  return ask(folder, "rev-parse", "-q", "--verify", "HEAD^{commit}");
}

export async function commitOf(folder: string, ref: string): Promise<string | undefined> {
  // A name that starts with a dash would be read as an option.
  return ref.startsWith("-") ? undefined : ask(folder, "rev-parse", "-q", "--verify", `${ref}^{commit}`);
}

const checkedOutBranch = (folder: string) => ask(folder, "symbolic-ref", "-q", "--short", "HEAD");

/** The servers this repository knows, `origin` first: people call theirs `upstream` or `azure` too. */
async function serverNames(folder: string): Promise<string[]> {
  const names = (await ask(folder, "remote"))?.split("\n") ?? [];
  return [...names.filter((name) => name === "origin"), ...names.filter((name) => name !== "origin")];
}

/** What Git's own log of a branch, or of HEAD, says happened: the entries that match, the newest first. */
async function gitLog(folder: string, ref: string, pattern: string): Promise<string[]> {
  return (await ask(folder, "reflog", "show", "--format=%gs", `--grep-reflog=${pattern}`, ref, "--"))?.split("\n") ?? [];
}

export interface Branch {
  /** `develop`, or `origin/develop` for the one on the server. */
  name: string;
  /** Its full name in Git, which no tag can share. */
  ref: string;
  isOnServer: boolean;
}

const branchOf = (ref: string): Branch => ({ name: ref.replace(/^refs\/(?:heads|remotes)\//, ""), ref, isOnServer: ref.startsWith("refs/remotes/") });

/**
 * The branch the current one was made from: VS Code's record in the Git settings, then Git's own log
 * of how the branch was made. The steps of `getBranchBase` in VS Code's Git extension, but nothing is
 * written, and the branch's own copy on the server is never the answer: after a second clone, Git's
 * log names exactly that, and the comparison would say nothing changed. A branch the server never had
 * is an answer too, as in a repository without a server.
 */
async function recordedBase(folder: string, branch: string, servers: readonly string[]): Promise<Branch | undefined> {
  const existing = async (ref: string) => ((await ask(folder, "rev-parse", "-q", "--verify", ref)) ? branchOf(ref) : undefined);
  const onServer = async (name: string | undefined) => (!name || servers.some((server) => name === `${server}/${branch}`) ? undefined : existing(`refs/remotes/${name}`));
  /** A branch as Git's log names it: its copy on the server, or the branch itself when it never had one. */
  const named = async (name: string) => {
    const upstream = await onServer(await ask(folder, "rev-parse", "--abbrev-ref", `${name}@{upstream}`));
    if (upstream || name === branch) return upstream;
    // Merged and deleted on the server: what is left here is out of date.
    return (await ask(folder, "config", "--get", `branch.${name}.merge`)) ? undefined : existing(`refs/heads/${name}`);
  };

  const recorded = await onServer(await ask(folder, "config", "--get", `branch.${branch}.vscode-merge-base`));
  if (recorded) return recorded;

  const created = await gitLog(folder, `refs/heads/${branch}`, "branch: Created from *.");
  const from = created.length === 1 ? /Created from (.*)$/.exec(created[0]!)?.[1] : undefined;
  if (!from) return undefined;
  if (from !== "HEAD") return (await onServer(from.replace(/^refs\/remotes\//, ""))) ?? named(from.replace(/^refs\/heads\//, ""));
  // Made from whatever was checked out: the last switch to this branch says what that was.
  const switches = (await gitLog(folder, "HEAD", "checkout: moving from .* to .*")).filter((line) => line.endsWith(` to ${branch}`));
  const previous = /moving from (\S+) to /.exec(switches.at(-1) ?? "")?.[1];
  return previous ? named(previous) : undefined;
}

/** The branch each server says is its first, such as `refs/remotes/origin/trunk`. */
const serverDefaults = async (folder: string, servers: readonly string[]) =>
  (await Promise.all(servers.map((server) => ask(folder, "symbolic-ref", "-q", `refs/remotes/${server}/HEAD`)))).filter((ref) => ref !== undefined);

/**
 * What a branch is compared with when nobody picked: the branch Git recorded that it was made from,
 * else `main` or `master`. With neither there is no answer, and one is asked for: no other name is a
 * safe guess. A branch made from no other is compared with its copy on the server, or with its last
 * commit when there is none.
 */
async function defaultBase(folder: string, current: string | undefined, servers: readonly string[]): Promise<Branch | "lastCommit" | undefined> {
  const recorded = current === undefined ? undefined : await recordedBase(folder, current, servers);
  if (recorded) return recorded;
  const own = `refs/heads/${current}`;
  const usual = ["main", "master"].flatMap((name) => servers.map((server) => `refs/remotes/${server}/${name}`));
  for (const ref of [...usual, "refs/heads/main", "refs/heads/master"]) {
    if (await commitOf(folder, ref)) return ref === own ? "lastCommit" : branchOf(ref);
  }
  if (current === undefined) return undefined;

  const copies = servers.map((server) => `refs/remotes/${server}/${current}`);
  const [branches, defaults, first] = await Promise.all([otherBranches(folder), serverDefaults(folder, servers), gitLog(folder, own, "commit (initial).*")]);
  const isMadeFromNone = first.length > 0 || defaults.some((ref) => copies.includes(ref)) || branches.every(({ ref }) => copies.includes(ref));
  return isMadeFromNone ? (branches.find(({ ref }) => copies.includes(ref)) ?? "lastCommit") : undefined;
}

/** With a commit and no branch, the start is the last commit: this branch was made from no other. */
type StartingPoint = { branch?: string; commit: string } | { branch?: string; commit?: undefined };

/** The commit where the branch started, as a pull request compares: the last one it shares with the branch it came from. */
export async function startingPoint(folder: string, chosen?: string): Promise<StartingPoint> {
  let base = chosen !== undefined ? { name: chosen, ref: chosen } : undefined;
  if (!base) {
    const [head, current, servers] = await Promise.all([lastCommit(folder), checkedOutBranch(folder), serverNames(folder)]);
    const found = head === undefined ? undefined : await defaultBase(folder, current, servers);
    if (head !== undefined && found === "lastCommit") return { commit: head };
    if (found !== "lastCommit") base = found;
  }
  if (!base || !(await commitOf(folder, base.ref))) return {};
  const commit = (await ask(folder, "merge-base", base.ref, "HEAD"))?.split("\n")[0];
  return { branch: base.name, ...(commit ? { commit } : {}) };
}

/** Enough to have the right one among them. Every branch is in the list "another branch" opens. */
const BRANCHES_TO_OFFER = 4;

export interface BranchStart {
  /** The branch the work is compared with, as people say it: `trunk` for `origin/trunk`. Not known when Git has no record of it and there is no `main` or `master`. */
  branch?: string;
  /** Its full name in Git. */
  ref?: string;
  /** The checked-out branch was made from it. Not so on that branch itself, or with no branch checked out. */
  leftIt: boolean;
  /** The checked-out branch was made from no other, and the server has no copy of it: the last commit is the start. */
  isLastCommit?: true;
  /** The checked-out branch. */
  current?: string;
  /** Other branches to offer, by the names people say: the server's first one, then the last one worked on. */
  others: Branch[];
}

/** What `startingPoint` compares with, and what else could be, in the words a menu needs. */
export async function branchStart(folder: string): Promise<BranchStart> {
  const [head, current, servers] = await Promise.all([lastCommit(folder), checkedOutBranch(folder), serverNames(folder)]);
  if (head === undefined) return { leftIt: false, others: [] };
  const [base, branches, defaults] = await Promise.all([defaultBase(folder, current, servers), otherBranches(folder), serverDefaults(folder, servers)]);
  const short = ({ name, isOnServer }: Branch) => {
    const server = isOnServer ? servers.find((candidate) => name.startsWith(`${candidate}/`)) : undefined;
    return server === undefined ? name : name.slice(server.length + 1);
  };
  const baseName = base === undefined || base === "lastCommit" ? undefined : short(base);
  // One entry for a branch and its copy on the server, which is where a pull request goes.
  const byName = new Map<string, Branch>();
  const first = branches.filter(({ ref }) => defaults.includes(ref));
  for (const branch of [...first, ...branches]) {
    const name = short(branch);
    if (name === current || name === baseName) continue;
    if (!byName.get(name)?.isOnServer) byName.set(name, { ...branch, name });
  }
  return {
    ...(current !== undefined ? { current } : {}),
    leftIt: baseName !== undefined && current !== undefined && current !== baseName,
    // On `main`, `origin/main` is another thing: what isn't pushed yet is the difference.
    ...(base === "lastCommit" ? { isLastCommit: true as const } : base ? { branch: baseName === current ? base.name : baseName!, ref: base.ref } : {}),
    others: [...byName.values()].slice(0, BRANCHES_TO_OFFER),
  };
}

/** Every branch but the one checked out, the last one worked on first. */
export async function otherBranches(folder: string): Promise<Branch[]> {
  const current = await ask(folder, "symbolic-ref", "-q", "HEAD");
  const found = (await ask(folder, "for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(symref)", "refs/heads", "refs/remotes")) ?? "";
  return found.split("\n").flatMap((line) => {
    const [ref = "", pointsTo] = line.split("\0");
    // `origin/HEAD` is another name for one of the others.
    return ref === "" || pointsTo || ref === current ? [] : [branchOf(ref)];
  });
}

/** Git's own log of what was checked out here: it grows with every commit, switch, merge and pull. */
export async function headLog(folder: string): Promise<string | undefined> {
  const file = await ask(folder, "rev-parse", "--git-path", "logs/HEAD");
  return file === undefined ? undefined : path.resolve(folder, file);
}

/** A file as one commit has it, from the bundle folder. Nothing when it wasn't there. */
export async function oldFile(folder: string, commit: string, file: string): Promise<Buffer | undefined> {
  const name = path.posix.join(await folderInRepository(folder), file);
  if (name === ".." || name.startsWith("../")) return undefined;
  const output = await must(folder, ["cat-file", "--batch", "--follow-symlinks"], `${commit}:${name}\n`);
  const end = output.indexOf(0x0a);
  const size = / blob (\d+)$/.exec(output.subarray(0, end).toString("utf8"))?.[1];
  return size === undefined ? undefined : output.subarray(end + 1, end + 1 + Number(size));
}

interface OldFile {
  /** From the repository's top, with `/`. */
  name: string;
  link: boolean;
  id: string;
}

/** The YAML and JSON files, and the links, one commit has. */
interface OldFiles {
  files: OldFile[];
  /** Files Git can't give the text of, and why. */
  offLimits: Map<string, FileReason>;
  contents: Map<string, Buffer>;
}

/** Files stored through a filter (Git LFS, git-crypt): what Git has isn't what is on disk. */
async function filtered(root: string, files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const fields = list(await must(root, ["check-attr", "-z", "--stdin", "filter"], files.join("\0")));
  return fields.flatMap((name, index) => (index % 3 === 0 && !["unspecified", "unset", ""].includes(fields[index + 2] ?? "") ? [name] : []));
}

/** Whether a link, from the file's folder, stays inside the repository. */
function staysInside(name: string, target: string): boolean {
  if (path.posix.isAbsolute(target) || /^[A-Za-z]:/.test(target) || target.includes("\\")) return false;
  const reached = path.posix.normalize(path.posix.join(path.posix.dirname(name), target));
  return reached !== ".." && !reached.startsWith("../");
}

/** Far larger than a bundle file. Data kept as JSON in the same repository is not read. */
const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** Reads every file at once: one call for each took 9 seconds for 1,000 files. */
export async function readOldFiles(root: string, commit: string): Promise<OldFiles> {
  const all = list(await must(root, ["ls-tree", "-r", "-z", commit])).flatMap((entry): OldFile[] => {
    const tab = entry.indexOf("\t");
    const [mode, kind, id] = entry.slice(0, tab).split(" ");
    const name = entry.slice(tab + 1);
    const link = mode === "120000";
    return kind === "blob" && (link || isBundleYaml(name)) ? [{ name, link, id: id! }] : [];
  });
  const offLimits = new Map<string, FileReason>();
  const contents = new Map<string, Buffer>();
  const catFile = (option: string, files: readonly OldFile[]) =>
    files.length > 0 ? must(root, ["cat-file", option], `${files.map(({ id }) => id).join("\n")}\n`) : Promise.resolve(Buffer.alloc(0));

  const sizes = (await catFile("--batch-check", all)).toString("utf8").split("\n");
  const files = all.filter(({ name }, index) => {
    const [, kind, size] = (sizes[index] ?? "").split(" ");
    if (kind !== "blob") offLimits.set(name, "notDownloaded");
    else if (Number(size) > MAX_FILE_BYTES) offLimits.set(name, "tooLarge");
    else return true;
    return false;
  });
  const output = await catFile("--batch", files);
  let at = 0;
  for (const { name, link } of files) {
    const end = output.indexOf(0x0a, at);
    const size = output.subarray(at, end).toString("utf8").split(" ")[2];
    at = end + 1;
    const content = output.subarray(at, at + Number(size));
    at += Number(size) + 1;
    if (link && !staysInside(name, content.toString("utf8"))) offLimits.set(name, "outsideRepository");
    else contents.set(name, content);
  }
  for (const name of await filtered(root, files.map(({ name }) => name))) offLimits.set(name, "gitFilter");
  return { files, offLimits, contents };
}

/** Writes the old files into an empty folder. A file that is left out is there but empty, so an `include` still finds it. */
export async function writeOldFiles({ files, contents }: OldFiles, leftOut: Iterable<string>, folder: string): Promise<void> {
  const empty = new Set(leftOut);
  const place = (name: string) => path.join(folder, ...name.split("/"));
  for (const each of new Set(files.map(({ name }) => path.dirname(place(name))))) await mkdir(each, { recursive: true });
  await Promise.all(
    files.map(async ({ name, link }) => {
      const content = contents.get(name);
      if (!content || empty.has(name)) return;
      if (!link) return writeFile(place(name), content);
      const target = content.toString("utf8");
      // Without the right to make links, as on most Windows computers, Git writes the target as text too.
      await symlink(target, place(name)).catch(() => writeFile(place(name), target));
    }),
  );
  await writeEmptyFiles(empty, folder);
}

/** After the other files, so one inside a linked folder lands where the link leads. */
async function writeEmptyFiles(names: Iterable<string>, folder: string): Promise<void> {
  for (const name of names) {
    if (!isBundleYaml(name) || name.startsWith("../")) continue;
    const file = path.join(folder, ...name.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "");
  }
}

/** The same for the version on disk: a copy of these files, with the ones left out empty. */
export async function copyFilesOnDisk(root: string, names: Iterable<string>, leftOut: Iterable<string>, folder: string): Promise<void> {
  const empty = new Set(leftOut);
  for (const name of names) {
    if (empty.has(name) || name.startsWith("../")) continue;
    const file = path.join(folder, ...name.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, await readFile(path.join(root, name)));
  }
  await writeEmptyFiles(empty, folder);
}

/** Tracked bundle files whose text on disk Git can't match with an old one: not on disk in a sparse checkout, or stored through a filter. */
export async function trackedOffLimits(root: string): Promise<Map<string, FileReason>> {
  const found = new Map<string, FileReason>();
  const entries = list(await must(root, ["ls-files", "-z", "-t", "--", ...BUNDLE_YAML]));
  for (const entry of entries) {
    const name = entry.slice(2);
    if (entry.startsWith("S ") && !existsSync(path.join(root, name))) found.set(name, "notOnDisk");
  }
  for (const name of await filtered(root, entries.map((entry) => entry.slice(2)))) found.set(name, "gitFilter");
  return found;
}

/** Of the files a bundle loads, the ones Git has no old version of: ignored, in a submodule, or outside the repository. */
export async function untrackedOffLimits(root: string, files: readonly string[]): Promise<Map<string, FileReason>> {
  const found = new Map<string, FileReason>();
  const submodules = list(await must(root, ["ls-files", "-z", "-s"])).flatMap((entry) =>
    entry.startsWith("160000 ") ? [`${entry.slice(entry.indexOf("\t") + 1)}/`] : [],
  );
  const realRoot = await realpath(root);
  // Git answers for the real file and for a link to it, not for a path through a linked folder.
  const asked = new Map<string, string[]>();
  for (const file of files) {
    const onDisk = path.join(root, ...file.split("/"));
    const places = [await realpath(onDisk), path.join(await realpath(path.dirname(onDisk)), path.basename(onDisk))].map((place) =>
      path.relative(realRoot, place).split(path.sep).join("/"),
    );
    if (places.some((place) => place === ".." || place.startsWith("../") || path.isAbsolute(place))) found.set(file, "outsideRepository");
    else if (places.some((place) => submodules.some((folder) => place.startsWith(folder)))) found.set(file, "inSubmodule");
    else for (const place of places) asked.set(place, [...(asked.get(place) ?? []), file]);
  }
  if (asked.size === 0) return found;
  // Exits with 1 when none is ignored. A tracked file is never reported, whatever .gitignore says.
  const { code, stdout, stderr } = await runGit(root, ["check-ignore", "-z", "--stdin"], [...asked.keys()].join("\0"));
  if (code > 1) throw new GitError(stderr || "git check-ignore failed");
  for (const place of list(stdout)) for (const file of asked.get(place) ?? []) found.set(file, "ignoredByGit");
  return found;
}

/** Every bundle file on disk Git doesn't ignore, tracked or new. */
export async function bundleFilesOnDisk(root: string): Promise<string[]> {
  return [...new Set(list(await must(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...BUNDLE_YAML])))].filter((name) =>
    existsSync(path.join(root, name)),
  );
}

/**
 * Every file in the bundle folder that changed since a commit, new ones too, apart from what Git
 * ignores. To read a file stored through a filter (Git LFS), `git diff` starts the program the
 * settings name for it: that is switched off, and such a file counts when its committed or staged
 * version changed.
 */
export async function changedFiles(bundleRoot: string, commit: string): Promise<ChangedFile[]> {
  const names = (await ask(bundleRoot, "config", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|smudge|process|required)$"))?.split("\n") ?? [];
  const withoutFilters = names.flatMap((name) => ["-c", `${name}=${name.endsWith(".required") ? "false" : ""}`]);
  const diff = async (...options: string[]) =>
    list(await must(bundleRoot, [...withoutFilters, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--relative", "--name-status", "-z", ...options, commit, "--", "."]));
  const [onDisk, staged, untracked] = await Promise.all([
    diff(),
    diff("--cached"),
    must(bundleRoot, ["ls-files", "-z", "--others", "--exclude-standard", "--", "."]).then(list),
  ]);
  const KINDS: Record<string, ChangedFile["change"]> = { A: "added", D: "removed" };
  const read = (fields: string[]) => new Map(fields.flatMap((name, index) => (index % 2 === 1 ? [[name, KINDS[fields[index - 1]![0]!] ?? "changed"] as const] : [])));
  const [found, inIndex] = [read(onDisk), read(staged)];
  for (const name of await filtered(bundleRoot, [...found.keys()])) {
    const change = inIndex.get(name);
    if (change) found.set(name, change);
    else found.delete(name);
  }
  // Taken out of Git but still on disk: it has both versions.
  for (const name of untracked) found.set(name, found.has(name) ? "changed" : "added");
  return [...found].map(([file, change]) => ({ file, change })).sort((a, b) => (a.file < b.file ? -1 : 1));
}
