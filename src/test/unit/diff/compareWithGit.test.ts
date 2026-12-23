import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type * as CliModule from "../../../databricksCli/validateDatabricksCli.js";
import type * as ValidateModule from "../../../bundle/validateBundle.js";

const mockFindCli = jest.fn<typeof CliModule.resolveCurrentDatabricksCli>();
const mockValidate = jest.fn<typeof ValidateModule.validateBundleWithDependencies>();
jest.mock("../../../databricksCli/validateDatabricksCli.js", () => ({
  ...jest.requireActual<typeof CliModule>("../../../databricksCli/validateDatabricksCli.js"),
  resolveCurrentDatabricksCli: mockFindCli,
}));
jest.mock("../../../bundle/validateBundle.js", () => ({
  ...jest.requireActual<typeof ValidateModule>("../../../bundle/validateBundle.js"),
  validateBundleWithDependencies: mockValidate,
}));

import { BundleDiffSchema } from "../../../bundle/diff/bundleDiff.js";
import { compareToDraw, compareWithGit, type CompareOptions } from "../../../bundle/diff/compareWithGit.js";
import { GitRepository, useEmptyGitSettings, type Files } from "../../gitRepository.js";
import { signedOutConfigIn } from "../../signedOutCli.js";

/** Real git, and a stand-in for the CLI. The same cases and more run on the real CLI in `bundleDiffGit.integration.test.ts`. */

// Each test starts git many times, which is slow on a busy Windows machine.
jest.setTimeout(60_000);

const environmentBefore = { ...process.env };
let folder: string;
let temp: string;
let made = 0;

beforeAll(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-diff-unit-")));
  temp = path.join(folder, "temp");
  await mkdir(temp);
  await writeFile(path.join(folder, "empty"), "");
  useEmptyGitSettings(path.join(folder, "empty"));
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  jest.spyOn(os, "tmpdir").mockReturnValue(temp);
  mockFindCli.mockResolvedValue({ ok: true, candidate: "databricks", versionOutput: "v1.33.0" });
  mockValidate.mockImplementation(async (root) => {
    try {
      return { ok: true, data: signedOutConfigIn(root), issues: [] };
    } catch (error) {
      return { ok: false, error: { error: "Bundle validation failed", bundleDir: root, bundleName: "t", details: `${path.join(root, "databricks.yml")}: ${String(error)}` } };
    }
  });
});

const jobs = (names: Record<string, string>) => `resources: ${JSON.stringify({ jobs: Object.fromEntries(Object.entries(names).map(([key, name]) => [key, { name }])) })}\n`;
const bundle = (names: Record<string, string>, more = "") => `include: ["resources/*.yml"]\n${more}targets: { dev: {}, prod: {} }\n${jobs(names)}`;
const BEFORE = { "databricks.yml": bundle({ a: "one" }), "resources/b.yml": jobs({ b: "two" }) };
const MINE = { "databricks.yml": bundle({ a: "mine" }) };

/** A repository with `before` on main, on a new branch with `after` on disk. */
async function branch(before: Files = BEFORE, after: Files = MINE): Promise<GitRepository> {
  const repository = await GitRepository.create(path.join(folder, String(made++)), before);
  await repository.git("checkout", "-qb", "feat");
  await repository.write(after);
  return repository;
}
async function compare({ root }: GitRepository, options: Partial<CompareOptions> = {}) {
  const diff = BundleDiffSchema.parse(await compareWithGit({ bundleRoot: root, ...options }));
  expect(await readdir(temp)).toEqual([]);
  return diff;
}
const names = (diff: Awaited<ReturnType<typeof compare>>) =>
  diff.status === "compared" ? diff.changes.map(({ change, resource, path: parts }) => [change, resource.key, ...parts].join(" ")) : diff.reason;

describe("a branch compared with where it started", () => {
  test("what is on disk, committed or not", async () => {
    const repository = await branch();
    const diff = await compare(repository);
    expect(diff).toMatchObject({ status: "compared", base: { branch: "main", commit: await repository.git("rev-parse", "main") }, targets: ["dev", "prod"], notAnalyzed: [] });
    expect(names(diff)).toEqual(["changed a name"]);
  });

  test("a chosen commit, and a chosen branch", async () => {
    const repository = await branch();
    await repository.commit();
    await repository.write({ "resources/c.yml": jobs({ c: "three" }) });
    expect(names(await compare(repository, { commit: "HEAD" }))).toEqual(["added c"]);
    await repository.git("branch", "other", "main");
    expect(await compare(repository, { branch: "other" })).toMatchObject({ base: { branch: "other" } });
  });

  test("the branch VS Code or git recorded, never the branch's own copy on the server", async () => {
    const origin = await GitRepository.create(path.join(folder, String(made++), "origin"), BEFORE);
    await origin.git("checkout", "-qb", "develop");
    await origin.commit({ "resources/d.yml": jobs({ d: "theirs" }) });
    await origin.git("checkout", "-q", "main");
    const mine = await origin.clone("me");
    await mine.git("checkout", "-qb", "feat", "origin/develop");
    await mine.commit(MINE);
    expect(await compare(mine)).toMatchObject({ base: { branch: "origin/develop" } });

    await mine.git("push", "-q", "origin", "feat");
    const again = await origin.clone("again");
    await again.git("checkout", "-q", "feat");
    expect(await compare(again)).toMatchObject({ base: { branch: "origin/main" } });
    await again.git("config", "branch.feat.vscode-merge-base", "origin/develop");
    expect(await compare(again)).toMatchObject({ base: { branch: "origin/develop" } });

    await mine.git("checkout", "-q", "develop");
    await mine.git("checkout", "-qb", "next");
    expect(await compare(mine)).toMatchObject({ base: { branch: "origin/develop" } });
  });

  test("on the only branch, what isn't committed yet, and no branch is named", async () => {
    const repository = await GitRepository.create(path.join(folder, String(made++)), BEFORE);
    await repository.git("branch", "-m", "main", "trunk");
    await repository.write({ "resources/c.yml": jobs({ c: "three" }) });
    const diff = await compare(repository);
    expect(names(diff)).toEqual(["added c"]);
    expect(diff).toMatchObject({ base: { commit: await repository.git("rev-parse", "HEAD") } });
    expect(diff).not.toHaveProperty("base.branch");
  });

  test("changed Python files, for a bundle that has some", async () => {
    const python = 'python: { resources: ["resources:load", "gone:load"] }\n';
    const repository = await branch({ "databricks.yml": bundle({}, python), "resources/__init__.py": "x = 1\n", "other.py": "" }, { "resources/__init__.py": "x = 2\n", "resources/new.py": "", "other.py": "x" });
    expect(await compare(repository)).toMatchObject({
      notAnalyzed: [
        { code: "pythonCode", changedFiles: ["resources/__init__.py", "resources/new.py"] },
        { code: "codeFiles", files: [{ file: "other.py", change: "changed" }] },
      ],
    });
  });
});

describe("code files, which aren't compared", () => {
  const codeIn = async (repository: GitRepository, options: Partial<CompareOptions> = {}) => {
    const diff = await compare(repository, options);
    return diff.status === "compared" ? diff.notAnalyzed.flatMap((entry) => (entry.code === "codeFiles" ? entry.files.map(({ file, change }) => `${change} ${file}`) : [])) : diff.reason;
  };

  test("changed, new, gone and moved, committed or not, but not ignored ones or a README", async () => {
    const repository = await branch({ ...BEFORE, "src/a.py": "1\n", "src/b.sql": "1\n", "src/c.py": "long enough to be found again\n", "src/same.py": "1\n", ".gitignore": "*.tmp.py\n" });
    await repository.commit({ "src/a.py": "2\n" });
    await repository.git("mv", "src/c.py", "src/d.py");
    await repository.git("rm", "-q", "src/b.sql");
    await repository.git("rm", "-q", "--cached", "src/same.py");
    await repository.write({ "src/new é.py": "1\n", "src/x.tmp.py": "1\n", "README.md": "1\n" });
    expect(await codeIn(repository)).toEqual(["changed src/a.py", "removed src/b.sql", "removed src/c.py", "added src/d.py", "added src/new é.py"]);
  });

  test("only the bundle's own folder", async () => {
    const repository = await branch({ "one/databricks.yml": bundle({ a: "one" }), "one/a.py": "1\n", "two/b.py": "1\n" }, { "one/a.py": "2\n", "two/b.py": "2\n" });
    expect(await codeIn(repository, { bundleRoot: path.join(repository.root, "one") })).toEqual(["changed a.py"]);
  });

  test("taken out of Git and written again: only when it isn't what it was", async () => {
    const repository = await branch({ ...BEFORE, "same.py": "1\n", "other.py": "1\n", "gone.py": "1\n", "mode.py": "1\n", "sub/same.py": "1\n" }, {});
    await repository.git("rm", "-q", "same.py", "other.py", "gone.py", "mode.py", "sub/same.py");
    await repository.write({ "same.py": "1\n", "other.py": "2\n", "mode.py": "1\n", "sub/same.py": "1\n" });
    await chmod(path.join(repository.root, "mode.py"), 0o755);
    expect(await codeIn(repository)).toEqual(["removed gone.py", ...(process.platform === "win32" ? [] : ["changed mode.py"]), "changed other.py"]);
  });

  test("a file stored through a filter counts once it is staged, and the filter's program is not started", async () => {
    const repository = await branch({ ...BEFORE, "a.py": "1\n", "b.py": "1\n", ".gitattributes": "*.py filter=mine\n" });
    // With "/" on Windows too: this goes through a shell and JavaScript, which both drop a "\".
    const started = path.join(repository.root, "started").replaceAll("\\", "/");
    for (const kind of ["clean", "smudge", "process"]) await repository.git("config", `filter.mine.${kind}`, `node -e "require('fs').writeFileSync('${started}', '')"`);
    await repository.git("config", "filter.mine.required", "true");
    await repository.write({ "a.py": "2\n" });
    expect(await codeIn(repository)).toEqual([]);
    expect(await readdir(repository.root)).not.toContain("started");
    await repository.git("-c", "filter.mine.clean=", "-c", "filter.mine.process=", "-c", "filter.mine.required=false", "add", "a.py");
    expect(await codeIn(repository)).toEqual(["changed a.py"]);
    expect(await readdir(repository.root)).not.toContain("started");
    // Git itself does start it, so the lines above can fail.
    await repository.write({ "a.py": "3\n" });
    await repository.gitMayStop("diff", "--name-only", "HEAD");
    expect(await readdir(repository.root)).toContain("started");
  });
});

describe("files git can't give both versions of", () => {
  test("ignored: left out of both, and named", async () => {
    const repository = await branch({ ...BEFORE, ".gitignore": "*.local.yml\n" }, { ...MINE, "resources/me.local.yml": jobs({ c: "three" }) });
    const diff = await compare(repository);
    expect(names(diff)).toEqual(["changed a name"]);
    expect(diff).toMatchObject({ notAnalyzed: [{ code: "file", file: "resources/me.local.yml", reason: "ignoredByGit" }] });
  });

  test("stored through a filter, or too large", async () => {
    const large = `# ${"x".repeat(17 * 1024 * 1024)}\n`;
    const repository = await branch({ ...BEFORE, "resources/big.yml": large, ".gitattributes": "resources/b.yml filter=lfs\n" });
    expect(await compare(repository)).toMatchObject({
      notAnalyzed: [{ file: "resources/b.yml", reason: "gitFilter" }, { file: "resources/big.yml", reason: "tooLarge" }],
    });
  });

  test("not on disk in a sparse checkout", async () => {
    const repository = await GitRepository.create(path.join(folder, String(made++)), {
      "etl/databricks.yml": `include: ["../shared/*.yml"]\ntargets: { dev: {} }\n${jobs({ a: "one" })}`,
      "shared/b.yml": jobs({ b: "two" }),
    });
    await repository.git("sparse-checkout", "set", "etl");
    const diff = await compare(repository, { bundleRoot: path.join(repository.root, "etl") });
    expect(diff).toMatchObject({ status: "compared", changes: [], notAnalyzed: [{ file: "shared/b.yml", reason: "notOnDisk" }] });
  });

  /** What was left out, and why. */
  const leftOut = (diff: Awaited<ReturnType<typeof compare>>) =>
    diff.status === "compared" ? diff.notAnalyzed.flatMap((entry) => (entry.code === "file" ? [`${entry.file}: ${entry.reason}`] : [])) : diff.reason;
  const POINTER = "version https://git-lfs.github.com/spec/v1\noid sha256:1\nsize 1\n";
  const FILTER = "resources/b.yml filter=lfs\n";

  test("a filter that only one version has", async () => {
    const [stored, plain] = [{ ...BEFORE, "resources/b.yml": POINTER, ".gitattributes": FILTER }, { ...BEFORE, ".gitattributes": "" }];
    for (const [before, after] of [[stored, plain], [plain, stored]] as const) {
      for (const isCommitted of [false, true]) {
        const repository = await branch(before, after);
        if (isCommitted) await repository.commit();
        const diff = await compare(repository);
        expect([names(diff), leftOut(diff)]).toEqual([[], ["resources/b.yml: gitFilter"]]);
      }
    }
  });

  /** On Windows a test can't always make a link, so the commit gets it straight from its text. */
  const link = async (repository: GitRepository, name: string, target: string) => {
    const file = path.join(repository.root, ".git", "link");
    await writeFile(file, target);
    const id = await repository.git("hash-object", "-w", file);
    await repository.git("update-index", "--add", "--cacheinfo", `120000,${id},${name}`);
    await repository.git("commit", "-qm", "link");
  };
  /** `before` and its links on main, and `after` on disk on a branch, where the links are gone. */
  const linked = async (before: Files, links: Record<string, string>, after: Files = {}) => {
    const repository = await GitRepository.create(path.join(folder, String(made++)), before);
    for (const [name, target] of Object.entries(links)) await link(repository, name, target);
    await repository.git("checkout", "-qb", "feat");
    await repository.write(after);
    return repository;
  };
  const HERE = { "databricks.yml": BEFORE["databricks.yml"] };

  test("a link to one that is stored through a filter, or to a folder with one", async () => {
    const stored = { ...HERE, "store/b.yml": POINTER, ".gitattributes": "store/b.yml filter=lfs\n" };
    const now = { "resources/b.yml": jobs({ b: "two" }) };
    for (const links of [{ "resources/b.yml": "../store/b.yml" }, { resources: "store" }] as Record<string, string>[]) {
      const diff = await compare(await linked(stored, links, now));
      expect([names(diff), leftOut(diff)]).toEqual([[], ["resources/b.yml: gitFilter"]]);
    }
  });

  test("a link out of the repository that is a folder now, or gone", async () => {
    for (const [after, expected] of [[{ "resources/b.yml": jobs({ b: "two" }) }, "resources/b.yml: outsideRepository"], [{}, "resources: outsideRepository"]] as const) {
      const diff = await compare(await linked(HERE, { resources: "../elsewhere" }, after));
      expect([names(diff), leftOut(diff)]).toEqual([[], [expected]]);
    }
    // One that no include goes through is nobody's business.
    expect(leftOut(await compare(await linked(HERE, { docs: "../elsewhere" })))).toEqual([]);
  });

  test("links that lead round in a circle, or to nothing", async () => {
    const diff = await compare(await linked(HERE, { "resources/a.yml": "b.yml", "resources/b.yml": "a.yml", "resources/c.yml": "gone.yml" }));
    expect([names(diff), leftOut(diff)]).toEqual([[], ["resources/a.yml: brokenLink", "resources/b.yml: brokenLink", "resources/c.yml: brokenLink"]]);
  });

  test("a link to a file of any kind, straight, through a folder or through another link, is read", async () => {
    const store = { ...HERE, "store/b.txt": jobs({ b: "two" }), "store/deep/c.yml": jobs({ c: "three" }) };
    const links = { "store/again.yml": "b.txt", "resources/b.yml": "../store/again.yml", more: "store/deep", "resources/c.yml": "../more/c.yml" };
    const diff = await compare(await linked(store, links, { "resources/b.yml": jobs({ b: "new" }), "resources/c.yml": jobs({ c: "three" }) }));
    expect([names(diff), leftOut(diff)]).toEqual([["changed b name"], []]);
  });

  test("databricks.yml itself: nothing to compare", async () => {
    expect(names(await compare(await branch({ ".gitignore": "databricks.yml\n" })))).toEqual({ code: "file", file: "databricks.yml", reason: "ignoredByGit" });
  });
});

describe("when there is nothing to compare, the reason", () => {
  test("no CLI, or one from before v1.26.0", async () => {
    const repository = await branch();
    mockFindCli.mockResolvedValue({ ok: false, problem: "not_installed" });
    expect(names(await compare(repository))).toEqual({ code: "noCli", message: expect.any(String) });
    mockFindCli.mockResolvedValue({ ok: true, candidate: "databricks", versionOutput: "v1.25.0" });
    expect(names(await compare(repository))).toEqual({ code: "cliTooOld", version: "v1.25.0", needed: "v1.26.0" });
    mockFindCli.mockResolvedValue({ ok: true, candidate: "databricks", versionOutput: "v0.0.0-dev+abc" });
    expect(names(await compare(repository))).toEqual(["changed a name"]);
  });

  test("run from a Git hook, which points git at another repository", async () => {
    const other = await GitRepository.create(path.join(folder, String(made++)), { "databricks.yml": bundle({ other: "x" }) });
    const state = async () => [await other.git("for-each-ref"), await other.git("symbolic-ref", "HEAD"), await other.git("config", "--local", "--list")];
    const before = await state();
    const hook = { GIT_DIR: path.join(other.root, ".git"), GIT_WORK_TREE: other.root, GIT_INDEX_FILE: path.join(other.root, ".git", "index"), GIT_PREFIX: "" };
    Object.assign(process.env, hook);
    try {
      expect(names(await compare(await branch()))).toEqual(["changed a name"]);
    } finally {
      for (const name of Object.keys(hook)) delete process.env[name];
    }
    expect(await state()).toEqual(before);
  });

  test("no git, no commits, no such branch, nothing in common", async () => {
    const plain = new GitRepository(path.join(folder, String(made++)));
    await plain.write(BEFORE);
    expect(names(await compare(plain))).toEqual({ code: "noGit", message: expect.any(String) });
    await plain.git("init", "-q");
    expect(names(await compare(plain))).toEqual({ code: "noCommits" });
    await plain.commit();
    const lastCommit = await plain.git("rev-parse", "HEAD");
    expect(names(await compare(plain, { branch: "nope" }))).toEqual({ code: "noBranch", branch: "nope", lastCommit });
    expect(names(await compare(plain, { commit: "--all" }))).toEqual({ code: "noBranch", branch: "--all", lastCommit });
    await plain.git("checkout", "-q", "--orphan", "alone");
    await plain.commit({}, "another first commit");
    expect(names(await compare(plain, { branch: "main" }))).toEqual({ code: "noCommonCommit", branch: "main", lastCommit: await plain.git("rev-parse", "HEAD") });
  });

  test("no bundle in one version", async () => {
    expect(names(await compare(await branch({ "README.md": "x" })))).toEqual({ code: "noBundle", version: "old" });
    expect(names(await compare(await branch(BEFORE, { "databricks.yml": null })))).toEqual({ code: "noBundle", version: "new" });
    // A program started in a folder that is gone fails as if it weren't installed.
    expect(names(await compare(new GitRepository(path.join(folder, "gone"))))).toEqual({ code: "noBundle", version: "new" });
  });

  test("YAML the CLI can't load, without the folder of our copy in its message", async () => {
    const broken = { "databricks.yml": "bundle: [\n" };
    const reason = names(await compare(await branch(broken)));
    expect(reason).toMatchObject({ code: "notLoaded", version: "old", message: expect.stringMatching(/^databricks\.yml: /) });
    expect(names(await compare(await branch(BEFORE, broken)))).toMatchObject({ code: "notLoaded", version: "new" });
  });

  test("with the commit of the old version, once there is one, so its line can still be opened", async () => {
    const broken = await branch({ "databricks.yml": "resources: [" }, MINE);
    const { diff, oldCommit } = await compareToDraw({ bundleRoot: broken.root });
    expect([diff.status, oldCommit]).toEqual(["cannotCompare", await broken.git("rev-parse", "main")]);
    expect(await compareToDraw({ bundleRoot: broken.root, branch: "nope" })).not.toHaveProperty("oldCommit");
  });

  test("the line of an error is given from the bundle folder, however the CLI writes the path", async () => {
    const failing = (written: (root: string) => string) =>
      mockValidate.mockImplementation(async (root) => ({
        ok: false,
        error: { error: "Bundle validation failed", bundleDir: root, bundleName: "t", diagnostics: [{ severity: "error", message: "bad", path: written(root), line: 4 }] },
      }));
    const repository = await branch();
    const linked = path.join(folder, `linked-${made++}`);
    await symlink(repository.root, linked, "junction");
    const place = async (bundleRoot: string) => {
      const { diff } = await compareToDraw({ bundleRoot });
      return diff.status === "cannotCompare" && diff.reason.code === "notLoaded" ? diff.reason.location?.file : diff;
    };
    failing((root) => path.join(root, "resources", "b.yml"));
    expect([await place(repository.root), await place(linked)]).toEqual(["resources/b.yml", "resources/b.yml"]);
    failing((root) => path.join(realpathSync(root), "resources", "b.yml"));
    expect(await place(linked)).toBe("resources/b.yml");
    failing(() => path.join("resources", "b.yml"));
    expect(await place(repository.root)).toBe("resources/b.yml");
    failing((root) => path.join(path.dirname(root), "shared.yml"));
    expect(await place(repository.root)).toBe("../shared.yml");
  });

  test("a preinit script, when files are included", async () => {
    const script = "experimental: { scripts: { preinit: echo hi } }\n";
    expect(names(await compare(await branch(BEFORE, { "databricks.yml": bundle({ a: "mine" }, script) })))).toEqual({ code: "preinitScript", version: "new" });
    const oneFile = `targets: { dev: {} }\n${jobs({ a: "one" })}`;
    expect(names(await compare(await branch({ "databricks.yml": oneFile }, { "databricks.yml": oneFile.replace("one", "two") + script })))).toEqual(["changed a name"]);
  });
});

test("an unexpected failure is not hidden, and leaves no copy behind", async () => {
  const { root } = await branch();
  mockValidate.mockRejectedValue(new Error("boom"));
  await expect(compareWithGit({ bundleRoot: root })).rejects.toThrow("boom");
  expect(await readdir(temp)).toEqual([]);
  expect(existsSync(path.join(root, "databricks.yml"))).toBe(true);
});
