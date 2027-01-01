import { spawn } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { lstat, mkdir, open, readFile, readlink, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { programAt, programOnPath } from "../../databricksCli/cliCandidates.js";
import { BUNDLE_FILE_NAMES, includeEntriesOf } from "../includeFiles.js";
import type { ChangedFile, FileReason } from "./bundleDiff.js";
import type { Links } from "./fileChanges.js";
import { OldTree, type TreeEntry } from "./oldTree.js";

/** The kinds of file a bundle's configuration can be written in. */
const BUNDLE_YAML = ["*.yml", "*.yaml", "*.json"];
export function isBundleYaml(file: string): boolean {
  return /\.(?:ya?ml|json)$/i.test(file);
}

const GIT_TIMEOUT_MS = 30_000;
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024;

export class GitError extends Error {}
const NO_GIT = "Git was not found on this computer.";

interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/**
 * Git reads only: no command here writes to the repository or its settings (`filteredIn` has an index
 * of its own, in our folder, and `copyCommit` a whole repository there). All `git diff` may do is note
 * in the index that a file written again is still the same. Nothing is downloaded either, so a partial
 * clone reports a missing file instead of fetching it, and no program the repository's settings name is
 * started: see `ALWAYS_OFF` and `noPrograms`.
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

/**
 * What can start a program under one fixed name, off for every command. `git reflog` has no option of
 * its own against checking signatures. There can be no hook in that folder: it would be inside a file.
 */
const ALWAYS_OFF = ["core.fsmonitor=false", "log.showSignature=false", `core.hooksPath=${path.join(process.execPath, "no-hooks")}`].flatMap((setting) => ["-c", setting]);

let otherGit: () => Promise<string | undefined> = async () => undefined;

/** Set by the extension at start: the Git that VS Code runs, for a computer with none on PATH. */
export function configureGitLookup(find: typeof otherGit): void {
  otherGit = find;
}

/** By its full path: by name, Windows looks in the folder Git runs in first, and a program there came with the repository. */
async function gitFile(): Promise<string> {
  const file = programOnPath("git", os.homedir()) ?? programAt(await otherGit(), os.homedir());
  if (file === undefined) throw new GitError(NO_GIT);
  return file;
}

export async function runGit(cwd: string, args: readonly string[], input?: string | Buffer, more?: NodeJS.ProcessEnv): Promise<GitResult> {
  const git = await gitFile();
  return new Promise((resolve, reject) => {
    const child = spawn(git, [...ALWAYS_OFF, ...args], { cwd, env: { ...gitEnv(), ...more }, timeout: GIT_TIMEOUT_MS, windowsHide: true });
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
      reject(new GitError(error.code === "ENOENT" ? NO_GIT : error.message)),
    );
    child.on("close", (code) => {
      if (size > MAX_GIT_OUTPUT_BYTES) reject(new GitError(`Git gave more than ${MAX_GIT_OUTPUT_BYTES / 1024 / 1024} MB, too much to compare: git ${args[0]}`));
      else if (code === null) reject(new GitError(`Git was stopped before it finished: git ${args[0]}`));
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

export async function must(cwd: string, args: readonly string[], input?: string | Buffer, more?: NodeJS.ProcessEnv): Promise<Buffer> {
  const { code, stdout, stderr } = await runGit(cwd, args, input, more);
  if (code !== 0) throw new GitError(stderr || `git ${args[0]} failed`);
  return stdout;
}

export const list = (output: Buffer) => output.toString("utf8").split("\0").filter((entry) => entry !== "");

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

/** The server's copy of a branch, such as `origin/main`. */
export async function branchOnServer(folder: string, branch: string): Promise<string | undefined> {
  for (const server of await serverNames(folder)) if (await commitOf(folder, `refs/remotes/${server}/${branch}`)) return `${server}/${branch}`;
  return undefined;
}

interface LogEntry {
  /** The commit the branch, or HEAD, was on after it. */
  commit: string;
  /** In seconds. One command writes one time in every log. */
  time: string;
  what: string;
}

/** Git's own log of a branch, or of HEAD, the newest first: every entry, or the ones that match. */
async function gitLog(folder: string, ref: string, pattern?: string): Promise<LogEntry[]> {
  const lines = (await ask(folder, "reflog", "show", "--date=unix", "--format=%H%x00%gd%x00%gs", ...(pattern === undefined ? [] : [`--grep-reflog=${pattern}`]), ref, "--"))?.split("\n") ?? [];
  return lines.map((line) => {
    const [commit = "", at = "", what = ""] = line.split("\0");
    return { commit, time: /@\{(\d+)/.exec(at)?.[1] ?? "", what };
  });
}

export interface Branch {
  /** `develop`, or `origin/develop` for the one on the server. */
  name: string;
  /** Its full name in Git, which no tag can share. */
  ref: string;
  isOnServer: boolean;
}

const branchOf = (ref: string): Branch => ({ name: ref.replace(/^refs\/(?:heads|remotes)\//, ""), ref, isOnServer: ref.startsWith("refs/remotes/") });

/** A tag can be picked to compare with, as a branch can. Its full name in Git says which it is, also for a pick from another time. */
export const isTag = (ref: string): boolean => ref.startsWith("refs/tags/");

/** As people say it: `trunk` for `origin/trunk`. */
function shortName({ name, isOnServer }: Branch, servers: readonly string[]): string {
  const server = isOnServer ? servers.find((candidate) => name.startsWith(`${candidate}/`)) : undefined;
  return server === undefined ? name : name.slice(server.length + 1);
}

/**
 * The branch the current one was made from: VS Code's record in the Git settings, then Git's own log
 * of how the branch was made. The steps of `getBranchBase` in VS Code's Git extension, but nothing is
 * written, and the branch's own copy on the server is never the answer: after a second clone, Git's
 * log names exactly that, and the comparison would say nothing changed. A branch the server never had
 * is an answer too, as in a repository without a server.
 *
 * `madeAt` is for a branch made from what was checked out, when the log doesn't say which branch that
 * was: only the commit it started on is known.
 */
async function recordedBase(folder: string, branch: string, servers: readonly string[]): Promise<Branch | { madeAt: string } | undefined> {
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
  const [made] = created;
  const from = created.length === 1 ? /Created from (.*)$/.exec(made!.what)?.[1] : undefined;
  if (!made || !from) return undefined;
  if (from !== "HEAD") return (await onServer(from.replace(/^refs\/remotes\//, ""))) ?? named(from.replace(/^refs\/heads\//, ""));
  // Made from whatever was checked out. The first switch to this branch says what that was, but only
  // when it was the same command: a branch can be made on one branch and first opened from another.
  const log = await gitLog(folder, "HEAD");
  const first = log.findLastIndex(({ what }) => what.startsWith("checkout: moving from ") && what.endsWith(` to ${branch}`));
  const [opened, before] = [log[first], log[first + 1]];
  const isOneCommand = opened?.time === made.time && opened.commit === made.commit && (before === undefined || before.commit === made.commit);
  const previous = isOneCommand ? /moving from (\S+) to /.exec(opened.what)?.[1] : undefined;
  return previous ? named(previous) : { madeAt: made.commit };
}

/** The branch each server says is its first, such as `refs/remotes/origin/trunk`. */
const serverDefaults = async (folder: string, servers: readonly string[]) =>
  (await Promise.all(servers.map((server) => ask(folder, "symbolic-ref", "-q", `refs/remotes/${server}/HEAD`)))).filter((ref) => ref !== undefined);

/**
 * What a branch is compared with when nobody picked: the branch Git recorded that it was made from,
 * else `main` or `master`, unless Git knows it started on work they don't have. With neither there is
 * no answer, and one is asked for: no other name is a safe guess. A branch made from no other is
 * compared with its copy on the server, or with its last commit when there is none.
 *
 * That it is the only branch here doesn't show it was made from no other: a build machine, and a clone
 * of one branch, fetch only that one. Compared with its own copy, nothing would ever have changed.
 */
async function defaultBase(folder: string, current: string | undefined, servers: readonly string[]): Promise<Branch | "lastCommit" | undefined> {
  const recorded = current === undefined ? undefined : await recordedBase(folder, current, servers);
  if (recorded && "ref" in recorded) return recorded;
  // Work the branch started with and `main` doesn't have would look like the branch's own.
  const hasStart = async (ref: string) => !recorded || (await runGit(folder, ["merge-base", "--is-ancestor", recorded.madeAt, ref])).code === 0;
  const own = `refs/heads/${current}`;
  const usual = ["main", "master"].flatMap((name) => servers.map((server) => `refs/remotes/${server}/${name}`));
  for (const ref of [...usual, "refs/heads/main", "refs/heads/master"]) {
    if ((await commitOf(folder, ref)) && (ref === own || (await hasStart(ref)))) return ref === own ? "lastCommit" : branchOf(ref);
  }
  if (current === undefined || recorded) return undefined;

  const copies = servers.map((server) => `refs/remotes/${server}/${current}`);
  const [branches, defaults, first] = await Promise.all([otherBranches(folder), serverDefaults(folder, servers), gitLog(folder, own, "commit (initial).*")]);
  const isMadeFromNone = first.length > 0 || defaults.some((ref) => copies.includes(ref)) || (servers.length === 0 && branches.length === 0);
  return isMadeFromNone ? (branches.find(({ ref }) => copies.includes(ref)) ?? "lastCommit") : undefined;
}

/** With a commit and no branch, the start is the last commit: this branch was made from no other. */
type StartingPoint = { branch?: string; commit: string } | { branch?: string; commit?: undefined };

const sharedCommit = async (folder: string, ref: string) => (await ask(folder, "merge-base", ref, "HEAD"))?.split("\n")[0];

/** The newest of these commits that was made somewhere else: by someone else, or on the server, as a merged pull request is. */
async function madeElsewhere(folder: string, after: string, upTo: string): Promise<string | undefined> {
  const me = /<([^>]*)>/.exec((await ask(folder, "var", "GIT_COMMITTER_IDENT")) ?? "")?.[1]?.toLowerCase();
  if (!me) return undefined;
  const commits = (await ask(folder, "log", "--topo-order", "--format=%H%x00%ce", `${after}..${upTo}`))?.split("\n") ?? [];
  return commits.map((line) => line.split("\0")).find(([, committer]) => committer?.toLowerCase() !== me)?.[0];
}

/**
 * The last commit shared with a branch on the server. The copy known here can be behind, as in a fork
 * that isn't synced: then others' work would look like this branch's own. So another server's copy
 * counts too, and the local one, up to the last commit there that was made somewhere else. What
 * someone committed to their own `main` and never pushed is still theirs.
 */
async function sharedWithServer(folder: string, base: Branch, current: string | undefined, servers: readonly string[]): Promise<string | undefined> {
  const shared = await sharedCommit(folder, base.ref);
  const server = servers.find((name) => base.name.startsWith(`${name}/`));
  if (shared === undefined || server === undefined) return shared;
  const name = base.name.slice(server.length + 1);
  const local = name === current ? undefined : await sharedCommit(folder, `refs/heads/${name}`);
  const others = await Promise.all([
    ...servers.filter((other) => other !== server).map((other) => sharedCommit(folder, `refs/remotes/${other}/${name}`)),
    local === undefined || local === shared ? undefined : madeElsewhere(folder, shared, local),
  ]);
  const candidates = [...new Set([shared, ...others.filter((commit) => commit !== undefined)])];
  if (candidates.length === 1) return shared;
  const own = await Promise.all(candidates.map(async (commit) => ({ commit, count: Number((await ask(folder, "rev-list", "--count", `${commit}..HEAD`)) ?? Infinity) })));
  return own.reduce((nearest, candidate) => (candidate.count < nearest.count ? candidate : nearest)).commit;
}

/** The commit where the branch started, as a pull request compares: the last one it shares with the branch it came from. */
export async function startingPoint(folder: string, chosen?: string): Promise<StartingPoint> {
  let base = chosen !== undefined ? { name: chosen, ref: chosen } : undefined;
  let shared = (ref: string) => sharedCommit(folder, ref);
  if (!base) {
    const [head, current, servers] = await Promise.all([lastCommit(folder), checkedOutBranch(folder), serverNames(folder)]);
    const found = head === undefined ? undefined : await defaultBase(folder, current, servers);
    if (head !== undefined && found === "lastCommit") return { commit: head };
    if (found !== undefined && found !== "lastCommit") {
      base = found;
      // A branch someone picked is taken as it is.
      if (found.isOnServer) shared = () => sharedWithServer(folder, found, current, servers);
    }
  }
  if (!base || !(await commitOf(folder, base.ref))) return {};
  const commit = await shared(base.ref);
  return { branch: base.name, ...(commit ? { commit } : {}) };
}

/** What is checked out when it is no branch, which Git calls a detached HEAD. */
export interface Detached {
  /** The tag, or the commit's short number. */
  name: string;
  isTag?: true;
}

/** Several tags can be on one commit, as for the packages of one release: the one that was checked out is meant, by Git's log. */
async function detachedAt(folder: string, head: string): Promise<Detached> {
  const tags = (await ask(folder, "for-each-ref", "--sort=-creatordate", "--format=%(refname:strip=2)", "--points-at=HEAD", "refs/tags"))?.split("\n") ?? [];
  if (tags.length > 0) {
    const [last] = tags.length > 1 ? await gitLog(folder, "HEAD", "checkout: moving from .*") : [];
    const asked = / to (\S+)$/.exec(last?.what ?? "")?.[1]?.replace(/^(refs\/)?tags\//, "");
    return { name: tags.find((tag) => tag === asked) ?? tags[0]!, isTag: true };
  }
  // The length is said here: a Git setting can ask for the whole number.
  return { name: (await ask(folder, "rev-parse", "--short=7", "HEAD")) ?? head.slice(0, 7) };
}

/** The full name of the tag that is checked out. Nothing on a branch, whatever tags its last commit has. */
async function checkedOutTag(folder: string): Promise<string | undefined> {
  const [head, current] = await Promise.all([lastCommit(folder), checkedOutBranch(folder)]);
  const on = head === undefined || current !== undefined ? undefined : await detachedAt(folder, head);
  return on?.isTag ? `refs/tags/${on.name}` : undefined;
}

/** Enough to have the right one among them. Every branch is in the list "branch or tag" opens. */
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
  /** What is checked out when that is no branch. */
  detached?: Detached;
  /** Other branches to offer, by the names people say: the server's first one, then the last one worked on. */
  others: Branch[];
  /** There is a tag to pick. None is ever the start, or among the others. */
  hasTags?: true;
}

/** What `startingPoint` compares with, and what else could be, in the words a menu needs. */
export async function branchStart(folder: string): Promise<BranchStart> {
  const [head, current, servers] = await Promise.all([lastCommit(folder), checkedOutBranch(folder), serverNames(folder)]);
  if (head === undefined) return { leftIt: false, others: [] };
  const [base, branches, defaults, detached, tags] = await Promise.all([
    defaultBase(folder, current, servers),
    otherBranches(folder),
    serverDefaults(folder, servers),
    current === undefined ? detachedAt(folder, head) : undefined,
    otherTags(folder),
  ]);
  const short = (branch: Branch) => shortName(branch, servers);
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
    ...(detached ? { detached } : {}),
    leftIt: baseName !== undefined && current !== undefined && current !== baseName,
    // On `main`, `origin/main` is another thing: what isn't pushed yet is the difference.
    ...(base === "lastCommit" ? { isLastCommit: true as const } : base ? { branch: baseName === current ? base.name : baseName!, ref: base.ref } : {}),
    others: [...byName.values()].slice(0, BRANCHES_TO_OFFER),
    ...(tags.length > 0 ? { hasTags: true as const } : {}),
  };
}

/** A branch or a tag someone picked to compare with. `on` is the branch that was checked out then. */
export type PickedBranch = Pick<Branch, "name" | "ref"> & { on?: string };

/**
 * The branch checked out, or its copy on the server. In a fork, `upstream/main` is no copy of a
 * `main` that follows `origin/main`.
 */
async function isCurrentBranch(folder: string, ref: string, current: string | undefined): Promise<boolean> {
  if (current === undefined) return false;
  if (ref === `refs/heads/${current}`) return true;
  const copies = (await serverNames(folder)).map((server) => `refs/remotes/${server}/${current}`);
  if (!copies.includes(ref)) return false;
  const followed = await ask(folder, "rev-parse", "--symbolic-full-name", "@{upstream}");
  return followed === undefined || !copies.includes(followed) || followed === ref;
}

/** The picked branch or tag is the one checked out. */
export interface OnPicked {
  /** The branch checked out before it, while that one still exists. */
  cameFrom?: Branch;
}

/**
 * The pick stays when another branch is checked out, which can be the picked one: then the two trade
 * places, and it is compared with the branch the user came from. Nothing on any other branch. The
 * server's copy is meant when it was picked on that very branch, to see what isn't pushed.
 */
export async function onPickedBranch(folder: string, { ref, on }: PickedBranch): Promise<OnPicked | undefined> {
  const current = await checkedOutBranch(folder);
  const isOn = isTag(ref) ? (await checkedOutTag(folder)) === ref : (ref === `refs/heads/${current}` || on !== current) && (await isCurrentBranch(folder, ref, current));
  if (!isOn) return undefined;
  const [switches, found] = await Promise.all([gitLog(folder, "HEAD", "checkout: moving from .*"), ask(folder, "for-each-ref", "--format=%(refname)", "refs/heads")]);
  const branches = new Set(found?.split("\n"));
  // A repository can keep no log. Then it is the branch the pick was made on.
  const before = [...switches.map(({ what }) => /moving from (\S+) to /.exec(what)?.[1]), on];
  const name = before.find((candidate) => candidate !== undefined && candidate !== current && branches.has(`refs/heads/${candidate}`));
  return name === undefined ? {} : { cameFrom: branchOf(`refs/heads/${name}`) };
}

/** What the picked branch has for the bundle and the one checked out doesn't, as a pull request from it would show. */
export interface Ahead {
  /** Commits to the bundle's folder. */
  commits: number;
  /** The last commit both have, and the picked branch's own last one. */
  from: string;
  to: string;
}

/** Nothing when it has none, when it is gone, or when the two share no commit. */
export async function aheadOn(folder: string, { ref }: PickedBranch): Promise<Ahead | undefined> {
  const to = await commitOf(folder, ref);
  if (to === undefined) return undefined;
  const [commits, from] = await Promise.all([ask(folder, "rev-list", "--count", to, "^HEAD", "--", "."), sharedCommit(folder, to)]);
  return Number(commits ?? 0) > 0 && from !== undefined ? { commits: Number(commits), from, to } : undefined;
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

/** Every tag but the one checked out, the newest first. One of a file or a folder, such as a signing key, is no version of a bundle. */
export async function otherTags(folder: string): Promise<Pick<Branch, "name" | "ref">[]> {
  const [found = "", on] = await Promise.all([
    ask(folder, "for-each-ref", "--sort=-version:refname", "--sort=-creatordate", "--format=%(refname)%00%(objecttype)%00%(*objecttype)", "refs/tags"),
    checkedOutTag(folder),
  ]);
  return found.split("\n").flatMap((line) => {
    const [ref = "", type, inside] = line.split("\0");
    return ref === "" || ref === on || ["blob", "tree"].includes(inside || type!) ? [] : [{ name: ref.slice("refs/tags/".length), ref }];
  });
}

/**
 * The folders where Git writes down a commit, a switch or a fetch: this checkout's own, with `HEAD`,
 * and the one all worktrees share, with every branch.
 */
export async function gitChangePlaces(folder: string): Promise<{ own: string; shared: string } | undefined> {
  const [own, shared] = await Promise.all([ask(folder, "rev-parse", "--git-dir"), ask(folder, "rev-parse", "--git-common-dir")]);
  return own === undefined || shared === undefined ? undefined : { own: path.resolve(folder, own), shared: path.resolve(folder, shared) };
}

/** Of some files, the ones Git ignores. One it already has is never among them, whatever `.gitignore` says. */
export async function ignoredByGit(root: string, files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return [];
  // Exits with 1 when none is ignored.
  const { code, stdout, stderr } = await runGit(root, ["check-ignore", "-z", "--stdin"], files.join("\0"));
  if (code > 1) throw new GitError(stderr || "git check-ignore failed");
  return list(stdout);
}

/** Whether Git knows any of these files or would add it: not when it ignores them all, as build output. */
export async function hasUnignored(folder: string, files: readonly string[]): Promise<boolean> {
  if (files.length === 0) return false;
  const { code, stdout } = await runGit(folder, ["check-ignore", "-z", "--stdin"], files.join("\0"));
  // 1 is none of them. Anything above is Git saying no, and then it is better to look.
  return code !== 0 || new Set(list(stdout)).size < new Set(files).size;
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

export interface OldFiles {
  /** Every name a bundle file can be read by, links followed, and what Git has for it. */
  files: Map<string, { id: string; size: number }>;
  /** Files Git can't give the text of, and links it can't follow, and why. */
  offLimits: Map<string, FileReason>;
  /** Links that can't be followed on the way to what the bundle includes: they hide which files it had. */
  stoppedAt: string[];
  /** Large files the bundle doesn't include: data in the same repository. They are there, but empty. */
  notRead: string[];
  /** The texts of some files, in the order asked for. */
  read(files: readonly { id: string }[]): Promise<Buffer[]>;
}

/** Of these files, the ones stored through a filter (Git LFS, git-crypt): what Git has isn't what is on disk. */
async function filtered(root: string, files: readonly string[], ...from: Parameters<typeof runGit>[3][]): Promise<string[]> {
  if (files.length === 0) return [];
  const inIndex = from[0] ? ["--cached"] : [];
  const fields = list(await must(root, ["check-attr", ...inIndex, "-z", "--stdin", "filter"], files.join("\0"), from[0]));
  return fields.flatMap((name, index) => (index % 3 === 0 && !["unspecified", "unset", ""].includes(fields[index + 2] ?? "") ? [name] : []));
}

/**
 * The same by the attributes a commit has, not the ones on disk now. Git before 2.40 can only read
 * those from an index, so the commit gets one of its own, in our folder. Writing it can start a hook,
 * and a split index would leave a file in the repository.
 */
async function filteredIn(root: string, commit: string, files: readonly string[], temp: string): Promise<string[]> {
  if (files.length === 0) return [];
  const env = { GIT_INDEX_FILE: path.join(temp, "old-index") };
  await must(root, [...(await noPrograms(root)), "-c", "core.splitIndex=false", "read-tree", commit], undefined, env);
  return filtered(root, files, env);
}

/** Far larger than a bundle file. Data kept as JSON in the same repository is not read. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** Up to this size a file is read whether the bundle includes it or not. */
export const SMALL_FILE_BYTES = 1024 * 1024;
/** How much is asked from Git at once. */
const BATCH_BYTES = 64 * 1024 * 1024;
/** No path is longer, so a link with more text leads nowhere. */
const MAX_LINK_BYTES = 4096;

/** Reads what Git has for each ID in one call: one call for each took 9 seconds for 1,000 files. */
async function readBlobs(root: string, ids: readonly string[]): Promise<Buffer[]> {
  if (ids.length === 0) return [];
  const output = await must(root, ["cat-file", "--batch"], `${ids.join("\n")}\n`);
  let at = 0;
  return ids.map(() => {
    const end = output.indexOf(0x0a, at);
    const size = Number(output.subarray(at, end).toString("utf8").split(" ")[2]);
    at = end + 1 + size + 1;
    return output.subarray(end + 1, end + 1 + size);
  });
}

/** The size of each file, without the ones that aren't in this clone. */
export async function sizesOf(root: string, ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const lines = (await must(root, ["cat-file", "--batch-check"], `${ids.join("\n")}\n`)).toString("utf8").split("\n");
  return new Map(ids.flatMap((id, index) => {
    const [, kind, size] = (lines[index] ?? "").split(" ");
    return kind === "blob" ? [[id, Number(size)] as const] : [];
  }));
}

/** The `include` entries of the bundle in a folder of the old version. */
async function oldIncludes(root: string, tree: OldTree, folder: string, sizes: (ids: string[]) => Promise<Map<string, number>>): Promise<string[]> {
  const file = BUNDLE_FILE_NAMES.map((name) => tree.file(path.posix.join(folder, name))).find((found) => found !== undefined);
  const size = file && (await sizes([file.id])).get(file.id);
  if (!file || size === undefined || size > MAX_FILE_BYTES) return [];
  const [text] = await readBlobs(root, [file.id]);
  return includeEntriesOf(text!.toString("utf8"));
}

/**
 * The YAML and JSON files one commit has.
 *
 * @param folder The bundle's, from the repository's top.
 * @param temp A folder of our own for what Git has to write.
 */
export async function readOldFiles(root: string, commit: string, folder: string, temp: string): Promise<OldFiles> {
  const entries = list(await must(root, ["ls-tree", "-r", "-z", commit])).map((entry): TreeEntry => {
    const tab = entry.indexOf("\t");
    const [mode, , id] = entry.slice(0, tab).split(" ");
    return { name: entry.slice(tab + 1), mode: mode!, id: id! };
  });
  const sizes = (ids: string[]) => sizesOf(root, ids);
  const linkIds = [...new Set(entries.flatMap(({ mode, id }) => (mode === "120000" ? [id] : [])))];
  const linkSizes = await sizes(linkIds);
  const readable = linkIds.filter((id) => (linkSizes.get(id) ?? Infinity) <= MAX_LINK_BYTES);
  const targets = await readBlobs(root, readable);
  const tree = new OldTree(entries, new Map(readable.map((id, index) => [id, targets[index]!.toString("utf8")])));

  const offLimits = new Map<string, FileReason>();
  const included = new Map<string, { id: string; real: string }>();
  const stoppedAt = new Set<string>();
  const selected = (await oldIncludes(root, tree, folder, sizes)).map((entry) => tree.select(folder, entry));
  for (const { files, stopped } of selected) {
    for (const [name, blob] of files) included.set(name, blob);
    for (const [name, reason] of stopped) {
      offLimits.set(name, reason);
      stoppedAt.add(name);
    }
  }
  for (const name of BUNDLE_FILE_NAMES.map((file) => path.posix.join(folder, file))) {
    const blob = tree.file(name);
    if (blob) included.set(name, blob);
  }

  const wanted = new Map([...tree.plainFiles(), ...included].filter(([name]) => isBundleYaml(name)));
  const known = await sizes([...new Set([...wanted.values()].map(({ id }) => id))]);
  const throughFilter = new Set(await filteredIn(root, commit, [...new Set([...wanted.values()].map(({ real }) => real))], temp));
  const files: OldFiles["files"] = new Map();
  const notRead: string[] = [];
  for (const [name, { id, real }] of wanted) {
    const size = known.get(id);
    files.set(name, { id, size: size ?? 0 });
    if (size === undefined) offLimits.set(name, "notDownloaded");
    else if (throughFilter.has(real)) offLimits.set(name, "gitFilter");
    else if (size > SMALL_FILE_BYTES && !included.has(name)) notRead.push(name);
    else if (size > MAX_FILE_BYTES) offLimits.set(name, "tooLarge");
  }
  return { files, offLimits, stoppedAt: [...stoppedAt], notRead, read: (some) => readBlobs(root, some.map(({ id }) => id)) };
}

/** Where a file goes in a copy, or nothing when its name leads out of it: Git's own commands never store such a name, but a repository can. */
export function placeIn(folder: string, name: string): string | undefined {
  const file = path.resolve(folder, ...name.split("/"));
  return file.startsWith(path.resolve(folder) + path.sep) ? file : undefined;
}

/** There are never links in a copy, so a name that stays inside it is a file inside it. */
async function writeInto(folder: string, name: string, content: Buffer | string): Promise<void> {
  const file = placeIn(folder, name);
  if (file === undefined) return;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

/**
 * Writes the old files into an empty folder, as plain files: a link becomes the file it leads to. A
 * file that is left out is there but empty, so an `include` still finds it.
 */
export async function writeOldFiles({ files, notRead, read }: OldFiles, leftOut: Iterable<string>, folder: string, batchBytes = BATCH_BYTES): Promise<void> {
  const empty = new Set([...notRead, ...leftOut]);
  let batch: { name: string; id: string }[] = [];
  let bytes = 0;
  const write = async () => {
    const texts = await read(batch);
    await Promise.all(batch.map(({ name }, index) => writeInto(folder, name, texts[index]!)));
    [batch, bytes] = [[], 0];
  };
  for (const [name, { id, size }] of files) {
    if (empty.has(name)) continue;
    if (batch.length > 0 && bytes + size > batchBytes) await write();
    batch.push({ name, id });
    bytes += size;
  }
  await write();
  await writeEmptyFiles(empty, folder);
}

async function writeEmptyFiles(names: Iterable<string>, folder: string): Promise<void> {
  for (const name of names) if (isBundleYaml(name)) await writeInto(folder, name, "");
}

/** The same for the version on disk: a copy of these files, with the ones left out empty. */
export async function copyFilesOnDisk(root: string, names: Iterable<string>, leftOut: Iterable<string>, folder: string): Promise<void> {
  const empty = new Set(leftOut);
  for (const name of names) {
    if (empty.has(name) || placeIn(folder, name) === undefined) continue;
    await writeInto(folder, name, await readFile(path.join(root, name)));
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

/**
 * Of the files a bundle loads, the ones Git has no old version of: ignored, in a submodule, or
 * outside the repository. A link to one of `tracked` is off limits as that file is.
 */
export async function untrackedOffLimits(root: string, files: readonly string[], tracked: ReadonlyMap<string, FileReason>): Promise<Map<string, FileReason>> {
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
    else if (places.some((place) => tracked.has(place))) found.set(file, tracked.get(places.find((place) => tracked.has(place))!)!);
    else for (const place of places) asked.set(place, [...(asked.get(place) ?? []), file]);
  }
  for (const place of await ignoredByGit(root, [...asked.keys()])) for (const file of asked.get(place) ?? []) found.set(file, "ignoredByGit");
  return found;
}

/** Every bundle file on disk Git doesn't ignore, tracked or new. */
export async function bundleFilesOnDisk(root: string): Promise<string[]> {
  return [...new Set(list(await must(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...BUNDLE_YAML])))].filter((name) =>
    existsSync(path.join(root, name)),
  );
}

/** Of some files on disk that aren't in Git's index, the ones a commit has just the same: text, kind, and whether it can be run. */
async function sameAsIn(folder: string, commit: string, names: readonly string[], withoutPrograms: readonly string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const committed = new Map(
    list(await must(folder, ["--literal-pathspecs", "ls-tree", "-z", commit, "--", ...names])).map((entry) => {
      const [mode, , id] = entry.slice(0, entry.indexOf("\t")).split(" ");
      return [entry.slice(entry.indexOf("\t") + 1), { mode, id }] as const;
    }),
  );
  // Not kept on a disk that has no such right, as on Windows.
  const hasModes = (await ask(folder, "config", "--type=bool", "--get", "core.fileMode")) !== "false";
  const same: string[] = [];
  for (const name of names) {
    const old = committed.get(name);
    const file = path.join(folder, ...name.split("/"));
    const onDisk = await lstat(file);
    const isLink = onDisk.isSymbolicLink();
    const mode = isLink ? "120000" : hasModes ? ((onDisk.mode & 0o100) !== 0 ? "100755" : "100644") : old?.mode;
    if (!old || mode !== old.mode) continue;
    const id = isLink
      ? await must(folder, ["hash-object", "--stdin"], await readlink(file))
      : await must(folder, [...withoutPrograms, "hash-object", "--", name]);
    if (id.toString("utf8").trim() === old.id) same.push(name);
  }
  return same;
}

/**
 * Options that keep Git from starting the programs the settings give a name of their own: the ones
 * files are stored through, and hooks written in the settings (Git 2.54). For every command that reads
 * files on disk or writes an index.
 */
export async function noPrograms(root: string, more?: NodeJS.ProcessEnv): Promise<string[]> {
  // Exits with 1 when there are none. Only the start is matched here: a name can have bytes no pattern takes.
  const { code, stdout, stderr } = await runGit(root, ["config", "-z", "--name-only", "--get-regexp", "^(filter|hook)\\."], undefined, more);
  if (code > 1) throw new GitError(stderr || "git config failed");
  const off = new Set<string>();
  for (const setting of list(stdout)) {
    const [, name, last] = /^(filter\..*)\.(clean|smudge|process|required)$/s.exec(setting) ?? /^(hook\..*)\.(command|event)$/s.exec(setting) ?? [];
    if (name === undefined) continue;
    // Git ends the name of an option at its first "=", and only text can be passed on from here.
    if (/[=\uFFFD]/.test(name)) throw new GitError(`Comparing starts none of the programs in Git's settings, and this one can't be switched off: ${name}`);
    off.add(name.startsWith("hook.") ? `${name}.enabled=false` : `${name}.${last}=${last === "required" ? "false" : ""}`);
  }
  return [...off].flatMap((setting) => ["-c", setting]);
}

/** Without a look at what isn't committed in a submodule: its own settings can name programs too. See `isEdited`. */
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=dirty", "-z"];

/** The submodules of a repository that are here, by their folders from its top. */
async function submodulesHere(root: string, more?: NodeJS.ProcessEnv): Promise<string[]> {
  return list(await must(root, ["ls-files", "-z", "-s"], undefined, more)).flatMap((entry) => {
    const name = entry.slice(entry.indexOf("\t") + 1);
    return entry.startsWith("160000 ") && existsSync(path.join(root, name, ".git")) ? [name] : [];
  });
}

/**
 * Whether a submodule, or one inside it, has edits that aren't committed there. As in `git diff`, new
 * files don't count. A file stored through a filter counts once it is staged, as in `changedFiles`.
 */
async function isEdited(submodule: string): Promise<boolean> {
  // As Git asks it: never the repository around it, whatever is wrong with this one.
  const own = { GIT_DIR: path.join(submodule, ".git") };
  // Each with two letters in front: what is staged, and what is on disk.
  const edits = list(await must(submodule, [...(await noPrograms(submodule, own)), "status", "--porcelain", "-z", "--untracked-files=no", "--ignore-submodules=dirty"], undefined, own));
  const onDisk = edits.flatMap((edit) => (edit.startsWith(" ") ? [edit.slice(3)] : []));
  if (edits.length > onDisk.length || onDisk.length > (await filtered(submodule, onDisk, own)).length) return true;
  for (const name of await submodulesHere(submodule, own)) if (await isEdited(path.join(submodule, name))) return true;
  return false;
}

/**
 * Every file in the repository that changed since a commit, new ones too, apart from what Git
 * ignores: a bundle can use files beside its own folder. To read a file stored through a filter
 * (Git LFS), `git diff` starts the program the settings name for it: that is switched off, and such
 * a file counts when its committed or staged version changed. A submodule is one entry, by its folder.
 */
export async function changedFiles(root: string, commit: string): Promise<ChangedFile[]> {
  const withoutPrograms = await noPrograms(root);
  const diff = async (...options: string[]) => list(await must(root, [...withoutPrograms, ...DIFF, "--name-status", ...options, commit, "--"]));
  const [onDisk, staged, untracked, submodules] = await Promise.all([
    diff(),
    diff("--cached"),
    must(root, ["ls-files", "-z", "--others", "--exclude-standard"]).then(list),
    submodulesHere(root),
  ]);
  const KINDS: Record<string, ChangedFile["change"]> = { A: "added", D: "removed" };
  const read = (fields: string[]) => new Map(fields.flatMap((name, index) => (index % 2 === 1 ? [[name, KINDS[fields[index - 1]![0]!] ?? "changed"] as const] : [])));
  const [found, inIndex] = [read(onDisk), read(staged)];
  for (const name of await filtered(root, [...found.keys()])) {
    const change = inIndex.get(name);
    if (change) found.set(name, change);
    else found.delete(name);
  }
  // Taken out of Git but still on disk: it has both versions, which can be the same.
  const both = untracked.filter((name) => found.has(name));
  for (const name of untracked) found.set(name, "added");
  for (const name of both) found.set(name, "changed");
  for (const name of await sameAsIn(root, commit, both, withoutPrograms)) found.delete(name);
  for (const name of submodules) if (!found.has(name) && (await isEdited(path.join(root, name)))) found.set(name, "changed");
  return [...found].map(([file, change]) => ({ file, change })).sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** Above this, a file is not read to count its lines. */
const MAX_COUNTED_BYTES = 1024 * 1024;
/** No more than this many files are counted: past it the numbers aren't worth the wait. */
const MAX_COUNTED_FILES = 2000;
/** Far below what Windows allows for one command. */
const MAX_NAMES_LENGTH = 16_000;

/** The lines of a file on disk that Git doesn't have yet. Nothing for one that isn't a plain text file of a normal size. */
async function linesOnDisk(file: string): Promise<number | undefined> {
  // Opened without following a link or waiting for a pipe, and only then looked at: it can't be swapped in between.
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
  if (!handle) return undefined;
  try {
    const onDisk = await handle.stat();
    if (!onDisk.isFile() || onDisk.size > MAX_COUNTED_BYTES) return undefined;
    const content = await handle.readFile();
    if (content.length === 0) return 0;
    // As Git tells text from other files.
    if (content.subarray(0, 8000).includes(0)) return undefined;
    let lines = content.at(-1) === 0x0a ? 0 : 1;
    for (const byte of content) if (byte === 0x0a) lines++;
    return lines;
  } finally {
    await handle.close();
  }
}

/** How many lines came and went in some of the files `changedFiles` found. Only the numbers leave this function. */
export async function lineCounts(root: string, commit: string, files: readonly ChangedFile[]): Promise<Map<string, NonNullable<ChangedFile["lines"]>>> {
  const counts = new Map<string, NonNullable<ChangedFile["lines"]>>();
  // What Git has for these isn't what is on disk.
  const throughFilter = new Set(await filtered(root, files.map(({ file }) => file)));
  // A name with a line break can't be asked for by name.
  const asked = files.filter(({ file }) => !throughFilter.has(file) && !file.includes("\n")).slice(0, MAX_COUNTED_FILES);
  const oldSizes = await sizesOf(root, asked.map(({ file }) => `${commit}:${file}`));
  // A file that a sparse checkout leaves out is counted from what Git has for it.
  const inIndex = await sizesOf(root, asked.map(({ file }) => `:0:${file}`));
  const wanted = new Map<string, ChangedFile["change"]>();
  for (const { file, change } of asked) {
    const onDisk = await lstat(path.join(root, ...file.split("/"))).catch(() => undefined);
    if (Math.max(onDisk?.size ?? inIndex.get(`:0:${file}`) ?? 0, oldSizes.get(`${commit}:${file}`) ?? 0) <= MAX_COUNTED_BYTES) wanted.set(file, change);
  }
  const batches: string[][] = [];
  let length = Infinity;
  for (const file of wanted.keys()) {
    if (length + file.length > MAX_NAMES_LENGTH) {
      batches.push([]);
      length = 0;
    }
    batches.at(-1)!.push(file);
    length += file.length + 1;
  }
  const options = [...(await noPrograms(root)), "--literal-pathspecs"];
  for (const names of batches) {
    const [counted, untracked] = await Promise.all([
      must(root, [...options, ...DIFF, "--numstat", commit, "--", ...names]).then(list),
      must(root, ["--literal-pathspecs", "ls-files", "-z", "--others", "--", ...names]).then(list),
    ]);
    // Git sees a file that isn't in its index as gone.
    const notInIndex = new Set(untracked);
    for (const entry of counted) {
      const [added, removed, ...name] = entry.split("\t");
      const file = name.join("\t");
      // A dash is a file that isn't text.
      if (added !== "-" && !notInIndex.has(file)) counts.set(file, { added: Number(added), removed: Number(removed) });
    }
    for (const file of untracked) {
      if (wanted.get(file) !== "added") continue;
      const added = await linesOnDisk(path.join(root, ...file.split("/")));
      if (added !== undefined) counts.set(file, { added, removed: 0 });
    }
  }
  return counts;
}

/**
 * The links in the repository as they are on disk, each with where it leads from the bundle folder.
 * One that leads out of the repository, or nowhere, is never followed.
 *
 * @param added Files Git doesn't have yet, which can be links too.
 */
export async function linksOnDisk(root: string, folder: string, added: readonly string[]): Promise<Links> {
  const tracked = list(await must(root, ["ls-files", "-z", "-s"])).flatMap((entry) => (entry.startsWith("120000 ") ? [entry.slice(entry.indexOf("\t") + 1)] : []));
  const realRoot = await realpath(root);
  const fromBundle = (name: string) => path.posix.relative(folder, name);
  const links = new Map<string, { to: string } | { reason: FileReason }>();
  for (const name of new Set([...tracked, ...added])) {
    const onDisk = path.join(root, ...name.split("/"));
    // Windows can keep a link as a plain text file.
    if (!(await lstat(onDisk).catch(() => undefined))?.isSymbolicLink()) continue;
    const real = await realpath(onDisk).catch(() => undefined);
    const place = real === undefined ? undefined : path.relative(realRoot, real).split(path.sep).join("/");
    const reason = place === undefined ? "brokenLink" : place === ".." || place.startsWith("../") || path.isAbsolute(place) ? "outsideRepository" : undefined;
    links.set(fromBundle(name), reason === undefined ? { to: fromBundle(place!) } : { reason });
  }
  return links;
}
