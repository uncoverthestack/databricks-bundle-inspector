import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { branchStart, headLog, oldFile, otherBranches } from "../../../bundle/diff/gitVersions.js";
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

  test("on the server's first branch, or the only one here, its copy on the server is the start", async () => {
    const origin = await create({}, "origin");
    await origin.git("branch", "-m", "main", "trunk");
    await origin.git("branch", "develop");
    const clone = await origin.clone("me");
    expect(await startOf(clone)).toEqual({ with: "origin/trunk", leftIt: false, others: ["develop"] });
    const single = await origin.clone("single", "--single-branch", "--branch", "develop");
    expect(await startOf(single)).toEqual({ with: "origin/develop", leftIt: false, others: [] });
  });

  test("a folder outside Git, and a repository with no commits, name none", async () => {
    const plain = await mkdtemp(path.join(folder, "plain-"));
    expect(await branchStart(plain)).toEqual({ leftIt: false, others: [] });
    await new GitRepository(plain).git("init", "-q");
    expect(await branchStart(plain)).toEqual({ leftIt: false, others: [] });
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

test("Git's log of what was checked out grows with a commit and a switch, in a worktree too", async () => {
  const repository = await create();
  const worktree = new GitRepository(path.join(path.dirname(repository.root), "wt"));
  await repository.git("worktree", "add", "-q", "-b", "wt", worktree.root);
  for (const { root, git } of [repository, worktree].map((each) => ({ root: each.root, git: each.git.bind(each) }))) {
    const file = (await headLog(root))!;
    const lines = async () => (await readFile(file, "utf8")).trim().split("\n").length;
    const before = await lines();
    await git("commit", "-qm", "x", "--allow-empty");
    await git("checkout", "-qb", `other-${path.basename(root)}`);
    expect(await lines()).toBe(before + 2);
  }
  expect(await headLog(await mkdtemp(path.join(folder, "plain-")))).toBeUndefined();
});
