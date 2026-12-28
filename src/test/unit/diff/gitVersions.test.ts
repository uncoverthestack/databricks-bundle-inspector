import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { aheadOn, branchStart, configureGitLookup, gitChangePlaces, oldFile, onPickedBranch, otherBranches, otherTags, readOldFiles, repositoryRoot, startingPoint, writeOldFiles } from "../../../bundle/diff/gitVersions.js";
import { programOnPath } from "../../../databricksCli/cliCandidates.js";
import { GitRepository, useEmptyGitSettings } from "../../gitRepository.js";

/** What the Bundle Changes tab asks Git, on real repositories. The comparison's own questions are in `compareWithGit.test.ts`. */

jest.setTimeout(60_000);

const environmentBefore = { ...process.env };
let folder: string;
let made = 0;
beforeAll(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-git-unit-")));
  await writeFile(path.join(folder, "empty"), "");
  useEmptyGitSettings(path.join(folder, "empty"));
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
const create = (files = {}, name = "") => GitRepository.create(path.join(folder, String(made++), name), { "a.yml": "a: 1\n", ...files });

describe("the branch the work is compared with, as people say it", () => {
  /** What it is compared with, and the names offered beside it. */
  const startOf = async ({ root }: GitRepository) => {
    const { branch, isLastCommit, leftIt, others } = await branchStart(root);
    return { with: isLastCommit ? "last commit" : branch, leftIt, others: others.map(({ name }) => name) };
  };
  /** A repository whose first branch is `first`, with no server, and `mine` made from it. */
  const madeFrom = async (first: string) => {
    const repository = await create();
    await repository.git("branch", "-m", "main", first);
    await repository.git("checkout", "-qb", "mine");
    return repository;
  };
  const forgetHow = (repository: GitRepository) => repository.git("reflog", "expire", "--expire=now", "--all");

  test("without the server's name, on a branch made from it", async () => {
    const clone = await (await create({}, "origin")).clone("me");
    await clone.git("checkout", "-qb", "feat/x", "origin/main");
    expect(await branchStart(clone.root)).toEqual({ current: "feat/x", branch: "main", ref: "refs/remotes/origin/main", leftIt: true, others: [] });
  });

  test("with the server's name on that branch itself: what isn't pushed yet is the difference", async () => {
    const clone = await (await create({}, "origin")).clone("me");
    expect(await startOf(clone)).toEqual({ with: "origin/main", leftIt: false, others: [] });
  });

  test("with no branch checked out, nothing was left", async () => {
    const clone = await (await create({}, "origin")).clone("me");
    await clone.git("checkout", "-q", "--detach");
    expect(await startOf(clone)).toEqual({ with: "main", leftIt: false, others: [] });
  });

  test("with no branch checked out, it says which tag or commit is", async () => {
    const repository = await create();
    const on = async () => {
      const { current, detached } = await branchStart(repository.root);
      return current ?? detached;
    };
    const short = async () => (await repository.git("rev-parse", "HEAD")).slice(0, 7);
    await repository.git("tag", "v1.0.0");
    // On a branch, the branch is what counts.
    expect(await on()).toBe("main");
    await repository.git("checkout", "-q", "v1.0.0");
    expect(await on()).toEqual({ name: "v1.0.0", isTag: true });

    // Two tags on one commit: the one that was asked for, however it was written, and whichever is newer.
    await repository.git("tag", "-a", "shop/v2", "-m", "Shop");
    for (const [asked, name] of [["shop/v2", "shop/v2"], ["v1.0.0", "v1.0.0"], ["tags/shop/v2", "shop/v2"], ["refs/tags/v1.0.0", "v1.0.0"]]) {
      await repository.git("checkout", "-q", "main");
      await repository.git("checkout", "-q", asked!);
      expect([asked, await on()]).toEqual([asked, { name, isTag: true }]);
    }
    // Without Git's log, either is true.
    await forgetHow(repository);
    expect(["v1.0.0", "shop/v2"]).toContain((await branchStart(repository.root)).detached?.name);

    // A commit after the tag has no name, only its number, in the same length whatever the settings say.
    await repository.commit({ "b.yml": "b: 1\n" });
    expect(await on()).toEqual({ name: await short() });
    await repository.git("config", "core.abbrev", "no");
    expect(await on()).toEqual({ name: await short() });
  });

  test.each(["main", "master", "trunk", "develop", "team/base"])("made from %s, with no server", async (first) => {
    const repository = await madeFrom(first);
    expect(await startOf(repository)).toEqual({ with: first, leftIt: true, others: [] });
    // A tag of the same name is not the branch.
    await repository.commit({ "b.yml": "b: 1\n" });
    await repository.git("tag", first);
    expect((await branchStart(repository.root)).ref).toBe(`refs/heads/${first}`);
  });

  test("the branch Git recorded comes before main, with a server or without, and main is offered", async () => {
    const repository = await create();
    await repository.git("checkout", "-qb", "develop");
    await repository.git("checkout", "-qb", "mine");
    expect(await startOf(repository)).toEqual({ with: "develop", leftIt: true, others: ["main"] });

    const origin = await create({}, "origin");
    await origin.git("branch", "develop");
    const clone = await origin.clone("me");
    await clone.git("checkout", "-q", "develop");
    await clone.git("checkout", "-qb", "mine");
    expect(await branchStart(clone.root)).toMatchObject({ branch: "develop", ref: "refs/remotes/origin/develop", others: [{ name: "main", ref: "refs/remotes/origin/main" }] });
    // Only here, never pushed: still the branch this one was made from.
    await clone.git("checkout", "-qb", "step-1", "--no-track");
    await clone.git("checkout", "-qb", "step-2");
    expect(await startOf(clone)).toMatchObject({ with: "step-1" });
  });

  test("a branch that was merged and deleted on the server is no longer the one", async () => {
    const origin = await create({}, "origin");
    await origin.git("branch", "first");
    const clone = await origin.clone("me");
    await clone.git("checkout", "-q", "first");
    await clone.git("checkout", "-qb", "mine");
    expect(await startOf(clone)).toMatchObject({ with: "first" });
    await origin.git("branch", "-D", "first");
    await clone.git("fetch", "-q", "--prune");
    expect(await startOf(clone)).toMatchObject({ with: "main" });
  });

  test.each(["main", "master"])("%s when Git has no record", async (usual) => {
    const repository = await madeFrom(usual);
    await repository.git("branch", "develop");
    await forgetHow(repository);
    expect(await startOf(repository)).toEqual({ with: usual, leftIt: true, others: ["develop"] });
  });

  test("made on one branch and first checked out from another: asked for, unless the usual one has where it started", async () => {
    for (const isCloned of [false, true]) {
      const origin = await create({}, "origin");
      await origin.git("checkout", "-qb", "develop");
      await origin.commit({ "d.yml": "d: 1\n" });
      await origin.git("checkout", "-q", "main");
      const repository = isCloned ? await origin.clone("me") : origin;
      await repository.git("checkout", "-q", "develop");
      await repository.git("branch", "mine", "HEAD");
      await repository.git("checkout", "-q", "main");
      await repository.git("checkout", "-q", "mine");
      const start = await branchStart(repository.root);
      expect([start.branch, start.others.map(({ name }) => name).sort()]).toEqual([undefined, ["develop", "main"]]);
      expect(await startingPoint(repository.root)).toEqual({});
      // Once main has develop's work, comparing with it only shows what is mine.
      await repository.git("branch", "-f", "main", "develop");
      if (isCloned) await repository.git("update-ref", "refs/remotes/origin/main", "develop");
      expect((await branchStart(repository.root)).branch).toBe("main");
    }
  });

  test("no record, no main and no master: none is named, and the ones there are offered, the server's first one before the others", async () => {
    const repository = await madeFrom("trunk");
    await repository.git("branch", "other");
    await forgetHow(repository);
    const { branch, others, ...rest } = await branchStart(repository.root);
    expect([branch, others.map(({ name }) => name).sort(), rest]).toEqual([undefined, ["other", "trunk"], { current: "mine", leftIt: false }]);

    const origin = await create({}, "origin");
    await origin.git("branch", "-m", "main", "production");
    for (const name of ["a", "b", "c", "mine", "z"]) await origin.git("branch", name);
    const clone = await origin.clone("me");
    await clone.git("remote", "rename", "origin", "azure");
    await clone.git("remote", "set-head", "azure", "production");
    await clone.git("checkout", "-q", "mine");
    const offered = (await branchStart(clone.root)).others;
    expect(offered[0]).toEqual({ name: "production", ref: "refs/remotes/azure/production", isOnServer: true });
    expect(offered).toHaveLength(4);
  });

  test.each(["main", "trunk"])("on %s itself with no server, the last commit is the start, with other branches or without", async (first) => {
    const repository = await create();
    if (first !== "main") await repository.git("branch", "-m", "main", first);
    expect(await startOf(repository)).toEqual({ with: "last commit", leftIt: false, others: [] });
    await repository.git("branch", "other");
    expect(await startOf(repository)).toEqual({ with: "last commit", leftIt: false, others: ["other"] });
  });

  test("on the server's first branch, its copy on the server is the start", async () => {
    const origin = await create({}, "origin");
    await origin.git("branch", "-m", "main", "trunk");
    await origin.git("branch", "develop");
    const clone = await origin.clone("me");
    expect(await startOf(clone)).toEqual({ with: "origin/trunk", leftIt: false, others: ["develop"] });
    const single = await origin.clone("single", "--single-branch");
    expect(await startOf(single)).toEqual({ with: "origin/trunk", leftIt: false, others: [] });
  });

  test("with only this branch fetched, none is named: its own copy would say nothing changed", async () => {
    const origin = await create({}, "origin");
    await origin.git("checkout", "-qb", "feat");
    const none = { with: undefined, leftIt: false, others: [] };
    expect(await startOf(await origin.clone("single", "--single-branch", "--branch", "feat"))).toEqual(none);
    // As `actions/checkout` does for a push, with its default of one commit and with more of them.
    for (const depth of ["--depth=1", "--depth=50"]) {
      const run = new GitRepository(await mkdtemp(path.join(folder, "run-")));
      await run.git("init", "-q");
      await run.git("remote", "add", "origin", origin.url);
      await run.git("fetch", "-q", "--no-tags", depth, "origin", "+refs/heads/feat:refs/remotes/origin/feat");
      await run.git("checkout", "-q", "--force", "-B", "feat", "refs/remotes/origin/feat");
      expect(await startOf(run)).toEqual(none);
    }
  });

  test("on the only branch of a repository made here, also once Git's log of it is gone", async () => {
    const repository = await create();
    await repository.git("branch", "-m", "main", "trunk");
    await forgetHow(repository);
    expect(await startOf(repository)).toEqual({ with: "last commit", leftIt: false, others: [] });
  });

  test("a folder outside Git, and a repository with no commits, name none", async () => {
    const plain = await mkdtemp(path.join(folder, "plain-"));
    expect(await branchStart(plain)).toEqual({ leftIt: false, others: [] });
    await new GitRepository(plain).git("init", "-q");
    expect(await branchStart(plain)).toEqual({ leftIt: false, others: [] });
  });
});

describe("where a branch started, when the server's copy known here is behind", () => {
  /** A clone whose local `main` has a colleague's commit that `origin/main` doesn't. */
  const behind = async () => {
    const clone = await (await create({}, "origin")).clone("me");
    clone.committer = "colleague@example.com";
    await clone.commit({ "theirs.yml": "a: 1\n" });
    clone.committer = undefined;
    return { clone, theirs: await clone.git("rev-parse", "HEAD") };
  };
  const startOf = async ({ root }: GitRepository, chosen?: string) => (await startingPoint(root, chosen)).commit;

  test("a colleague's work on the local main isn't this branch's, with commits here or without", async () => {
    const { clone, theirs } = await behind();
    await clone.git("checkout", "-qb", "mine");
    expect(await startingPoint(clone.root)).toEqual({ branch: "origin/main", commit: theirs });
    await clone.commit({ "mine.yml": "a: 1\n" });
    expect(await startOf(clone)).toBe(theirs);
    // A branch someone picked is taken as it is.
    expect(await startOf(clone, "refs/remotes/origin/main")).toBe(await clone.git("rev-parse", "origin/main"));
  });

  test("another server's copy that is further along counts", async () => {
    const { clone, theirs } = await behind();
    await clone.git("remote", "add", "upstream", "../nowhere");
    await clone.git("update-ref", "refs/remotes/upstream/main", theirs);
    await clone.git("checkout", "-qb", "mine");
    await clone.git("branch", "-f", "main", "origin/main");
    await clone.commit({ "mine.yml": "a: 1\n" });
    expect(await startOf(clone)).toBe(theirs);
    // On main itself, too.
    await clone.git("checkout", "-qB", "main", theirs);
    expect(await startOf(clone)).toBe(theirs);
  });

  test("what I committed to my own main and never pushed is still mine, before a colleague's work or after it", async () => {
    const clone = await (await create({}, "origin")).clone("me");
    const pushed = await clone.git("rev-parse", "HEAD");
    await clone.commit({ "mine.yml": "a: 1\n" });
    await clone.git("checkout", "-qb", "mine");
    expect(await startOf(clone)).toBe(pushed);

    const { clone: other, theirs } = await behind();
    await other.commit({ "mine.yml": "a: 1\n" });
    await other.git("checkout", "-qb", "mine");
    expect(await startOf(other)).toBe(theirs);
  });

  test("my branch merged into my main and not pushed is still mine", async () => {
    const clone = await (await create({}, "origin")).clone("me");
    const pushed = await clone.git("rev-parse", "HEAD");
    await clone.git("checkout", "-qb", "mine");
    await clone.commit({ "mine.yml": "a: 1\n" });
    await clone.git("branch", "-f", "main", "mine");
    expect(await startOf(clone)).toBe(pushed);
  });
});

describe("the other branches", () => {
  test("the last one worked on first, without the one checked out or the server's HEAD", async () => {
    const origin = await create({}, "origin");
    await origin.git("branch", "old/work");
    const clone = await origin.clone("me");
    await clone.git("checkout", "-qb", "newest");
    process.env.GIT_COMMITTER_DATE = "2040-01-01T00:00:00Z";
    await clone.gitMayStop("-c", "user.name=t", "commit", "-qm", "later", "--allow-empty");
    delete process.env.GIT_COMMITTER_DATE;
    await clone.git("checkout", "-qb", "mine", "origin/main");
    const branches = await otherBranches(clone.root);
    expect(branches.map(({ name, isOnServer }) => [name, isOnServer])).toEqual(expect.arrayContaining([["newest", false], ["main", false], ["origin/main", true], ["origin/old/work", true]]));
    expect(branches).toHaveLength(4);
    expect(branches.find(({ name }) => name === "origin/old/work")?.ref).toBe("refs/remotes/origin/old/work");
  });

  test("none in a repository with one", async () => {
    expect(await otherBranches((await create()).root)).toEqual([]);
  });
});

describe("the tags to pick from", () => {
  const names = async (folder: string) => (await otherTags(folder)).map(({ name }) => name);

  test("every one on a commit, the newest first, and never among the branches", async () => {
    const repository = await create();
    expect([await otherTags(repository.root), (await branchStart(repository.root)).hasTags]).toEqual([[], undefined]);
    const at = async (day: number, ...args: string[]) => {
      repository.date = `2026-01-0${day}T00:00:00Z`;
      await repository.git(...args);
      repository.date = undefined;
    };
    await at(1, "commit", "-q", "--allow-empty", "-m", "one");
    await at(3, "tag", "-a", "shop/v2", "-m", "Shop");
    // Made at one time, as a release of several packages is: by number, not by letter.
    for (const name of ["v1.9.0", "v1.10.0"]) await at(2, "tag", "-a", name, "-m", name);
    await repository.git("tag", "plain");
    // A signing key, and a folder, have no bundle in them.
    await repository.git("tag", "key", await repository.git("rev-parse", "HEAD:a.yml"));
    await repository.git("tag", "-a", "noted-key", "-m", "Key", await repository.git("rev-parse", "HEAD:a.yml"));
    await repository.git("tag", "folder", await repository.git("rev-parse", "HEAD^{tree}"));
    expect(await otherTags(repository.root)).toEqual(["shop/v2", "v1.10.0", "v1.9.0", "plain"].map((name) => ({ name, ref: `refs/tags/${name}` })));
    expect(await otherBranches(repository.root)).toEqual([]);
    expect(await branchStart(repository.root)).toEqual({ current: "main", leftIt: false, isLastCommit: true, others: [], hasTags: true });
  });

  test("not the one checked out, but the others on that commit, and all of them on a branch", async () => {
    const repository = await create();
    for (const name of ["v1", "v2"]) await repository.git("tag", name);
    expect((await names(repository.root)).sort()).toEqual(["v1", "v2"]);
    await repository.git("checkout", "-q", "v1");
    expect(await names(repository.root)).toEqual(["v2"]);
    // From one to the other on the same commit, Git itself still says it is on the first.
    await repository.git("checkout", "-q", "main");
    await repository.git("checkout", "-q", "v2");
    expect(await names(repository.root)).toEqual(["v1"]);
  });
});

describe("a picked tag", () => {
  const tag = (name: string, on?: string) => ({ name, ref: `refs/tags/${name}`, ...(on !== undefined ? { on } : {}) });

  test.each([["plain", []], ["annotated", ["-a", "-m", "Release"]]])("that is %s is a commit to start from, and can be ahead", async (_, how) => {
    const repository = await create();
    const first = await repository.git("rev-parse", "HEAD");
    await repository.git("tag", ...how, "v1");
    await repository.commit({ "a.yml": "a: 2\n" });
    const second = await repository.git("rev-parse", "HEAD");
    await repository.git("tag", ...how, "v2");
    expect(await startingPoint(repository.root, "refs/tags/v1")).toEqual({ branch: "refs/tags/v1", commit: first });
    expect(await aheadOn(repository.root, tag("v1"))).toBeUndefined();
    await repository.git("checkout", "-q", "v1");
    expect(await startingPoint(repository.root, "refs/tags/v2")).toEqual({ branch: "refs/tags/v2", commit: first });
    expect(await aheadOn(repository.root, tag("v2"))).toEqual({ commits: 1, from: first, to: second });
  });

  test("trades places with the branch before it once it is checked out itself, and only then", async () => {
    const repository = await create();
    for (const name of ["v1", "same"]) await repository.git("tag", name);
    const other = async (name: string, on?: string) => {
      const onPicked = await onPickedBranch(repository.root, tag(name, on));
      return onPicked ? (onPicked.cameFrom?.ref ?? "none") : "not on it";
    };
    // The branch is on the tag's commit, but it is the branch that is checked out.
    expect([await other("v1"), await other("v1", "main")]).toEqual(["not on it", "not on it"]);
    await repository.git("checkout", "-q", "v1");
    expect([await other("v1"), await other("v1", "main"), await other("same")]).toEqual(["refs/heads/main", "refs/heads/main", "not on it"]);
    await repository.git("checkout", "-q", "main");
    await repository.git("checkout", "-q", "same");
    expect([await other("v1"), await other("same")]).toEqual(["not on it", "refs/heads/main"]);
    await repository.commit({ "a.yml": "a: 2\n" });
    expect([await other("v1"), await other("same")]).toEqual(["not on it", "not on it"]);
    await repository.git("checkout", "-q", "v1");
    await repository.git("branch", "-D", "main");
    expect(await other("v1")).toBe("none");
  });

  test("with the name of a branch is not that branch, checked out or not", async () => {
    const repository = await create();
    const first = await repository.git("rev-parse", "HEAD");
    await repository.git("tag", "main");
    await repository.commit({ "a.yml": "a: 2\n" });
    expect(await otherTags(repository.root)).toEqual([{ name: "main", ref: "refs/tags/main" }]);
    expect(await onPickedBranch(repository.root, tag("main", "work"))).toBeUndefined();
    expect((await startingPoint(repository.root, "refs/tags/main")).commit).toBe(first);
  });
});

describe("a picked branch and the one checked out", () => {
  const ref = (name: string) => ({ name, ref: `refs/heads/${name}` });
  const copy = (name: string, on?: string) => ({ name, ref: `refs/remotes/${name}`, ...(on !== undefined ? { on } : {}) });

  const commits = async (folder: string, pick: { name: string; ref: string }) => (await aheadOn(folder, pick))?.commits;
  /** The branch it is compared with on the picked one, or that this isn't the picked one. */
  const other = async (folder: string, pick: Parameters<typeof onPickedBranch>[1]) => {
    const onPicked = await onPickedBranch(folder, pick);
    return onPicked ? (onPicked.cameFrom?.ref ?? "none") : "not on it";
  };

  test("its own commits are counted, and only those to the bundle's folder", async () => {
    const repository = await create({ "shop/a.yml": "a: 1\n", "other/a.yml": "a: 1\n" });
    const shared = await repository.git("rev-parse", "HEAD");
    await repository.git("checkout", "-qb", "work");
    await repository.commit({ "shop/a.yml": "a: 2\n" });
    await repository.commit({ "shop/a.yml": "a: 3\n" });
    await repository.commit({ "other/b.yml": "b: 1\n" });
    const work = await repository.git("rev-parse", "HEAD");
    await repository.git("checkout", "-q", "main");
    await repository.commit({ "shop/c.yml": "c: 1\n" });
    const there = (folder: string) => aheadOn(path.join(repository.root, folder), ref("work"));
    expect(await there("shop")).toEqual({ commits: 2, from: shared, to: work });
    expect([await commits(path.join(repository.root, "other"), ref("work")), await commits(repository.root, ref("work"))]).toEqual([1, 3]);
    // No branch checked out is no reason to say nothing.
    await repository.git("checkout", "-q", "--detach");
    expect([await there("shop"), await other(repository.root, ref("work"))]).toEqual([{ commits: 2, from: shared, to: work }, "not on it"]);
    // Merged here, it has nothing of its own left.
    await repository.git("checkout", "-q", "main");
    await repository.git("merge", "-q", "--no-edit", "work");
    expect(await there("shop")).toBeUndefined();
    await repository.git("checkout", "-q", "work");
    expect(await there("shop")).toBeUndefined();
  });

  test("one that is gone has none, and neither has one that shares no commit", async () => {
    const repository = await create();
    expect(await aheadOn(repository.root, ref("gone"))).toBeUndefined();
    await repository.git("checkout", "-q", "--orphan", "pages");
    await repository.commit({ "a.yml": "a: 2\n" });
    await repository.git("checkout", "-q", "main");
    expect(await aheadOn(repository.root, ref("pages"))).toBeUndefined();
  });

  test("on the picked branch, the one checked out before it takes its place, there and back", async () => {
    const repository = await create();
    for (const name of ["work", "third", "team/work"]) await repository.git("branch", name);
    const on = (branch: string) => repository.git("checkout", "-q", branch);
    expect(await other(repository.root, ref("work"))).toBe("not on it");
    await on("work");
    expect(await other(repository.root, ref("work"))).toBe("refs/heads/main");
    // A name that ends like it is another branch.
    expect(await other(repository.root, ref("team/work"))).toBe("not on it");
    await on("third");
    await on("work");
    expect(await other(repository.root, ref("work"))).toBe("refs/heads/third");
    // Deleted, moved past or never a branch: the one before that.
    await repository.git("branch", "-D", "third");
    expect(await other(repository.root, ref("work"))).toBe("refs/heads/main");
    await repository.git("checkout", "-q", "--detach");
    await on("work");
    await on("work");
    expect(await other(repository.root, ref("work"))).toBe("refs/heads/main");
    await repository.git("branch", "-m", "main", "trunk");
    expect(await other(repository.root, ref("work"))).toBe("none");
  });

  test("without a log of what was checked out, it is the branch the pick was made on, while that exists", async () => {
    const repository = await create();
    await repository.git("checkout", "-qb", "work");
    await repository.git("reflog", "expire", "--expire=now", "--all");
    expect(await other(repository.root, ref("work"))).toBe("none");
    expect(await other(repository.root, { ...ref("work"), on: "main" })).toBe("refs/heads/main");
    expect(await other(repository.root, { ...ref("work"), on: "gone" })).toBe("none");
    expect(await other(repository.root, { ...ref("work"), on: "work" })).toBe("none");
  });

  test("each worktree has its own", async () => {
    const repository = await create();
    for (const name of ["work", "side"]) await repository.git("branch", name);
    const tree = path.join(path.dirname(repository.root), `${path.basename(repository.root)}-side`);
    await repository.git("worktree", "add", "-q", tree, "side");
    await repository.git("checkout", "-q", "work");
    expect(await other(repository.root, ref("work"))).toBe("refs/heads/main");
    expect(await other(tree, ref("work"))).toBe("not on it");
    expect(await other(tree, ref("side"))).toBe("none");
  });

  test("its copy on the server is the same branch after a switch, but not when it was picked on that branch", async () => {
    const origin = await create({}, "origin");
    await origin.git("branch", "team/work");
    const clone = await origin.clone("me");
    const picked = copy("origin/team/work", "main");
    const isSame = async (pick = picked) => (await onPickedBranch(clone.root, pick)) !== undefined;
    expect(await isSame()).toBe(false);
    await clone.git("checkout", "-q", "team/work");
    expect([await isSame(), await isSame(copy("origin/team/work"))]).toEqual([true, true]);
    // Picked here, it shows what isn't pushed, and what a pull would bring.
    await origin.git("checkout", "-q", "team/work");
    await origin.commit({ "a.yml": "a: 2\n" });
    await clone.git("fetch", "-q");
    const pickedHere = copy("origin/team/work", "team/work");
    expect([await isSame(pickedHere), await commits(clone.root, pickedHere)]).toEqual([false, 1]);
    // Without a record of the branch it follows, the name says it.
    await clone.git("branch", "--unset-upstream");
    expect(await isSame()).toBe(true);
  });

  test("a branch that follows the one it was made from is not that one, and in a fork the other server's main is another branch", async () => {
    const origin = await create({}, "origin");
    await origin.git("branch", "develop");
    const clone = await origin.clone("me");
    await clone.git("checkout", "-qb", "mine", "--track", "origin/develop");
    expect(await other(clone.root, copy("origin/develop", "main"))).toBe("not on it");
    await clone.git("remote", "add", "upstream", origin.root);
    await clone.git("fetch", "-q", "upstream");
    await clone.git("checkout", "-q", "main");
    expect(await other(clone.root, copy("upstream/main", "mine"))).toBe("not on it");
    expect(await other(clone.root, copy("origin/main", "mine"))).toBe("refs/heads/mine");
  });
});

describe("a file as a commit has it", () => {
  test("from the bundle folder, whatever is on disk now, byte for byte", async () => {
    const bytes = Buffer.from([0, 255, 10, 13, 10, 0]);
    const repository = await create({ "bundles/etl/databricks.yml": "bundle: { name: é }\r\n", "shared/x.yml": "x: 1\n" });
    await writeFile(path.join(repository.root, "bundles", "etl", "data.bin"), bytes);
    await repository.commit();
    const commit = await repository.git("rev-parse", "HEAD");
    await repository.write({ "bundles/etl/databricks.yml": "changed\n", "shared/x.yml": null });
    const bundle = path.join(repository.root, "bundles", "etl");
    expect((await oldFile(bundle, commit, "databricks.yml"))?.toString("utf8")).toBe("bundle: { name: é }\r\n");
    expect((await oldFile(bundle, commit, "../../shared/x.yml"))?.toString("utf8")).toBe("x: 1\n");
    expect(await oldFile(bundle, commit, "data.bin")).toEqual(bytes);
  });

  test("nothing when it wasn't there, is a folder, or is outside the repository", async () => {
    const repository = await create({ "resources/b.yml": "b\n" });
    const commit = await repository.git("rev-parse", "HEAD");
    for (const file of ["new.yml", "resources", "../secret.yml", "resources/../../secret.yml"]) expect(await oldFile(repository.root, commit, file)).toBeUndefined();
  });

  const maybe = process.platform === "win32" ? test.skip : test;
  maybe("through a link inside the repository, and never through one that leads out", async () => {
    const repository = await create({ "real/b.yml": "b\n" });
    await symlink("real", path.join(repository.root, "linked"));
    await symlink("/etc", path.join(repository.root, "out"));
    await repository.commit();
    const commit = await repository.git("rev-parse", "HEAD");
    expect((await oldFile(repository.root, commit, "linked/b.yml"))?.toString("utf8")).toBe("b\n");
    expect(await oldFile(repository.root, commit, "out/hosts")).toBeUndefined();
  });
});

describe("the old files, written for the CLI to read", () => {
  const POINTS = "120000";
  /** A commit with entries Git itself would not make from a folder on disk. */
  const commitOfTree = async (repository: GitRepository, entries: Record<string, [mode: string, text: string]>) => {
    for (const [name, [mode, text]] of Object.entries(entries)) {
      const file = path.join(repository.root, ".git", "entry");
      await writeFile(file, text);
      await repository.git("update-index", "--add", "--cacheinfo", `${mode},${await repository.git("hash-object", "-w", file)},${name}`);
    }
    await repository.git("commit", "-qm", "tree");
    return repository.git("rev-parse", "HEAD");
  };
  const everything = async (root: string) => (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => !entry.isDirectory());
  const written = async (repository: GitRepository, commit: string, leftOut: string[] = [], batch?: number) => {
    const copies = await mkdtemp(path.join(folder, "copy-"));
    const copy = path.join(copies, "deep", "copy");
    await mkdir(copy, { recursive: true });
    const old = await readOldFiles(repository.root, commit, "", copies);
    await writeOldFiles(old, [...old.offLimits.keys(), ...leftOut], copy, batch);
    return { old, copy, copies };
  };

  test("are files and never links, and nothing is written outside the copy", async () => {
    const repository = await create({ "databricks.yml": 'include: ["*/*.yml", "*.yml"]\n', "real/x.yml": "x: 1\n" });
    const outside = await mkdtemp(path.join(folder, "outside-"));
    await writeFile(path.join(outside, "victim.yml"), "keep me\n");
    const commit = await commitOfTree(repository, {
      // Each step stays inside by its text alone. Where \`one\` leads, two steps up are outside.
      "a/b/c/keep.txt": ["100644", ""],
      one: [POINTS, "a/b/c"],
      two: [POINTS, "one/../../../../.."],
      three: [POINTS, outside],
      "four/x.yml": [POINTS, "../three/victim.yml"],
      five: [POINTS, "real"],
      "loop/self": [POINTS, "../loop"],
      "loop/a.yml": [POINTS, "self/self/b.yml"],
      "loop/b.yml": [POINTS, "a.yml"],
    });
    const { old, copy, copies } = await written(repository, commit, ["two/victim.yml", "three/victim.yml", "five/new.yml", "../escape.yml", "a/../../escape.yml"]);
    for (const entry of await everything(copies)) expect([entry.name, entry.isFile()]).toEqual([entry.name, true]);
    expect((await everything(copies)).filter(({ parentPath }) => !path.join(parentPath, "").startsWith(copy)).map(({ name }) => name)).toEqual(["old-index"]);
    expect(await readFile(path.join(outside, "victim.yml"), "utf8")).toBe("keep me\n");
    expect(await readFile(path.join(copy, "five", "x.yml"), "utf8")).toBe("x: 1\n");
    expect(await readFile(path.join(copy, "five", "new.yml"), "utf8")).toBe("");
    expect(Object.fromEntries(old.offLimits)).toEqual({
      two: "outsideRepository",
      three: "outsideRepository",
      "four/x.yml": "outsideRepository",
      "loop/a.yml": "brokenLink",
      "loop/b.yml": "brokenLink",
    });
  });

  test("large data nothing includes is not read, and what is read comes in parts", async () => {
    const data = JSON.stringify("x".repeat(2 * 1024 * 1024));
    const repository = await create({ "databricks.yml": 'include: ["resources/*.json"]\n', "data/a.json": data, "data/b.json": data, "resources/c.json": data, "small.json": "{}" });
    const { old, copy } = await written(repository, "HEAD", [], 100);
    expect(old.offLimits.size).toBe(0);
    const sizes = await Promise.all(["data/a.json", "data/b.json", "resources/c.json", "small.json", "a.yml"].map(async (name) => (await stat(path.join(copy, name))).size));
    expect(sizes).toEqual([0, 0, data.length, 2, 5]);
  });

  test("the attributes of a commit are read without its hooks, and the repository's index stays as it is", async () => {
    const repository = await create({ "databricks.yml": "a: 1\n", "b.yml": "b: 1\n", ".gitattributes": "b.yml filter=lfs\n" });
    const commit = await repository.git("rev-parse", "HEAD");
    await repository.commit({ ".gitattributes": "" });
    const started = path.join(repository.root, "started").replaceAll("\\", "/");
    await mkdir(path.join(repository.root, ".git", "hooks"), { recursive: true });
    await writeFile(path.join(repository.root, ".git", "hooks", "post-index-change"), `#!/bin/sh\ntouch "${started}"\n`, { mode: 0o755 });
    const index = await readFile(path.join(repository.root, ".git", "index"));
    const { old } = await written(repository, commit);
    expect(Object.fromEntries(old.offLimits)).toEqual({ "b.yml": "gitFilter" });
    expect(await readFile(path.join(repository.root, ".git", "index"))).toEqual(index);
    expect(await readdir(repository.root)).not.toContain("started");
  });
});

test("the files Git writes for a commit, a switch and a fetch, in a worktree too", async () => {
  const repository = await create();
  await repository.git("worktree", "add", "-q", "-b", "tree", "../tree");
  for (const root of [repository.root, path.join(path.dirname(repository.root), "tree")]) {
    const places = (await gitChangePlaces(root))!;
    const isThere = async (file: string) => (await stat(file).catch(() => undefined)) !== undefined;
    expect(await isThere(path.join(places.own, "HEAD"))).toBe(true);
    expect(await isThere(path.join(places.shared, "refs", "heads", "tree"))).toBe(true);
  }
  expect(await gitChangePlaces(await mkdtemp(path.join(folder, "plain-")))).toBeUndefined();
});

test("with no Git on PATH, the one VS Code runs is used, and none from anywhere else (#1334)", async () => {
  const repository = await create();
  const git = programOnPath("git", os.homedir())!;
  const pathBefore = process.env.PATH;
  process.env.PATH = path.join(folder, "nothing-here");
  try {
    await expect(repositoryRoot(repository.root)).rejects.toThrow("Git was not found on this computer.");
    configureGitLookup(async () => "git");
    await expect(repositoryRoot(repository.root)).rejects.toThrow("Git was not found on this computer.");
    configureGitLookup(async () => git);
    expect(await realpath(await repositoryRoot(repository.root))).toBe(await realpath(repository.root));
  } finally {
    process.env.PATH = pathBefore;
    configureGitLookup(async () => undefined);
  }
});
