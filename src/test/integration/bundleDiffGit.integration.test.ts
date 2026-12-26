import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BundleDiffSchema, type BundleDiff, type NotAnalyzed } from "../../bundle/diff/bundleDiff.js";
import { compareToDraw, type Compared, type CompareOptions } from "../../bundle/diff/compareWithGit.js";
import { drawChanges, type DrawnChanges } from "../../bundle/diff/drawChanges.js";
import { GitRepository, useEmptyGitSettings, type Files } from "../gitRepository.js";
import { BundleSchema, databricksCli, inParallel } from "./bundleSchemaSettings.js";
import { CliPlanner } from "./cliFacts.js";
import { cliIsAtLeast } from "./cliVersion.js";
import { startDeployedWorkspace } from "./deployedWorkspace.js";

/**
 * The bundle diff (#102) as a person meets it: real git, the real CLI, and the answer they would
 * expect written down for each case. Every case makes its own repositories, so they run together.
 */

const hasDiff = cliIsAtLeast(1, 26, 0);
const environmentBefore = { ...process.env };
let folder: string;
let made = 0;

beforeAll(async () => {
  jest.spyOn(console, "debug").mockImplementation(() => {});
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-diff-git-")));
  const empty = path.join(folder, "empty");
  await writeFile(empty, "");
  useEmptyGitSettings(empty);
  process.env.DATABRICKS_CONFIG_FILE = empty;
  for (const name of Object.keys(process.env)) if (/^(DATABRICKS_(HOST|TOKEN|CONFIG_PROFILE)|BUNDLE_VAR_)/.test(name)) delete process.env[name];
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

type Compare = Omit<CompareOptions, "bundleRoot"> & { in?: string };
class Repository extends GitRepository {
  /** What each answer is about, to ask for it again from another branch. */
  private static readonly asked = new WeakMap<BundleDiff, { repository: Repository; subfolder: string; oldCommit: string | undefined }>();

  async compare(options: Compare = {}): Promise<BundleDiff> {
    const { in: subfolder = "", ...rest } = options;
    const { diff, oldCommit } = await this.compared(subfolder, rest);
    Repository.asked.set(diff, { repository: this, subfolder, oldCommit });
    return diff;
  }
  private compared(subfolder: string, options: Compare): Promise<Compared> {
    return compareToDraw({ bundleRoot: path.join(this.root, subfolder), ...(databricksCli === "databricks" ? {} : { cliPath: databricksCli }), ...options });
  }

  /**
   * The work behind an answer, committed: as it is compared and drawn on its own branch, and as it is
   * from the commit where that started, with none of its files on disk.
   */
  static async fromBothSides(diff: BundleDiff): Promise<[there: Seen, ahead: Seen] | undefined> {
    const { repository, subfolder, oldCommit } = Repository.asked.get(diff)!;
    if (oldCommit === undefined) return undefined;
    const bundleRoot = path.join(repository.root, subfolder);
    const seen = async (newCommit?: string): Promise<Seen> => {
      const compared = await repository.compared(subfolder, { commit: oldCommit, ...(newCommit !== undefined ? { newCommit } : {}) });
      const { versions } = compared;
      return { diff: compared.diff, ...(versions ? { drawn: await drawChanges({ ...compared, versions }, bundleRoot, undefined) } : {}) };
    };
    await repository.commit({}, "all of it");
    const there = await seen();
    const work = await repository.git("rev-parse", "HEAD");
    await repository.git("checkout", "-qf", "--detach", oldCommit);
    await mkdir(bundleRoot, { recursive: true });
    return [there, await seen(work)];
  }
  override async clone(name: string, ...options: string[]): Promise<Repository> {
    return new Repository((await super.clone(name, ...options)).root);
  }
}

interface Seen {
  diff: BundleDiff;
  drawn?: DrawnChanges;
}

/** The shared repository with these files on `main`. */
async function server(files: Files): Promise<Repository> {
  const { root } = await GitRepository.create(path.join(folder, String(made++), "origin"), files);
  return new Repository(root);
}
/** That repository, and a person's clone of it on a new branch. */
async function branch(files: Files = { "databricks.yml": bundle(TWO) }): Promise<{ origin: Repository; me: Repository }> {
  const origin = await server(files);
  const me = await origin.clone("me");
  await me.git("checkout", "-qb", "feat");
  return { origin, me };
}

const TWO = { a: "one", b: "two" };
/** My change in most cases: job `a` renamed. */
const MINE = { a: "mine", b: "two" };
const MATE = { mate: "theirs" };
const TARGETS = "targets:\n  dev:\n    default: true\n  prod: {}\n";

function jobs(names: Record<string, string>): string {
  return `resources:\n  jobs:\n${Object.entries(names).map(([key, name]) => `    ${key}:\n      name: ${name}\n`).join("")}`;
}
function bundle(names: Record<string, string> = {}, { include = [], extra = "", targets = TARGETS }: { include?: string[]; extra?: string; targets?: string } = {}): string {
  const files = include.length > 0 ? `include:\n${include.map((pattern) => `  - ${pattern}\n`).join("")}` : "";
  return `bundle:\n  name: t\n${files}${extra}${targets}${Object.keys(names).length > 0 ? jobs(names) : ""}`;
}

/** The answer in a few words, for comparing with the expected one. */
interface Shown {
  /** `+`, `-` or `~` with the setting, and the targets it holds for. */
  rows?: Record<string, "all" | string[]>;
  warnings?: Record<string, string>;
  notLookedAt?: string[];
  cannotCompare?: string;
}

function shown(diff: BundleDiff): Shown {
  BundleDiffSchema.parse(diff);
  if (diff.status === "cannotCompare") {
    const { reason } = diff;
    return { cannotCompare: [reason.code, "version" in reason && reason.code !== "cliTooOld" ? reason.version : "", "movedFrom" in reason ? `from ${reason.movedFrom?.join(", ")}` : "", "file" in reason ? `${reason.file}: ${reason.reason}` : ""].filter(Boolean).join(" ") };
  }
  const rows: NonNullable<Shown["rows"]> = {};
  const warnings: Record<string, string> = {};
  for (const { resource, change, path: parts, targets, warning, location } of diff.changes) {
    const setting = [resource.type, resource.key, ...parts.map((part) => (typeof part === "string" ? part : `[${part.value}]`))].join(".");
    if (!location) throw new Error(`${setting} has no location`);
    rows[`${{ added: "+", removed: "-", changed: "~" }[change]} ${setting}`] = targets.length === diff.targets.length ? "all" : targets;
    if (warning) warnings[setting] = warning;
  }
  for (const { path: parts, change, targets, location } of diff.targets.length > 0 ? diff.settings : diff.preview.settings) {
    const setting = parts.map((part) => (typeof part === "string" ? part : `[${part.value}]`)).join(".");
    if (!location) throw new Error(`${setting} has no location`);
    rows[`${{ added: "+", removed: "-", changed: "~" }[change]} ${setting}`] = targets.length === diff.targets.length ? "all" : targets;
  }
  const notLookedAt = diff.notAnalyzed.map(inWords).sort();
  return { rows, ...(Object.keys(warnings).length > 0 ? { warnings } : {}), ...(notLookedAt.length > 0 ? { notLookedAt } : {}) };
}
function inWords(item: NotAnalyzed): string {
  switch (item.code) {
    case "cliWarning":
      return `cliWarning ${/max_retires/.exec(item.message)?.[0] ?? item.message.replace(/ \(experimental\.scripts\) were not run\..*/, " were not run")}`;
    case "file":
      return `${item.file}: ${item.reason}`;
    case "pythonCode":
      return `pythonCode ${item.changedFiles.join(", ")}`;
    case "codeFiles":
      return `codeFiles ${item.files.map(({ file, change }) => `${change} ${file}`).join(", ")}`;
    case "gitSource":
      return `gitSource ${item.resources.map(({ key }) => key).join(", ")}`;
    case "secretValue":
      return `secretValue ${item.resource.key}`;
    case "needsSignIn":
      return `needsSignIn ${item.reference}: ${item.resources.map(({ key }) => key).join(", ")}`;
    case "oldNameInCode":
      return `oldNameInCode ${item.resources.map(({ key }) => key).join(", ")}`;
  }
}

const RENAMED: Shown = { rows: { "~ jobs.a.name": "all" } };
const NOTHING: Shown = { rows: {} };
const RECREATED = "mayBeRecreated";

type Case = [title: string, expected: Shown, run: () => Promise<BundleDiff>];

/** A branch made from `before`, with `after` saved but not committed. */
const edit = (before: Files, after: Files, options?: Compare) => async () => {
  const { me } = await branch(before);
  await me.write(after);
  return me.compare(options);
};
const root = (text: string): Files => ({ "databricks.yml": text });

const WITH_MATE = { ...TWO, ...MATE };
const MINE_WITH_MATE = { ...MINE, ...MATE };

/** A repository where pull requests go to `develop`, and `develop` has a colleague's job. */
async function develop(defaultBranch: "main" | "develop"): Promise<Repository> {
  const origin = await server(root(bundle(TWO)));
  await origin.git("checkout", "-qb", "develop");
  await origin.commit(root(bundle(WITH_MATE)));
  if (defaultBranch === "main") await origin.git("checkout", "-q", "main");
  return origin;
}
async function branchedFromDevelop(...steps: string[][]): Promise<{ origin: Repository; me: Repository }> {
  const origin = await develop("main");
  const me = await origin.clone("me");
  for (const step of steps) await me.git(...step);
  await me.commit(root(bundle(MINE_WITH_MATE)));
  return { origin, me };
}
/** My branch made from a colleague's branch, which isn't merged. */
async function branchedFromMate(): Promise<{ origin: Repository; me: Repository }> {
  const { origin, me } = await branch();
  await origin.git("checkout", "-qb", "theirs");
  await origin.commit(root(bundle(WITH_MATE)));
  await origin.git("checkout", "-q", "main");
  await me.git("fetch", "-q");
  await me.git("checkout", "-qb", "mine", "origin/theirs");
  await me.commit(root(bundle(MINE_WITH_MATE)));
  return { origin, me };
}
/** A fork whose own copy of main is old, with a branch made from the original repository. */
async function fork(): Promise<Repository> {
  const { origin, me } = await branch();
  const upstream = await origin.clone("upstream");
  await upstream.commit(root(bundle(WITH_MATE)));
  await me.git("remote", "add", "upstream", upstream.url);
  await me.git("fetch", "-q", "upstream");
  await me.git("checkout", "-qb", "f2", "upstream/main");
  await me.commit(root(bundle(MINE_WITH_MATE)));
  return me;
}

const whereItStarts: Case[] = [
  ["after merging main in", RENAMED, async () => {
    const { origin, me } = await branch();
    await me.commit(root(bundle(MINE)));
    await origin.commit({ "x.txt": "1", ...root(bundle(WITH_MATE)) });
    await me.git("fetch", "-q");
    await me.gitMayStop("merge", "-q", "--no-edit", "origin/main");
    await me.commit(root(bundle(MINE_WITH_MATE)));
    return me.compare();
  }],
  ["after rebasing on main", RENAMED, async () => {
    const { origin, me } = await branch();
    await origin.commit(root(bundle(WITH_MATE)));
    await me.git("fetch", "-q");
    await me.git("rebase", "-q", "origin/main");
    await me.commit(root(bundle(MINE_WITH_MATE)));
    return me.compare();
  }],
  ["main moved on and isn't fetched yet", RENAMED, async () => {
    const { origin, me } = await branch();
    await origin.commit(root(bundle(WITH_MATE)));
    await me.commit(root(bundle(MINE)));
    return me.compare();
  }],
  ["main merged in twice, and a branch merged both ways", RENAMED, async () => {
    const { origin, me } = await branch();
    await me.commit({ ...root(bundle(MINE)), "m.txt": "1" });
    for (const [names, mine, file] of [[WITH_MATE, MINE_WITH_MATE, "o.txt"], [{ ...WITH_MATE, c: "three" }, { ...MINE_WITH_MATE, c: "three" }, "o2.txt"]] as const) {
      await origin.commit({ [file]: "1", ...root(bundle(names)) });
      await me.git("fetch", "-q");
      await me.gitMayStop("merge", "-q", "--no-edit", "origin/main");
      await me.commit(root(bundle(mine)));
    }
    return me.compare();
  }],
  ["in the middle of a rebase", RENAMED, async () => {
    const { origin, me } = await branch();
    await me.commit(root(bundle(MINE)));
    await me.commit({ "t.txt": "1" });
    await origin.commit({ ...root(bundle(WITH_MATE)), "t.txt": "2" });
    await me.git("fetch", "-q");
    await me.gitMayStop("rebase", "origin/main");
    await me.write(root(bundle(MINE_WITH_MATE)));
    return me.compare();
  }],
  ["a branch already squash-merged into main", RENAMED, async () => {
    const { origin, me } = await branch();
    await me.commit(root(bundle(MINE)));
    await origin.commit(root(bundle(MINE)), "squash");
    await me.git("fetch", "-q");
    return me.compare();
  }],
  ["a fork whose main is old, branched from the original repository", RENAMED, async () => (await fork()).compare()],
  ["the same fork, with the original repository's main chosen", RENAMED, async () => (await fork()).compare({ branch: "upstream/main" })],
  ["pull requests go to develop, the default branch", RENAMED, async () => {
    const me = await (await develop("develop")).clone("me");
    await me.git("checkout", "-qb", "feat", "origin/develop");
    await me.commit(root(bundle(MINE_WITH_MATE)));
    return me.compare();
  }],
  ["pull requests go to develop, main is the default branch", RENAMED, async () => (await branchedFromDevelop(["checkout", "-qb", "feat", "origin/develop"])).me.compare()],
  ["the same, with develop chosen", RENAMED, async () => (await branchedFromDevelop(["checkout", "-qb", "feat", "origin/develop"])).me.compare({ branch: "origin/develop" })],
  ["develop checked out first, then branched", RENAMED, async () => (await branchedFromDevelop(["checkout", "-q", "develop"], ["checkout", "-qb", "feat"])).me.compare()],
  ["git switch -c feat develop", RENAMED, async () => (await branchedFromDevelop(["checkout", "-q", "develop"], ["switch", "-qc", "feat", "develop"])).me.compare()],
  // A new clone has no record of where the branch was made, so the default branch is all there is.
  ["a branch from develop, cloned again on another computer", { rows: { "~ jobs.a.name": "all", "+ jobs.mate": "all" } }, async () => {
    const { origin, me } = await branchedFromDevelop(["checkout", "-qb", "feat", "origin/develop"]);
    await me.git("push", "-q", "origin", "feat");
    const again = await origin.clone("again");
    await again.git("checkout", "-q", "feat");
    return again.compare();
  }],
  ["the same clone, with develop chosen", RENAMED, async () => {
    const { origin, me } = await branchedFromDevelop(["checkout", "-qb", "feat", "origin/develop"]);
    await me.git("push", "-q", "origin", "feat");
    const again = await origin.clone("again");
    await again.git("checkout", "-q", "feat");
    return again.compare({ branch: "origin/develop" });
  }],
  ["a branch made from a colleague's branch that isn't merged", RENAMED, async () => (await branchedFromMate()).me.compare()],
  ["the colleague's branch is merged and deleted afterwards", RENAMED, async () => {
    const { origin, me } = await branchedFromMate();
    await origin.git("merge", "-q", "--no-ff", "--no-edit", "theirs");
    await origin.git("branch", "-qD", "theirs");
    await me.git("fetch", "-q", "--prune");
    return me.compare();
  }],
  // As GitHub shows it too: main has no commit in common with the colleague's.
  ["the colleague's branch is squash-merged and deleted afterwards", { rows: { "~ jobs.a.name": "all", "+ jobs.mate": "all" } }, async () => {
    const { origin, me } = await branchedFromMate();
    await origin.commit(root(bundle(WITH_MATE)), "squash");
    await origin.git("branch", "-qD", "theirs");
    await me.git("fetch", "-q", "--prune");
    return me.compare();
  }],
  ["my branch cloned again on another computer", RENAMED, async () => {
    const { origin, me } = await branch();
    await me.commit(root(bundle(MINE)));
    await me.git("push", "-q", "origin", "feat");
    const again = await origin.clone("again");
    await again.git("checkout", "-q", "feat");
    return again.compare();
  }],
  ["my branch cloned straight away with -b", RENAMED, async () => {
    const { origin, me } = await branch();
    await me.commit(root(bundle(MINE)));
    await me.git("push", "-q", "origin", "feat");
    return (await origin.clone("again", "-b", "feat")).compare();
  }],
  ["a colleague's branch, checked out to review it", { rows: { "+ jobs.mate": "all" } }, async () => {
    const { origin, me } = await branch();
    await origin.git("checkout", "-qb", "theirs");
    await origin.commit(root(bundle(WITH_MATE)));
    await origin.git("checkout", "-q", "main");
    await me.git("fetch", "-q");
    await me.git("checkout", "-q", "theirs");
    return me.compare();
  }],
  ["a branch renamed after it was made", RENAMED, async () => {
    const { me } = await branch();
    await me.commit(root(bundle(MINE)));
    await me.git("push", "-q", "-u", "origin", "feat");
    await me.git("branch", "-m", "better");
    return me.compare();
  }],
  ["a commit checked out, not a branch", RENAMED, async () => {
    const { me } = await branch();
    await me.commit(root(bundle(MINE)));
    await me.git("checkout", "-q", "--detach");
    return me.compare();
  }],
  ["on main, nothing changed", NOTHING, async () => {
    const { me } = await branch();
    await me.git("checkout", "-q", "main");
    return me.compare();
  }],
  ["on main, edited but not committed", RENAMED, async () => {
    const { me } = await branch();
    await me.git("checkout", "-q", "main");
    await me.write(root(bundle(MINE)));
    return me.compare();
  }],
  ["on main, two commits not pushed", RENAMED, async () => {
    const { me } = await branch();
    await me.git("checkout", "-q", "main");
    await me.commit(root(bundle({ ...TWO, a: "x" })));
    await me.commit(root(bundle(MINE)));
    return me.compare();
  }],
  ["a repository that was never shared", RENAMED, async () => {
    const origin = await server(root(bundle(TWO)));
    await origin.git("checkout", "-qb", "feat");
    await origin.commit(root(bundle(MINE)));
    return origin.compare();
  }],
  ["only what isn't committed yet", { rows: { "~ jobs.b.name": "all" } }, async () => {
    const { me } = await branch();
    await me.commit(root(bundle(MINE)));
    await me.write(root(bundle({ a: "mine", b: "also" })));
    return me.compare({ commit: "HEAD" });
  }],
  ["a git worktree", RENAMED, async () => {
    const { me } = await branch();
    const tree = new Repository(`${me.root}-tree`);
    await me.git("worktree", "add", "-q", tree.root, "-b", "w2");
    await tree.write(root(bundle(MINE)));
    return tree.compare();
  }],
];

const SPLIT = { "databricks.yml": bundle({ a: "one" }, { include: ["resources/*.yml"] }), "resources/b.yml": jobs({ b: "two" }) };
const SPLIT_MINE = root(bundle({ a: "mine" }, { include: ["resources/*.yml"] }));
const LOCAL = { ...SPLIT, ".gitignore": "*.local.yml\n" };
const notebookJob = (notebook: string) => `resources:\n  jobs:\n    b:\n      name: two\n      tasks:\n        - task_key: t\n          notebook_task:\n            notebook_path: ${notebook}\n`;
const NESTED = bundle({}, { include: ["resources/*.yml", "resources/*/*.yml"] });
const NOTEBOOK_PATH = "~ jobs.b.tasks.[t].notebook_task.notebook_path";

const whichFiles: Case[] = [
  ["edited and saved, not committed", RENAMED, edit(root(bundle(TWO)), root(bundle(MINE)))],
  ["staged only", RENAMED, async () => {
    const { me } = await branch();
    await me.write(root(bundle(MINE)));
    await me.git("add", "-A");
    return me.compare();
  }],
  ["changed, then changed back in a later commit", NOTHING, async () => {
    const { me } = await branch();
    await me.commit(root(bundle({ a: "one" })));
    await me.commit(root(bundle(TWO)));
    return me.compare();
  }],
  ["a new YAML file git doesn't know yet", { rows: { "+ jobs.c": "all" } }, edit(SPLIT, { "resources/c.yml": jobs({ c: "three" }) })],
  ["a YAML file deleted", { rows: { "- jobs.b": "all" }, warnings: { "jobs.b": "mayBeDeleted" } }, edit(SPLIT, { "resources/b.yml": null })],
  ["a YAML file renamed", NOTHING, edit(SPLIT, { "resources/b.yml": null, "resources/z.yml": SPLIT["resources/b.yml"] })],
  ["one YAML file split into two", NOTHING, edit(
    { "databricks.yml": bundle({}, { include: ["resources/*.yml"] }), "resources/b.yml": jobs(TWO) },
    { "resources/b.yml": jobs({ b: "two" }), "resources/a.yml": jobs({ a: "one" }) },
  )],
  ["an empty YAML file", NOTHING, edit(SPLIT, { "resources/new.yml": "" })],
  ["databricks.yml renamed to databricks.yaml", NOTHING, edit(root(bundle(TWO)), { "databricks.yml": null, "databricks.yaml": bundle(TWO) })],
  ["a file git ignores, picked up by include", { rows: {}, notLookedAt: ["resources/c.local.yml: ignoredByGit"] }, edit(LOCAL, { "resources/c.local.yml": jobs({ c: "three" }) })],
  ["a file git ignores that was there all along", { ...RENAMED, notLookedAt: ["resources/c.local.yml: ignoredByGit"] }, edit(LOCAL, { "resources/c.local.yml": jobs({ c: "three" }), ...SPLIT_MINE })],
  ["a file git ignores that no bundle uses", RENAMED, edit({ ...SPLIT, ".gitignore": "build/\n" }, { "build/x.yml": jobs({ c: "three" }), ...SPLIT_MINE })],
  ["a file git ignores, named in include", { ...RENAMED, notLookedAt: ["me.yml: ignoredByGit"] }, async () => {
    const { me } = await branch({ "databricks.yml": bundle({ a: "one" }, { include: ["me.yml"] }), ".gitignore": "me.yml\n" });
    await me.write({ "me.yml": jobs({ c: "three" }), "databricks.yml": bundle({ a: "mine" }, { include: ["me.yml"] }) });
    return me.compare();
  }],
  ["an include from outside the bundle folder", RENAMED, edit(
    { "etl/databricks.yml": bundle({ b: "two" }, { include: ["../shared/*.yml"] }), "shared/a.yml": jobs({ a: "one" }) },
    { "shared/a.yml": jobs({ a: "mine" }) },
    { in: "etl" },
  )],
  ["two bundles in one repository, only the other one changed", NOTHING, edit(
    { "x/databricks.yml": bundle({ a: "one" }), "y/databricks.yml": bundle({ b: "two" }) },
    { "y/databricks.yml": bundle({ b: "mine" }) },
    { in: "x" },
  )],
  ["spaces and accents in folder and file names", { rows: { "~ jobs.b.name": "all" } }, edit(
    { "mon projet é/databricks.yml": bundle({ a: "one" }, { include: ["res é/*.yml"] }), "mon projet é/res é/b job.yml": jobs({ b: "two" }) },
    { "mon projet é/res é/b job.yml": jobs({ b: "mine" }) },
    { in: "mon projet é" },
  )],
  ["Windows line endings on disk, Unix ones in git", NOTHING, edit(root(bundle(TWO)), root(bundle(TWO).replaceAll("\n", "\r\n")))],
  ["an invisible marker at the start of the file", NOTHING, edit(root(bundle(TWO)), root(`\uFEFF${bundle(TWO)}`))],
  ["a sparse checkout without a shared folder", { rows: {}, notLookedAt: ["shared/a.yml: notOnDisk"] }, async () => {
    const { me } = await branch({ "etl/databricks.yml": bundle({ b: "two" }, { include: ["../shared/*.yml"] }), "shared/a.yml": jobs({ a: "one" }) });
    await me.git("sparse-checkout", "set", "etl");
    return me.compare({ in: "etl" });
  }],
  ["a file in a submodule", { rows: {}, notLookedAt: ["sub/a.yml: inSubmodule"] }, async () => {
    const shared = await server({ "a.yml": jobs({ a: "one" }) });
    const origin = await server(root(bundle({ b: "two" }, { include: ["sub/*.yml"] })));
    await origin.git("submodule", "add", "-q", shared.url, "sub");
    await origin.commit();
    const me = await origin.clone("me", "--recurse-submodules");
    await me.git("checkout", "-qb", "feat");
    return me.compare();
  }],
  ["a file stored with git LFS or git-crypt", { ...RENAMED, notLookedAt: ["resources/b.yml: gitFilter"] }, async () => {
    const { me } = await branch({ ...SPLIT, "resources/b.yml": "version https://git-lfs.github.com/spec/v1\noid sha256:aa\nsize 12\n", ".gitattributes": "resources/b.yml filter=lfs\n" });
    await me.write({ "resources/b.yml": jobs({ b: "two" }), ...SPLIT_MINE });
    return me.compare();
  }],
  ["a file left out of git archives", RENAMED, edit({ ...root(bundle(TWO)), ".gitattributes": "databricks.yml export-ignore\n" }, root(bundle(MINE)))],
  ["my own variable values, not in git", NOTHING, edit(
    { "databricks.yml": bundle({ a: "${var.v}" }, { extra: "variables:\n  v:\n    default: x\n" }), ".gitignore": ".databricks\n" },
    { ".databricks/bundle/dev/variable-overrides.json": '{"v":"zzz"}' },
  )],
  ...(process.platform === "win32"
    ? []
    : ([
        ["a YAML file that is a link to another file", RENAMED, async () => {
          const origin = await server({ "databricks.yml": bundle({ b: "two" }, { include: ["resources/*.yml"] }), "shared/a.yml": jobs({ a: "one" }) });
          await mkdir(path.join(origin.root, "resources"));
          await symlink("../shared/a.yml", path.join(origin.root, "resources/a.yml"));
          await origin.commit();
          const me = await origin.clone("me");
          await me.git("checkout", "-qb", "feat");
          await me.write({ "shared/a.yml": jobs({ a: "mine" }) });
          return me.compare();
        }],
        ["a YAML file that is a link to a file outside the repository", { ...RENAMED, notLookedAt: ["resources/c.yml: outsideRepository"] }, async () => {
          const { me } = await branch(SPLIT);
          const outside = path.join(path.dirname(me.root), "outside.yml");
          await writeFile(outside, jobs({ c: "three" }));
          await symlink(outside, path.join(me.root, "resources/c.yml"));
          await me.write(SPLIT_MINE);
          return me.compare();
        }],
      ] satisfies Case[])),
];

const ANCHOR = (seconds: number) => `x-def: &d\n  timeout_seconds: ${seconds}\n${bundle()}resources:\n  jobs:\n    a:\n      <<: *d\n      name: one\n    b:\n      <<: *d\n      name: two\n`;
const CLUSTER_VARIABLE = (version: string) =>
  `${bundle({}, { extra: `variables:\n  c:\n    type: complex\n    default:\n      spark_version: "${version}"\n      num_workers: 1\n  n:\n    default: \${var.c.spark_version}-x\n` })}resources:\n  jobs:\n    a:\n      name: \${var.n}\n      job_clusters:\n        - job_cluster_key: k\n          new_cluster: \${var.c}\n`;
const FOR_DEV = (value: string) => bundle({ a: "${var.v}" }, { extra: "variables:\n  v:\n    default: x\n", targets: `targets:\n  dev:\n    default: true\n    variables:\n      v: ${value}\n  prod: {}\n` });
const inProd = (text: string) => `targets:\n  dev:\n    default: true\n  prod:\n    resources:\n      jobs:\n${text}`;

const whatChanged: Case[] = [
  ["a value from a YAML anchor two jobs use", { rows: { "~ jobs.a.timeout_seconds": "all", "~ jobs.b.timeout_seconds": "all" } }, edit(root(ANCHOR(60)), root(ANCHOR(90)))],
  ["a YAML file moved, with its notebook path rewritten to match", NOTHING, edit(
    { "databricks.yml": NESTED, "resources/b.yml": notebookJob("../src/n.py") },
    { "resources/b.yml": null, "resources/deep/b.yml": notebookJob("../../src/n.py") },
  )],
  ["a YAML file moved, with its notebook path forgotten", { rows: { [NOTEBOOK_PATH]: "all" } }, edit(
    { "databricks.yml": NESTED, "resources/b.yml": notebookJob("../src/n.py") },
    { "resources/b.yml": null, "resources/deep/b.yml": notebookJob("../src/n.py") },
  )],
  ["another notebook", { rows: { [NOTEBOOK_PATH]: "all" } }, edit({ "databricks.yml": NESTED, "resources/b.yml": notebookJob("../src/n.py") }, { "resources/b.yml": notebookJob("../src/other.py") })],
  ["a block variable used as a cluster, and a variable that uses it", { rows: { "~ jobs.a.name": "all", "~ jobs.a.job_clusters.[k].new_cluster.spark_version": "all", "~ variables.c.default.spark_version": "all" } }, edit(root(CLUSTER_VARIABLE("15")), root(CLUSTER_VARIABLE("16")))],
  ["a variable's value for dev", { rows: { "~ jobs.a.name": ["dev"], "~ variables.v.default": ["dev"] } }, edit(root(FOR_DEV("d1")), root(FOR_DEV("d2")))],
  ["two jobs that swap their names", { rows: { "~ jobs.a.name": "all", "~ jobs.b.name": "all" } }, edit(root(bundle(TWO)), root(bundle({ a: "two", b: "one" })))],
  ["a job moved into prod", { rows: { "- jobs.b": ["dev"] }, warnings: { "jobs.b": "mayBeDeleted" } }, edit(root(bundle(TWO)), root(bundle({ a: "one" }, { targets: inProd("        b:\n          name: two\n") })))],
  ["an empty value in a target", { rows: {}, notLookedAt: ["cliWarning expected a string value, found null"] }, edit(root(bundle(TWO)), root(bundle(TWO, { targets: inProd("        b:\n          name:\n") })))],
  ["no targets at all", RENAMED, edit(root(bundle(TWO, { targets: "" })), root(bundle(MINE, { targets: "" })))],
  ["a target renamed", { rows: { "- targets.prod": "all", "+ targets.production": "all" } }, edit(root(bundle(TWO)), root(bundle(TWO).replace("prod:", "production:")))],
  // The CLI calls the target of a bundle without any `default`.
  ["the first targets in a bundle", { rows: { "+ targets.dev": "all", "+ targets.prod": "all" } }, edit(root(bundle(TWO, { targets: "" })), root(bundle(TWO)))],
];

/** The edits deployed to a real workspace on CLI 1.33.0, with what the deployment did as the expected answer. */
const DEPLOYED: Record<string, Record<string, Record<string, unknown>>> = {
  schemas: { a: { catalog_name: "workspace", name: "sales" }, b: { catalog_name: "workspace", name: "hr" } },
  volumes: { v: { catalog_name: "workspace", schema_name: "${resources.schemas.a.name}", name: "v" } },
  registered_models: { m: { catalog_name: "workspace", schema_name: "${resources.schemas.a.name}", name: "m1" } },
  dashboards: { d: { display_name: "d", file_path: "./one.lvdash.json", parent_path: "/Workspace/Users/me" } },
  secret_scopes: { k: { name: "keys" } },
};
const deployed = (type: string, key: string, settings: Record<string, unknown>) => {
  const text = (resources: typeof DEPLOYED) =>
    root(JSON.stringify({ bundle: { name: "t" }, variables: { c: { default: "workspace" } }, targets: { dev: { default: true }, prod: {} }, resources }));
  return edit(text(DEPLOYED), text({ ...DEPLOYED, [type]: { ...DEPLOYED[type], [key]: { ...DEPLOYED[type]![key], ...settings } } }));
};
const row = (text: string, warning?: string): Shown => ({ rows: { [text]: "all" }, ...(warning ? { warnings: { [text.slice(2)]: warning } } : {}) });
/** A name others can use is gone, and code isn't searched for it. */
const lost = (shown: Shown, keys = "v"): Shown => ({ ...shown, notLookedAt: [`oldNameInCode ${keys}`] });

const whatADeployDoes: Case[] = [
  ["a schema reference written out as the same name", NOTHING, deployed("volumes", "v", { schema_name: "sales" })],
  ["a reference to another schema", lost(row("~ volumes.v.schema_name", RECREATED)), deployed("volumes", "v", { schema_name: "${resources.schemas.b.name}" })],
  ["another schema's name written out", lost(row("~ volumes.v.schema_name", RECREATED)), deployed("volumes", "v", { schema_name: "hr" })],
  ["a schema renamed that a volume and a model point to", lost(hasDiff && cliIsAtLeast(1, 27, 0) ? row("~ schemas.a.name") : row("~ schemas.a.name", RECREATED), "a, v"), deployed("schemas", "a", { name: "sales2" })],
  ["the default volume type written out", NOTHING, deployed("volumes", "v", { volume_type: "MANAGED" })],
  ["another volume type", row("+ volumes.v.volume_type", RECREATED), deployed("volumes", "v", { volume_type: "EXTERNAL" })],
  ["a catalog in capitals", row("~ volumes.v.catalog_name", RECREATED), deployed("volumes", "v", { catalog_name: "WORKSPACE" })],
  ["a dashboard's folder without /Workspace", NOTHING, deployed("dashboards", "d", { parent_path: "/Users/me" })],
  ["a dashboard's folder with a slash at the end", row("~ dashboards.d.parent_path", RECREATED), deployed("dashboards", "d", { parent_path: "/Workspace/Users/me/" })],
  ["a dashboard's folder taken out", row("- dashboards.d.parent_path", RECREATED), deployed("dashboards", "d", { parent_path: undefined })],
  ["a secret scope's name in capitals", row("~ secret_scopes.k.name", RECREATED), deployed("secret_scopes", "k", { name: "KEYS" })],
  ["the same value through a variable", NOTHING, deployed("volumes", "v", { catalog_name: "${var.c}" })],
  ["a volume renamed", lost(row("~ volumes.v.name")), deployed("volumes", "v", { name: "v2" })],
  ["a volume's comment", row("+ volumes.v.comment"), deployed("volumes", "v", { comment: "x" })],
  ["a volume that prevent_destroy protects", lost({ rows: { "~ volumes.v.schema_name": "all", "+ volumes.v.lifecycle": "all" }, warnings: { "volumes.v.schema_name": "mayStopDeploy" } }), deployed("volumes", "v", { schema_name: "hr", lifecycle: { prevent_destroy: true } })],
  ["a volume taken out", lost(row("- volumes.v", "mayBeDeleted")), edit(
    { ...SPLIT, "resources/v.yml": JSON.stringify({ resources: { volumes: { v: { catalog_name: "c", schema_name: "s", name: "v" } } } }) },
    { "resources/v.yml": null },
  )],
];

const withResources = (resources: unknown, extra: Record<string, unknown> = {}) => root(JSON.stringify({ bundle: { name: "t" }, targets: { dev: {}, prod: {} }, resources, ...extra }));
const secret = (value: string) => ({ secrets: { s: { name: "n", catalog_name: "c", schema_name: "s", value } } });
const job = (name: string) => ({ jobs: { a: { name } } });

const notLookedAt: Case[] = [
  ["a misspelled setting", { rows: {}, notLookedAt: ["cliWarning max_retires"] }, edit(root(bundle(TWO)), root(`${bundle(TWO)}      max_retires: 3\n`))],
  ["a value looked up in the workspace", { rows: {}, notLookedAt: ["needsSignIn ${var.w}: a"] }, edit(
    withResources(job("${var.w}"), { variables: { w: { lookup: { warehouse: "one" } } } }),
    withResources(job("${var.w}"), { variables: { w: { lookup: { warehouse: "one" } } } }),
  )],
  ["the bundle's Python code", { rows: {}, notLookedAt: ["pythonCode resources/__init__.py"] }, edit(
    { ...withResources(job("one"), { python: { resources: ["resources:load_resources"] } }), "resources/__init__.py": "x = 1\n" },
    { "resources/__init__.py": "x = 2\n" },
  )],
  ["a script, in a bundle of one file", { rows: { ...RENAMED.rows, "+ experimental.scripts": "all" }, notLookedAt: ["cliWarning This bundle's scripts were not run"] }, edit(
    withResources(job("one")),
    withResources(job("mine"), { experimental: { scripts: { preinit: "echo hi" } } }),
  )],
  ["a section outside resources", { rows: { "+ run_as.user_name": "all" } }, edit(withResources(job("one")), withResources(job("one"), { run_as: { user_name: "a@example.com" } }))],
];

const cannotCompare: Case[] = [
  ["conflict markers in the YAML", { cannotCompare: "notLoaded new" }, edit(root(bundle(TWO)), root(`<<<<<<< HEAD\n${bundle(TWO)}=======\n${bundle(MINE)}>>>>>>> x\n`))],
  ["YAML that isn't finished", { cannotCompare: "notLoaded new" }, edit(root(bundle(TWO)), root(`${bundle(TWO)}    c:\n   name: [\n`))],
  ["YAML that was broken on main", { cannotCompare: "notLoaded old" }, edit(root(`${bundle(TWO)}    c:\n   name: [\n`), root(bundle(TWO)))],
  ["main asks for an older CLI", { cannotCompare: "notLoaded old" }, edit(
    root('bundle:\n  name: t\n  databricks_cli_version: "0.200.0"\n'),
    root('bundle:\n  name: t\n  databricks_cli_version: ">=1.0.0"\n'),
  )],
  // The script is never run, and without it the CLI doesn't read the included files.
  ["a preinit script in a bundle with included files", { cannotCompare: "preinitScript new" }, edit(SPLIT, root(`${SPLIT["databricks.yml"]}experimental:\n  scripts:\n    preinit: echo hi\n`))],
  ["a bundle that is new on this branch", { cannotCompare: "noBundle old" }, edit({ "README.md": "x" }, root(bundle(TWO)))],
  ["a bundle folder that moved", { cannotCompare: "noBundle old from x/databricks.yml" }, async () => {
    const { me } = await branch({ "x/databricks.yml": bundle(TWO) });
    await rename(path.join(me.root, "x"), path.join(me.root, "y"));
    return me.compare({ in: "y" });
  }],
  ["databricks.yml that git ignores", { cannotCompare: "file databricks.yml: ignoredByGit" }, edit({ ".gitignore": "databricks.yml\n" }, root(bundle(TWO)))],
  ["a clone that leaves old files on the server", { cannotCompare: "file databricks.yml: notDownloaded" }, async () => {
    const origin = await server(root(bundle(TWO)));
    await origin.commit(root(bundle({ ...TWO, a: "new" })));
    await origin.git("config", "uploadpack.allowFilter", "true");
    const me = await origin.clone("me", "--filter=blob:none");
    await me.git("checkout", "-qb", "feat", "HEAD~1");
    await origin.commit(root(bundle({ ...TWO, a: "newer" })));
    await me.git("fetch", "-q");
    return me.compare({ commit: "origin/main" });
  }],
  ["a clone without the commit both branches share", { cannotCompare: "noCommonCommit" }, async () => {
    const { origin, me } = await branch();
    await me.commit(root(bundle(MINE)));
    await me.git("push", "-q", "origin", "feat");
    await origin.commit({ "x.txt": "1" });
    return (await origin.clone("shallow", "--depth=1", "--no-single-branch", "-b", "feat")).compare();
  }],
  ["a branch that doesn't exist", { cannotCompare: "noBranch" }, async () => (await branch()).me.compare({ branch: "origin/nope" })],
  ["a repository without a commit", { cannotCompare: "noCommits" }, async () => {
    const empty = new Repository(path.join(folder, String(made++)));
    await empty.write(root(bundle(TWO)));
    await empty.git("init", "-q");
    return empty.compare();
  }],
  ["a folder without git", { cannotCompare: "noGit" }, async () => {
    const plain = new Repository(path.join(folder, String(made++)));
    await plain.write(root(bundle(TWO)));
    return plain.compare();
  }],
];

(hasDiff ? describe : describe.skip)(`the bundle diff on real repositories (${databricksCli})`, () => {
  const groups: Record<string, Case[]> = {
    "where the comparison starts": whereItStarts,
    "which files are read": whichFiles,
    "what changed": whatChanged,
    "what a deployment does": whatADeployDoes,
    "what is not looked at": notLookedAt,
    "what can't be compared": cannotCompare,
  };
  const answers = new Map<Case, Shown | { failed: unknown }>();
  beforeAll(async () => {
    await inParallel(Object.values(groups).flat(), async (each) => {
      answers.set(each, await each[2]().then(shown).catch((failed: unknown) => ({ failed })));
    });
  }, 300_000);

  // What a branch has is the same whether it is checked out or looked at from another one (#1269).
  test("each of them is the same from another branch", async () => {
    // Files that are only on this computer, or that Git gets from a server when they are checked out.
    const onlyHere = [
      "a file git ignores that was there all along",
      "a file git ignores, picked up by include",
      "databricks.yml that git ignores",
      "a file in a submodule",
      "a sparse checkout without a shared folder",
      "a clone that leaves old files on the server",
    ];
    const all = Object.values(groups).flat();
    expect(onlyHere.filter((title) => !all.some((each) => each[0] === title))).toEqual([]);
    const different: Record<string, unknown> = {};
    await inParallel(all.filter(([title]) => !onlyHere.includes(title)), async ([title, , run]) => {
      const sides = await Repository.fromBothSides(await run()).catch((failed: unknown) => failed);
      if (sides === undefined) return;
      if (!Array.isArray(sides)) return void (different[title] = String(sides));
      const [there, ahead] = sides as [Seen, Seen];
      // The two drawings without code are made in an empty folder of ours, with another name each time.
      const text = (seen: Seen) => JSON.stringify(seen, null, 1).replaceAll(/databricks-bundle-inspector-draw-\w+/g, "empty");
      try {
        expect(text(ahead)).toBe(text(there));
        expect(JSON.stringify([ahead.diff, ahead.drawn?.now])).not.toContain("databricks-bundle-inspector-");
      } catch (error) {
        different[title] = (error as Error).message;
      }
    });
    expect(different).toEqual({});
  }, 300_000);

  // Checked out, Git would get the missing file from the server. To look at a branch, nothing is downloaded.
  test("from another branch, a file that isn't in this clone is named, and so is one the bundle can't do without", async () => {
    const { origin } = await branch();
    await origin.git("checkout", "-qb", "work");
    await origin.commit({ "databricks.yml": bundle(MINE, { include: ["new.yml"] }), "new.yml": jobs({ c: "three" }) });
    await origin.git("checkout", "-q", "main");
    await origin.git("config", "uploadpack.allowFilter", "true");
    const me = await origin.clone("partial", "--filter=blob:none");
    const [commit, newCommit] = [await me.git("rev-parse", "origin/main"), await me.git("rev-parse", "origin/work")];
    expect(shown(await me.compare({ commit, newCommit }))).toEqual({ cannotCompare: "file databricks.yml: notDownloaded" });
    await me.git("cat-file", "-p", "origin/work:databricks.yml");
    expect(shown(await me.compare({ commit, newCommit }))).toEqual({ ...RENAMED, notLookedAt: ["new.yml: notDownloaded"] });
  });

  for (const [group, cases] of Object.entries(groups)) {
    describe(group, () => {
      test.each(cases.map((each) => [each[0], each] as const))("%s", (_, each) => expect(answers.get(each)).toEqual(each[1]));
    });
  }

  const sensitive = (value: unknown) => withResources(job("job ${var.pw}"), { variables: { pw: { default: value, sensitive: true } } });
  test.each<[string, Files, Files, Shown]>([
    ["a secret's value", withResources(secret("hunter2-old")), withResources(secret("hunter2-new")), { rows: { "~ secrets.s.value": "all" } }],
    ["a sensitive variable's value", sensitive("hunter2-old"), sensitive("hunter2-new"), { rows: { ...RENAMED.rows, "~ variables.pw.default": "all" } }],
    ["a secret written in one target", withResources(secret("same")), withResources(secret("same"), { targets: { dev: {}, prod: { resources: secret("hunter2") } } }), { rows: { "~ secrets.s.value": ["prod"] } }],
  ])("%s that changed is found, and never in the answer", async (_, before, after, expected) => {
    const compared = await edit(before, after)();
    expect(shown(compared)).toEqual(expected);
    expect(JSON.stringify(compared)).not.toContain("hunter2");
  });

  test("a sensitive block is never in the answer either", async () => {
    const compared = await edit(sensitive({ key: "hunter2-old" }), sensitive({ key: "hunter2-new" }))();
    expect(JSON.stringify(BundleDiffSchema.parse(compared))).not.toContain("hunter2");
  });

  // Two values for each section of `databricks.yml`. One a later CLI adds fails here until it has them.
  const SECTIONS: Record<string, [unknown, unknown] | "compared"> = {
    resources: "compared",
    variables: "compared",
    targets: "compared",
    // The older name of `targets`.
    environments: "compared",
    // Only names the files, whose content is compared.
    include: "compared",
    python: [{ mutators: ["one:change"] }, { mutators: ["two:change"] }],
    artifacts: [{ w: { type: "whl", path: "." } }, { w: { type: "whl", path: "./sub" } }],
    bundle: [{ name: "t", cluster_id: "one" }, { name: "t", cluster_id: "two" }],
    experimental: [{ python_wheel_wrapper: false }, { python_wheel_wrapper: true }],
    permissions: [[{ level: "CAN_VIEW", group_name: "one" }], [{ level: "CAN_VIEW", group_name: "two" }]],
    presets: [{ name_prefix: "one" }, { name_prefix: "two" }],
    run_as: [{ user_name: "one" }, { user_name: "two" }],
    scripts: [{ s: { content: "echo one" } }, { s: { content: "echo two" } }],
    sync: [{ exclude: ["one"] }, { exclude: ["two"] }],
    workspace: [{ root_path: "/Workspace/one" }, { root_path: "/Workspace/two" }],
  };

  test("every section of databricks.yml is compared", async () => {
    const sections = (await BundleSchema.read()).sections();
    expect(sections.filter((section) => !Object.hasOwn(SECTIONS, section))).toEqual([]);
    const found = await inParallel(sections.filter((section) => SECTIONS[section] !== "compared"), async (section) => {
      const [before, after] = SECTIONS[section] as [unknown, unknown];
      const { rows = {} } = shown(await edit(withResources(job("one"), { [section]: before }), withResources(job("one"), { [section]: after }))());
      return [section, Object.keys(rows).some((row) => row.slice(2).split(".")[0] === section)];
    });
    expect(found.filter(([, isThere]) => !isThere)).toEqual([]);
  });

  test("nothing in the repository changes, and no copy is left behind", async () => {
    const { me } = await branch(SPLIT);
    await me.write({ ...SPLIT_MINE, "resources/c.yml": jobs({ c: "three" }) });
    const state = async () => [await me.git("status", "--porcelain", "--ignored"), await me.git("for-each-ref"), await me.git("config", "--list", "--local"), await me.git("reflog")];
    const before = await state();
    await me.compare();
    expect(await state()).toEqual(before);
  });

  test("nor does it to look at what another branch has, or to draw that", async () => {
    const { me } = await branch(SPLIT);
    await me.commit(SPLIT_MINE);
    await me.git("checkout", "-q", "main");
    await me.write({ "resources/a.yml": jobs({ a: "not committed" }), "resources/c.yml": jobs({ c: "three" }) });
    const state = async () => [await me.git("status", "--porcelain", "--ignored"), await me.git("for-each-ref"), await me.git("config", "--list", "--local"), await me.git("reflog"), await me.git("count-objects", "-v"), await me.git("ls-files", "-v", "-s")];
    const [commit, newCommit] = [await me.git("rev-parse", "main"), await me.git("rev-parse", "feat")];
    const temp = path.join(folder, "temp-only-here");
    await mkdir(temp);
    const names = ["TMPDIR", "TEMP", "TMP"].filter((name) => process.env[name] !== undefined || name === "TMPDIR");
    const old = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = temp;
    try {
      const before = await state();
      const compared = await compareToDraw({ bundleRoot: me.root, commit, newCommit, ...(databricksCli === "databricks" ? {} : { cliPath: databricksCli }) });
      const { config } = (await drawChanges({ ...compared, versions: compared.versions! }, me.root, "dev")).now;
      expect([shown(compared.diff), config.resources?.jobs?.a]).toMatchObject([RENAMED, { name: "mine" }]);
      expect(await state()).toEqual(before);
      expect(await readdir(temp)).toEqual([]);
    } finally {
      names.forEach((name, index) => (old[index] === undefined ? delete process.env[name] : (process.env[name] = old[index])));
    }
  });
});

(hasDiff ? describe.skip : describe)(`the bundle diff on an older CLI (${databricksCli})`, () => {
  test("says which release it needs", async () => {
    const { me } = await branch();
    expect(await me.compare()).toMatchObject({ status: "cannotCompare", reason: { code: "cliTooOld", needed: "v1.26.0" } });
  });
});

(hasDiff ? describe : describe.skip)("the files the resources name (#103)", () => {
  const NOTEBOOK = "# Databricks notebook source\n";
  const RESOURCES = `resources:
  jobs:
    nightly:
      tasks:
        - { task_key: notebook, notebook_task: { notebook_path: ../src/load.py } }
        - { task_key: python, spark_python_task: { python_file: ../src/main.py }, environment_key: e }
        - { task_key: sql, sql_task: { warehouse_id: w, file: { path: ../src/q.sql } } }
        - { task_key: dbt, dbt_task: { project_directory: ../dbt, commands: [dbt run] } }
        - { task_key: library, notebook_task: { notebook_path: ../src/load.py }, libraries: [{ whl: ../lib/a.whl }, { requirements: ../requirements.txt }] }
        - { task_key: each, for_each_task: { inputs: "[1]", task: { task_key: inside, notebook_task: { notebook_path: ../src/inside.ipynb } } } }
      environments: [{ environment_key: e, spec: { environment_version: "2", dependencies: ["-r ../requirements.txt"] } }]
    from_git:
      git_source: { git_url: "https://example.com/r", git_provider: gitHub, git_branch: main }
      tasks: [{ task_key: t, notebook_task: { notebook_path: src/load.py } }]
  pipelines:
    clean: { name: clean, root_path: ../etl, libraries: [{ glob: { include: ../etl/transformations/** } }, { notebook: { path: ../src/load.py } }, { file: { path: ../src/q.sql } }] }
  dashboards: { sales: { display_name: s, warehouse_id: w, file_path: ../sales.lvdash.json } }
  alerts: { low: { display_name: l, warehouse_id: w, file_path: ../low.dbalert.json } }
  genie_spaces: { ask: { title: a, warehouse_id: w, file_path: ../ask.geniespace.json } }
  apps: { shop: { name: shop, source_code_path: ../web } }
`;
  const EXTRA = 'sync: { exclude: ["web/tests/**"] }\n';
  const PROD = "targets:\n  dev: { default: true }\n  prod: { resources: { jobs: { nightly: { tasks: [{ task_key: notebook, notebook_task: { notebook_path: src/prod.py } }] } } } }\n";
  const BEFORE: Files = {
    "databricks.yml": `bundle: { name: t }\ninclude: [resources/*.yml]\n${EXTRA}${PROD}`,
    "resources/all.yml": RESOURCES,
    "src/load.py": NOTEBOOK, "src/prod.py": NOTEBOOK, "src/main.py": "1\n", "src/q.sql": "select 1\n", "src/helper.py": "1\n",
    "src/inside.ipynb": JSON.stringify({ cells: [], metadata: { language_info: { name: "python" } }, nbformat: 4, nbformat_minor: 5 }),
    "dbt/dbt_project.yml": "name: a\n", "lib/a.whl": "\0a", "requirements.txt": "pandas\n",
    "etl/transformations/silver/x.sql": "select 1\n", "etl/utilities/u.py": "1\n",
    "sales.lvdash.json": '{"pages":[]}', "ask.geniespace.json": '{"version":1}', "low.dbalert.json": '{"evaluation":{"source":{"name":"a"},"comparison_operator":"EQUAL","threshold":{"value":{"double_value":1}}},"query_lines":["select 1"],"schedule":{"quartz_cron_schedule":"0 0 1 * * ?","timezone_id":"UTC"}}',
    "web/app.py": "1\n", "web/tests/t.py": "1\n", "README.md": "1\n",
  };
  const code = Object.keys(BEFORE).filter((file) => !["databricks.yml", "resources/all.yml"].includes(file));
  /** Each setting with changed files behind it, in the targets it has them. */
  const uses = (diff: BundleDiff) =>
    diff.status !== "compared"
      ? [JSON.stringify(diff.reason)]
      : diff.changes.map(({ resource, jobPart, path: parts, content, targets }) =>
          `${resource.key}${jobPart?.kind === "task" ? `/${jobPart.task}` : ""} ${parts.at(-1) as string}: ${content?.files.join(", ")}${content?.notUploaded ? ` (not ${content.notUploaded.map(({ file }) => file).join(", ")})` : ""}${targets.length < 2 ? ` in ${targets.join()}` : ""}`,
        );

  test("every type of resource, from a YAML file in a folder of its own", async () => {
    const { me } = await branch(BEFORE);
    // A blank line at the end changes a file and keeps it what it is.
    await me.write(Object.fromEntries(code.map((file) => [file, `${BEFORE[file]}\n`])));
    const diff = await me.compare();
    BundleDiffSchema.parse(diff);
    expect(uses(diff).sort()).toEqual([
      "ask file_path: ask.geniespace.json",
      "clean include: etl/transformations/silver/x.sql",
      "clean path: src/load.py",
      "clean path: src/q.sql",
      "low file_path: low.dbalert.json",
      "nightly dependencies: requirements.txt",
      "nightly/dbt project_directory: dbt/dbt_project.yml",
      "nightly/each notebook_path: src/inside.ipynb",
      "nightly/library notebook_path: src/load.py",
      "nightly/library requirements: requirements.txt",
      "nightly/library whl: lib/a.whl",
      "nightly/notebook notebook_path: src/load.py in dev",
      "nightly/notebook notebook_path: src/prod.py in prod",
      "nightly/python python_file: src/main.py",
      "nightly/sql path: src/q.sql",
      "sales file_path: sales.lvdash.json",
      "shop source_code_path: web/app.py, web/tests/t.py (not web/tests/t.py)",
    ]);
    if (diff.status !== "compared") return;
    expect(diff.files.map(({ file }) => file)).toEqual(code.filter((file) => !["src/helper.py", "etl/utilities/u.py", "README.md"].includes(file)).sort());
    expect(diff.notAnalyzed.map(inWords)).toEqual(["codeFiles changed etl/utilities/u.py, changed src/helper.py", "gitSource from_git"]);
  });

  test("the libraries and archives a deploy uploads on their own, each from the folder the CLI looks in", async () => {
    const workspace = await startDeployedWorkspace();
    try {
      const names = ["cluster-1.whl", "cluster.jar", "code.tgz", "env.whl", "env-git.whl", "git-1.whl", "git.jar", "each.whl", "each.jar", "pipeline.whl", "policy.whl", "task.whl"].map((name) => `dist/${name}`);
      const library = `resources:
  clusters: { c: { cluster_name: c, spark_version: 15.4.x-scala2.12, node_type_id: i3.xlarge, num_workers: 1, libraries: [{ whl: ./dist/cluster-*.whl }, { jar: dist/cluster.jar }] } }
  cluster_policies: { p: { name: p, definition: "{}", libraries: [{ whl: ./dist/policy.whl }] } }
  pipelines: { l: { name: l, serverless: true, catalog: c, schema: s, environment: { dependencies: [dist/pipeline.whl] } } }
  jobs:
    here:
      environments: [{ environment_key: e, spec: { environment_version: "4", dependencies: [dist/env.whl, pandas] } }]
      tasks:
        - { task_key: t, notebook_task: { notebook_path: /n }, libraries: [{ whl: ./dist/task.whl }] }
        - { task_key: ai, environment_key: e, ai_runtime_task: { experiment: e, code_source_path: ./dist/code.tgz, deployments: [{ command_path: ../c.sh, compute: { accelerator_type: GPU_1xA10, accelerator_count: 1 } }] } }
    from_git:
      git_source: { git_url: "https://example.com/r", git_provider: gitHub, git_branch: main }
      environments: [{ environment_key: e, spec: { environment_version: "4", dependencies: [dist/env-git.whl, "-r ./requirements.txt"] } }]
      tasks:
        - { task_key: t, notebook_task: { notebook_path: n }, libraries: [{ whl: ./dist/git-*.whl }, { jar: dist/git.jar }, { requirements: ./requirements.txt }] }
        - { task_key: f, for_each_task: { inputs: "[1]", task: { task_key: i, notebook_task: { notebook_path: n }, libraries: [{ whl: dist/each.whl }, { jar: ./dist/each.jar }] } } }
`;
      // Each file is in the bundle folder and beside the YAML file, so the wrong one would show.
      const files = Object.fromEntries([...names, "requirements.txt"].flatMap((name) => [[name, "1"], [`resources/${name}`, "1"]]));
      const { me } = await branch({ "databricks.yml": `bundle: { name: libraries }\nworkspace: { host: "${workspace.host}" }\ninclude: [resources/*.yml]\ntargets: { dev: { default: true } }\n`, "resources/all.yml": library, "c.sh": "1", ...files });
      await me.write(Object.fromEntries(Object.keys(files).map((file) => [file, "2"])));
      const { stderr } = await new CliPlanner(folder, workspace, "").askCli(me.root, ["bundle", "deploy"]);
      const uploaded = [...stderr.matchAll(/^Uploading (?!bundle files)(.+)\.\.\.$/gm)].map((match) => match[1]!.replaceAll("\\", "/")).sort();
      expect(uploaded).toHaveLength(names.length - 1);
      const diff = await me.compare();
      if (diff.status !== "compared") throw new Error(JSON.stringify(diff.reason));
      expect(diff.changes.flatMap(({ content }) => content?.files ?? []).sort()).toEqual(uploaded);
      expect(diff.files.map(({ file }) => file)).toEqual(uploaded);
    } finally {
      await workspace.close();
    }
  });

  test("a file no resource names changes none of them", async () => {
    const { me } = await branch(BEFORE);
    await me.write({ "README.md": "2\n", "src/helper.py": "2\n", "web2/a.js": "1\n", "etl/transformations2/x.sql": "1\n" });
    expect(uses(await me.compare())).toEqual([]);
  });
});
