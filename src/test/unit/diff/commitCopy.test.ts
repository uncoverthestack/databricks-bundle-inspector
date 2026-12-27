import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { copyCommit, type CopyOptions } from "../../../bundle/diff/commitCopy.js";
import { commitFolder } from "../../../bundle/diff/compareWithGit.js";
import { GitRepository, useEmptyGitSettings } from "../../gitRepository.js";

/** What another branch has, written into a folder of ours to look at it from here (#1269), on real repositories. */

jest.setTimeout(60_000);

const environmentBefore = { ...process.env };
let folder: string;
let made = 0;
beforeAll(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-commit-copy-")));
  // Git tidies up in the background after a commit, which would look like a change made here.
  await writeFile(path.join(folder, "quiet"), "[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n");
  useEmptyGitSettings(path.join(folder, "quiet"));
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

const BUNDLE = "bundle: { name: shop }\n";
/** A repository on `main`, with these files only on `ahead`. */
async function withAhead(files: Record<string, string | null>, before: Record<string, string> = {}) {
  const repository = await GitRepository.create(path.join(folder, String(made++), "origin"), { "databricks.yml": BUNDLE, ...before });
  await repository.git("checkout", "-qb", "ahead");
  await repository.commit(files);
  await repository.git("checkout", "-q", "main");
  return repository;
}
async function copied(from: GitRepository, options?: CopyOptions, commit = "ahead") {
  const into = await mkdtemp(path.join(folder, "copy-"));
  const leftOut = await copyCommit(from.root, await from.git("rev-parse", commit), into, options);
  return { copy: new GitRepository(into), leftOut: Object.fromEntries(leftOut), names: (await filesIn(into)).filter((name) => !name.startsWith(".git/")) };
}
async function filesIn(root: string): Promise<string[]> {
  const found = await readdir(root, { recursive: true, withFileTypes: true });
  return found.filter((entry) => !entry.isDirectory()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort();
}
/** Every file with its text and when it was written. */
const everything = async (root: string) =>
  Promise.all((await filesIn(root)).map(async (name) => [name, (await readFile(path.join(root, name))).toString("base64"), (await stat(path.join(root, name))).mtimeMs]));

describe("a commit in a folder of ours", () => {
  test("has what the branch has, and nothing of the user's is written: not a file, not a branch, not a log", async () => {
    const mine = await withAhead({ "resources/a.yml": "a: 1\n", "src/a.py": "1\n", "gone.yml": null }, { "gone.yml": "x: 1\n", "src/b.py": "1\n" });
    await mine.write({ "src/b.py": "not committed\n", "new.yml": "mine: 1\n" });
    const before = await everything(mine.root);
    const { copy, leftOut, names } = await copied(mine, { codeOf: "" });
    expect(await everything(mine.root)).toEqual(before);
    expect([names, leftOut]).toEqual([["databricks.yml", "resources/a.yml", "src/a.py", "src/b.py"], {}]);
    expect(await readFile(path.join(copy.root, "src/b.py"), "utf8")).toBe("1\n");
    expect(await copy.git("status", "--porcelain")).toBe("");
    expect(await copy.git("rev-parse", "HEAD")).toBe(await mine.git("rev-parse", "ahead"));
  });

  test("without the code only the files a bundle is written in, and the others are not taken for removed", async () => {
    const mine = await withAhead({ "resources/a.yml": "a: 1\n", "src/a.py": "1\n", "conf/x.json": "{}", ".gitignore": "out/\n" });
    const { copy, names } = await copied(mine);
    expect(names).toEqual([".gitignore", "conf/x.json", "databricks.yml", "resources/a.yml"]);
    expect(await copy.git("status", "--porcelain")).toBe("");
    expect(await copy.git("diff", "--name-status", await mine.git("rev-parse", "main"))).toContain("A\tsrc/a.py");
  });

  test("too many files, or too large ones: the bundle's own come first, and the rest is still known to Git", async () => {
    const mine = await withAhead({ "a/x.py": "1\n", "shop/y.py": "1\n", "shop/data.bin": "x".repeat(1024 * 1024 + 1), "shop/long.py": "#".repeat(1024 * 1024 + 1), "shop/huge.yml": `a: ${"x".repeat(16 * 1024 * 1024)}\n` });
    const { copy, leftOut, names } = await copied(mine, { codeOf: "shop", mostCodeFiles: 2 });
    expect([names, leftOut]).toEqual([["databricks.yml", "shop/long.py", "shop/y.py"], { "shop/huge.yml": "tooLarge" }]);
    expect(await copy.git("status", "--porcelain")).toBe("");
  });

  test("nothing the user's settings name is started: no hook, and no program files are stored through", async () => {
    const mine = await withAhead({ "a.yml": "a: 1\n", ".gitattributes": "a.yml filter=mark\n" });
    const started = path.join(folder, "started");
    const hooks = path.join(folder, "hooks");
    await mkdir(hooks, { recursive: true });
    for (const hook of ["post-checkout", "post-index-change", "reference-transaction"]) await writeFile(path.join(hooks, hook), `#!/bin/sh\ntouch "${started}"\n`, { mode: 0o755 });
    const settings = path.join(folder, "settings");
    await writeFile(settings, `[core]\n\thooksPath = ${hooks.split(path.sep).join("/")}\n[filter "mark"]\n\tsmudge = touch started && cat\n\tclean = touch started && cat\n\trequired = true\n[hook "mark"]\n\tevent = post-index-change\n\tevent = reference-transaction\n\tcommand = touch '${started.split(path.sep).join("/")}'\n`);
    process.env.GIT_CONFIG_GLOBAL = settings;
    try {
      const { copy, names } = await copied(mine);
      expect(names).toEqual([".gitattributes", "a.yml", "databricks.yml"]);
      expect([existsSync(started), existsSync(path.join(copy.root, "started"))]).toEqual([false, false]);
    } finally {
      process.env.GIT_CONFIG_GLOBAL = path.join(folder, "quiet");
    }
  });

  test("a file that isn't in this clone is named, and never downloaded", async () => {
    const origin = await withAhead({ "resources/a.yml": "a: 1\n" });
    await origin.git("config", "uploadpack.allowFilter", "true");
    const me = await origin.clone("me", "--filter=blob:none");
    const { leftOut, names } = await copied(me, { codeOf: "" }, "origin/ahead");
    expect([names, leftOut]).toEqual([["databricks.yml"], { "resources/a.yml": "notDownloaded" }]);
  });

  test("a clone without all of the history knows where that ends", async () => {
    const origin = await withAhead({ "resources/a.yml": "a: 1\n" });
    await origin.commit({ "x.yml": "x: 1\n" });
    await origin.git("checkout", "-qB", "ahead");
    await origin.commit({ "y.yml": "y: 1\n" });
    const me = await origin.clone("me", "--depth=2", "-b", "ahead");
    const { copy } = await copied(me, {}, "HEAD");
    expect(await copy.git("merge-base", "HEAD", "HEAD~1")).toBe(await origin.git("rev-parse", "main"));
    expect(await copy.git("rev-list", "--count", "HEAD")).toBe("2");
  });

  test("from a worktree, with a submodule, a name with spaces and quotes, and in a repository with longer commit names", async () => {
    const mine = await withAhead({ "it's a \u00fc file.yml": "a: 1\n" });
    const tree = new GitRepository(path.join(path.dirname(mine.root), "tree"));
    await mine.git("worktree", "add", "-q", "-b", "tree", tree.root);
    expect((await copied(tree)).names).toEqual(["databricks.yml", "it's a \u00fc file.yml"]);

    await mine.git("checkout", "-q", "ahead");
    await mine.git("submodule", "add", "-q", mine.url, "libs/sub");
    await mine.commit();
    const { copy, names } = await copied(mine);
    expect(names).not.toContain("libs/sub/databricks.yml");
    expect(await copy.git("status", "--porcelain")).toBe("");

    const long = new GitRepository(path.join(folder, String(made++)));
    await mkdir(long.root);
    await long.git("init", "-q", "--object-format=sha256");
    await long.commit({ "databricks.yml": BUNDLE });
    expect((await copied(long, undefined, "HEAD")).names).toEqual(["databricks.yml"]);
  });
});

describe("a file Git ignores that `include` names", () => {
  const ofAhead = async (mine: GitRepository) => {
    const temp = await mkdtemp(path.join(folder, "temp-"));
    const { root } = await commitFolder(mine.root, await mine.git("rev-parse", "ahead"), temp);
    return (await filesIn(root)).filter((name) => !name.startsWith(".git/"));
  };
  const include = (...names: string[]) => `${BUNDLE}include: ${JSON.stringify(names)}\n`;

  test("stays there after a switch, so an empty one takes its place; one that is only not committed doesn't", async () => {
    const mine = await withAhead({ "databricks.yml": include("conf/local.yml", "new.yml", "../outside.yml", "*.gone.yml"), ".gitignore": "conf/\n" });
    await mine.write({ "conf/local.yml": "secret: 1\n", "new.yml": "a: 1\n", "../outside.yml": "a: 1\n" });
    expect(await ofAhead(mine)).toEqual([".gitignore", "conf/local.yml", "databricks.yml"]);
  });

  // Windows only makes links for an administrator.
  (process.platform === "win32" ? test.skip : test)("behind a link it goes where that leads, and never outside our folder", async () => {
    const mine = await withAhead({ "databricks.yml": include("inside/local.yml", "outside/local.yml", "nowhere/local.yml"), ".gitignore": "local.yml\n", "real/x.yml": "a: 1\n" });
    const outside = path.join(folder, `outside-${made++}`);
    await mkdir(outside);
    await mine.git("checkout", "-q", "ahead");
    await symlink("real", path.join(mine.root, "inside"));
    await symlink(outside, path.join(mine.root, "outside"));
    await symlink("gone", path.join(mine.root, "nowhere"));
    await mine.commit();
    await mine.git("checkout", "-q", "main");
    await mine.write({ "inside/local.yml": "a: 1\n", "outside/local.yml": "a: 1\n", "nowhere/local.yml": "a: 1\n" });
    expect(await ofAhead(mine)).toEqual([".gitignore", "databricks.yml", "inside", "nowhere", "outside", "real/local.yml", "real/x.yml"]);
    expect(await readdir(outside)).toEqual([]);
  });
});
