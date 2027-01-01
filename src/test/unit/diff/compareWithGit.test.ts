import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { execFileSync } from "node:child_process";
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

  test("the bundle's own files that are new or gone, and not the ones that only changed", async () => {
    const repository = await branch(BEFORE, { ...MINE, "resources/c.yml": jobs({ c: "three" }), "notes.yml": "a: 1\n" });
    await rm(path.join(repository.root, "resources", "b.yml"));
    expect(await compare(repository)).toMatchObject({ bundleFiles: [{ file: "resources/b.yml", change: "removed" }, { file: "resources/c.yml", change: "added" }] });
    expect(await compare(await branch())).not.toHaveProperty("bundleFiles");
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

describe("the files the resources name", () => {
  const app = (folderOfApp: string, more = "") => `resources: { apps: { web: { name: web, source_code_path: ${folderOfApp} } } }\n${more}targets: { dev: {} }\n`;
  const notebook = (file: string) => `resources: { jobs: { a: { tasks: [{ task_key: t, notebook_task: { notebook_path: ${file} } }] } } }\ntargets: { dev: {} }\n`;
  const filesIn = async (repository: GitRepository, options: Partial<CompareOptions> = {}) => {
    const diff = await compare(repository, options);
    if (diff.status !== "compared") throw new Error(JSON.stringify(diff.reason));
    const counted = (files: typeof diff.files) => files.map(({ file, change, lines }) => `${change} ${file}${lines ? ` +${lines.added} -${lines.removed}` : ""}`);
    return {
      files: counted(diff.files),
      uses: diff.changes.flatMap(({ content }) => content ?? []),
      others: counted(diff.notAnalyzed.flatMap((entry) => (entry.code === "codeFiles" ? entry.files : []))),
      leftOut: diff.notAnalyzed.flatMap((entry) => (entry.code === "file" ? [`${entry.file}: ${entry.reason}`] : [])),
      text: JSON.stringify(diff),
    };
  };

  test("with the lines that came and went, and never what is in them", async () => {
    const repository = await branch(
      { "databricks.yml": app("./web"), "web/a.js": "one\ntwo\nthree\n", "web/gone.js": "1\n2\n", "web/logo.png": "\0\x01", "web/kept.js": "1\n", "web/again.js": "1\n", "lib/x.py": "1\n", ".gitattributes": "*.big filter=lfs\n", "web/w.big": "pointer\n" },
      { "web/a.js": "one\nTOPSECRET\nthree\nfour\n", "web/gone.js": null, "web/logo.png": "\0\x02", "web/new é.js": "1\n2\n3", "web/empty.js": "", "web/new.png": "\0", "lib/x.py": "2\n" },
    );
    // Out of Git's index and still on disk, where Git alone would count every line as gone.
    await repository.git("rm", "-q", "--cached", "web/again.js");
    await repository.write({ "web/again.js": "2\n" });
    const { files, uses, others, text } = await filesIn(repository);
    expect(files).toEqual(["changed web/a.js +2 -1", "changed web/again.js", "added web/empty.js +0 -0", "removed web/gone.js +0 -2", "changed web/logo.png", "added web/new.png", "added web/new é.js +3 -0"].sort((a, b) => (a.split(" ")[1]! < b.split(" ")[1]! ? -1 : 1)));
    expect(others).toEqual(["changed lib/x.py +1 -1"]);
    expect(uses).toHaveLength(1);
    expect(text).not.toContain("TOPSECRET");
  });

  test("a file above the size limit is named without being counted", async () => {
    const large = (first: string) => `${first}\n${"x\n".repeat(600_000)}`;
    const repository = await branch({ "databricks.yml": app("./web"), "web/old.txt": large("a") }, { "web/old.txt": large("b"), "web/new.txt": large("c") });
    expect((await filesIn(repository)).files).toEqual(["added web/new.txt", "changed web/old.txt"]);
  });

  test("beside the bundle's folder, only when a resource names it", async () => {
    const repository = await branch({ "one/databricks.yml": notebook("../shared/n.py"), "shared/n.py": "1\n", "shared/other.py": "1\n" }, { "shared/n.py": "2\n", "shared/other.py": "2\n" });
    const { files, uses, others } = await filesIn(repository, { bundleRoot: path.join(repository.root, "one") });
    expect([files, uses, others]).toEqual([["changed ../shared/n.py +1 -1"], [{ named: "../shared/n.py", files: ["../shared/n.py"] }], []]);
  });

  test("beside the bundle's folder, also what sync.paths uploads from there (#1475)", async () => {
    const code = (text: string): Files => Object.fromEntries(["a/one/own.py", "a/shared/util.py", "a/shared/notes.md", "a/shared2/x.py", "common/y.py"].map((file) => [file, text]));
    const others = async (sync: string, more = "", files: Files = {}) => {
      const text = `${sync && `sync: ${sync}\n`}include: ["resources/*.yml"]\nvariables: { dir: { default: ../shared } }\ntargets: { dev: {}, prod: { ${more} } }\n${jobs({ a: "one" })}`;
      const repository = await branch({ "a/one/databricks.yml": text, ...files, ...code("1\n") }, code("2\n"));
      return (await filesIn(repository, { bundleRoot: path.join(repository.root, "a/one") })).others.map((line) => line.split(" ")[1]!).sort();
    };
    const own = "own.py";
    expect(await others("")).toEqual([own]);
    expect(await others("{ paths: [., ../shared] }")).toEqual(["../shared/util.py", own]);
    expect(await others("{ paths: [., ../shared/util.py] }")).toEqual(["../shared/util.py", own]);
    expect(await others("{ paths: [..] }")).toEqual(["../shared/util.py", "../shared2/x.py", own]);
    expect(await others("{ paths: [., ../../common] }")).toEqual(["../../common/y.py", own]);
    // In one target only, in an included file, where it counts from that file, and by a variable.
    expect(await others("", "sync: { paths: [../shared] }")).toEqual(["../shared/util.py", own]);
    expect(await others("", "", { "a/one/resources/sync.yml": "sync: { paths: [.., ../../shared] }\n" })).toEqual(["../shared/util.py", own]);
    expect(await others('{ paths: [., "${var.dir}"] }')).toEqual(["../shared/util.py", own]);
    // A target that is new, or has another name now, uploads it too.
    const renamed = { "a/one/databricks.yml": `targets: { stage: { sync: { paths: [., ../shared] } } }\n${jobs({ a: "one" })}` };
    const repository = await branch({ "a/one/databricks.yml": `targets: { dev: {} }\n${jobs({ a: "one" })}`, ...code("1\n") }, { ...renamed, ...code("2\n") });
    expect((await filesIn(repository, { bundleRoot: path.join(repository.root, "a/one") })).others.map((line) => line.split(" ")[1]!).sort()).toEqual(["../shared/util.py", own]);
    // What sync.exclude leaves out beside the bundle, unless a target uploads it all the same.
    const paths = "paths: [., ../shared, ../../common]";
    for (const [exclude, expected] of [
      ["../shared/**", ["../../common/y.py"]],
      ["../shared", ["../../common/y.py"]],
      ["../../common/*.py", ["../shared/util.py"]],
      // Counted from the bundle's own folder.
      ["util.py", ["../../common/y.py", "../shared/util.py"]],
      ["**/*.py", ["../../common/y.py", "../shared/util.py"]],
      // The CLI puts the way to the bundle's folder before the `!` too, so this brings nothing back.
      ['../shared/**", "!../shared/util.py', ["../../common/y.py"]],
      // Not known.
      ["../${var.dir}/**", ["../../common/y.py", "../shared/util.py"]],
    ] as const) {
      const all = await others(`{ ${paths}, exclude: ["${exclude}"] }`);
      expect([exclude, all.filter((file) => file !== own)]).toEqual([exclude, expected]);
    }
    expect(await others(`{ ${paths} }`, 'sync: { exclude: ["../shared/**"] }')).toContain("../shared/util.py");
    expect(await others("", 'sync: { paths: [., ../shared], exclude: ["../shared/**"] }')).toEqual([own]);
    expect(await others("", "", { "a/one/resources/sync.yml": 'sync: { paths: [.., ../../shared], exclude: ["../../shared/*.py"] }\n' })).toEqual([own]);
  });

  test("a new name for the same file, counted as Git has it on disk", async () => {
    const repository = await branch({ "databricks.yml": notebook("./a.py"), "a.py": "1\n", "[b].py": "1\n" }, { "a.py": "1\n2\n" });
    await repository.git("mv", "[b].py", "c.py");
    // A name with a pattern's signs is that file alone.
    const { files, others } = await filesIn(repository);
    expect([files, others]).toEqual([["changed a.py +1 -0"], ["removed [b].py +0 -1", "added c.py +1 -0"]]);
  });

  test("what a deploy leaves out, by the rules on disk", async () => {
    const repository = await branch(
      { "databricks.yml": app("./web", 'sync: { exclude: ["web/tests/**"] }\n'), ".gitignore": "*.log.js\n", "web/a.js": "1\n", "web/tests/t.js": "1\n" },
      { "web/a.js": "2\n", "web/tests/t.js": "2\n" },
    );
    await repository.write({ "web/x.log.js": "1\n" });
    await repository.git("add", "-f", "web/x.log.js");
    expect((await filesIn(repository)).uses).toEqual([
      { named: "web/", files: ["web/a.js", "web/tests/t.js", "web/x.log.js"], notUploaded: [{ file: "web/tests/t.js", by: "syncExclude" }, { file: "web/x.log.js", by: "gitignore" }] },
    ]);
  });

  test("the rules of a target come after the bundle's own", async () => {
    const text = app("./web").replace("dev: {}", 'dev: { sync: { exclude: ["web/a.js"] } }, prod: {}');
    const repository = await branch({ "databricks.yml": text, "web/a.js": "1\n" }, { "web/a.js": "2\n" });
    const diff = await compare(repository);
    expect(diff.status === "compared" && diff.changes.map(({ targets, content }) => [targets, content?.notUploaded])).toEqual([[["dev"], [{ file: "web/a.js", by: "syncExclude" }]], [["prod"], undefined]]);
  });

  // Making a link needs a right on Windows that a test may not have.
  (process.platform === "win32" ? test.skip : test)("a link that leaves the repository is never followed, one inside it is", async () => {
    const outside = path.join(folder, `outside${made++}`);
    await mkdir(outside);
    await writeFile(path.join(outside, "n.py"), "TOPSECRET\n");
    const tasks = ["real.py", "inside.py", "outside.py", "folder/n.py", "nowhere.py"].map((file, index) => `{ task_key: t${index}, notebook_task: { notebook_path: ./${file} } }`);
    const repository = await branch({ "databricks.yml": `resources: { jobs: { a: { tasks: [${tasks.join(", ")}] } } }\ntargets: { dev: {} }\n`, "real.py": "1\n" }, { "real.py": "2\n" });
    await symlink("real.py", path.join(repository.root, "inside.py"));
    await symlink(path.join(outside, "n.py"), path.join(repository.root, "outside.py"));
    await symlink(outside, path.join(repository.root, "folder"));
    await symlink("missing.py", path.join(repository.root, "nowhere.py"));
    for (const isCommitted of [false, true]) {
      if (isCommitted) await repository.commit();
      const { files, uses, leftOut, text } = await filesIn(repository);
      expect(files).toEqual(["changed real.py +1 -1"]);
      expect(uses).toEqual([{ named: "real.py", files: ["real.py"] }, { named: "inside.py", files: ["real.py"], notUploaded: [{ file: "real.py", by: "link" }] }]);
      expect(leftOut).toEqual(["outside.py: outsideRepository", "folder: outsideRepository", "nowhere.py: brokenLink"]);
      expect(text).not.toContain("TOPSECRET");
    }
  });

  (process.platform === "win32" ? test.skip : test)("a pipe in the folder of an app doesn't stop the comparison", async () => {
    const repository = await branch({ "databricks.yml": app("./web"), "web/a.js": "1\n" }, { "web/a.js": "2\n" });
    execFileSync("mkfifo", [path.join(repository.root, "web", "pipe")]);
    expect((await filesIn(repository)).files.filter((file) => !file.includes("pipe"))).toEqual(["changed web/a.js +1 -1"]);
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

  test("a bundle that doesn't load now is said to, whichever file is left out", async () => {
    const of = async (repository: GitRepository, bundleRoot = repository.root) => {
      const { diff, brokenNow } = await compareToDraw({ bundleRoot });
      return [names(diff), brokenNow?.code];
    };
    const broken = "resources: [\n";
    const ignored = { code: "file", file: "databricks.yml", reason: "ignoredByGit" };
    const notLoaded = expect.objectContaining({ code: "notLoaded", version: "new" });
    // databricks.yml itself, which has no old version.
    expect(await of(await branch({ ".gitignore": "databricks.yml\n" }, { "databricks.yml": broken }))).toEqual([ignored, "notLoaded"]);
    expect(await of(await branch({ ".gitignore": "databricks.yml\n" }))).toEqual([ignored, undefined]);
    // A file whose old version is too large to read. Without it the bundle would load.
    const large = `# ${"x".repeat(17 * 1024 * 1024)}\n`;
    expect(await of(await branch({ ...BEFORE, "resources/big.yml": large }, { "resources/big.yml": broken }))).toEqual([notLoaded, undefined]);
    // What a filter stores isn't what the bundle has.
    const filtered = { "databricks.yml": POINTER, ".gitattributes": "databricks.yml filter=lfs\n" };
    expect(await of(await branch(BEFORE, filtered))).toEqual([{ code: "file", file: "databricks.yml", reason: "gitFilter" }, undefined]);
    // One file is only not in this checkout, and another one is broken.
    const sparse = await GitRepository.create(path.join(folder, String(made++)), { "etl/databricks.yml": BEFORE["databricks.yml"].replace("resources/*", "../shared/*"), "shared/b.yml": BEFORE["resources/b.yml"] });
    await sparse.git("sparse-checkout", "set", "etl");
    const etl = path.join(sparse.root, "etl");
    expect(await of(sparse, etl)).toEqual([[], undefined]);
    await sparse.write({ "shared/c.yml": broken });
    expect(await of(sparse, etl)).toEqual([notLoaded, undefined]);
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

  describe("a bundle that wasn't in its folder before (#1261)", () => {
    const named = (name: string, more = "") => `bundle: { name: ${JSON.stringify(name)} }\n${more}${jobs({ a: "one" })}`;
    const moved = async (before: Files, after: Files, now = "teams/etl") => {
      const { root } = await branch(before, after);
      return names(await compare(new GitRepository(path.join(root, now))));
    };
    const isNew = { code: "noBundle", version: "old" };
    const from = (...movedFrom: string[]) => ({ ...isNew, movedFrom });

    test.each<[string, Files, Files, object]>([
      ["moved, with the same name", { "etl/databricks.yml": named("shop") }, { "etl/databricks.yml": null, "teams/etl/databricks.yml": named("shop") }, from("etl/databricks.yml")],
      ["moved down from the top", { "databricks.yaml": named("shop") }, { "databricks.yaml": null, "teams/etl/databricks.yml": named("shop") }, from("databricks.yaml")],
      ["several moved: only the one with its name", { "etl/databricks.yml": named("shop"), "ml/databricks.yml": named("models") }, { "etl/databricks.yml": null, "ml/databricks.yml": null, "teams/etl/databricks.yml": named("shop"), "teams/ml/databricks.yml": named("models") }, from("etl/databricks.yml")],
      ["the old name is a variable, so it isn't known", { "etl/databricks.yml": named("${var.name}") }, { "etl/databricks.yml": null, "teams/etl/databricks.yml": named("shop") }, from("etl/databricks.yml")],
      ["the old file can't be read as YAML", { "etl/databricks.yml": "bundle: [" }, { "etl/databricks.yml": null, "teams/etl/databricks.yml": named("shop") }, from("etl/databricks.yml")],
      ["another name, but its own deploy folder", { "etl/databricks.yml": named("old", "workspace: { root_path: /Workspace/shop }\n") }, { "etl/databricks.yml": null, "teams/etl/databricks.yml": named("shop") }, from("etl/databricks.yml")],
      ["moved, and it doesn't load now", { "etl/databricks.yml": named("shop") }, { "etl/databricks.yml": null, "teams/etl/databricks.yml": "bundle: [" }, from("etl/databricks.yml")],
      ["new, and another bundle is gone", { "etl/databricks.yml": named("old") }, { "etl/databricks.yml": null, "teams/etl/databricks.yml": named("shop") }, isNew],
      ["new, beside one that is still there", { "etl/databricks.yml": named("shop") }, { "teams/etl/databricks.yml": named("shop") }, isNew],
      ["new, beside one whose file only got the other ending", { "etl/databricks.yml": named("shop") }, { "etl/databricks.yml": null, "etl/databricks.yaml": named("shop"), "teams/etl/databricks.yml": named("shop") }, isNew],
      ["new, and an installed copy is gone", { "node_modules/x/databricks.yml": named("shop") }, { "node_modules/x/databricks.yml": null, "teams/etl/databricks.yml": named("shop") }, isNew],
    ])("%s", async (_, before, after, expected) => {
      expect(await moved(before, after)).toEqual(expected);
    });

    test("a bundle that a sparse checkout leaves out isn't gone", async () => {
      const repository = await branch({ "etl/databricks.yml": named("shop"), "teams/README.md": "x" }, {});
      await repository.git("sparse-checkout", "set", "teams");
      await repository.write({ "teams/etl/databricks.yml": named("shop") });
      expect(names(await compare(new GitRepository(path.join(repository.root, "teams/etl"))))).toEqual(isNew);
    });
  });

  test("YAML the CLI can't load, without the folder of our copy in its message", async () => {
    const broken = { "databricks.yml": "bundle: [\n" };
    const reason = names(await compare(await branch(broken)));
    expect(reason).toMatchObject({ code: "notLoaded", version: "old", message: expect.stringMatching(/^databricks\.yml: /) });
    expect(names(await compare(await branch(BEFORE, broken)))).toMatchObject({ code: "notLoaded", version: "new" });
  });

  test("the new version's own error is said too when the old one is what stopped the comparison (#1472)", async () => {
    const [good, broken] = [{ "databricks.yml": bundle({ a: "one" }) }, { "databricks.yml": "bundle: [\n" }];
    const inEtl = (files: Files): Files => Object.fromEntries(Object.entries(files).map(([name, text]) => [`etl/${name}`, text]));
    const of = async (before: Files, after: Files) => {
      const { diff, brokenNow } = await compareToDraw({ bundleRoot: (await branch(before, after)).root });
      const reason = names(diff);
      return ["code" in reason && reason.code, brokenNow?.version, brokenNow?.message.split(":")[0]];
    };
    const error = ["new", "databricks.yml"];
    expect(await of({ "README.md": "x" }, broken)).toEqual(["noBundle", ...error]);
    expect(await of(inEtl(good), { "etl/databricks.yml": null, ...broken })).toEqual(["noBundle", ...error]);
    expect(await of({ "databricks.yml": "resources: [\n" }, broken)).toEqual(["notLoaded", ...error]);
    expect(await of({ "README.md": "x" }, good)).toEqual(["noBundle", undefined, undefined]);
    expect(await of({ "databricks.yml": "resources: [\n" }, good)).toEqual(["notLoaded", undefined, undefined]);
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

  test("no folder of this machine is in the message, also not for a file beside the bundle's folder", async () => {
    const files = { "etl/databricks.yml": bundle({ a: "one" }), "shared/jobs.yml": jobs({ b: "two" }) };
    const repository = await branch(files, { "etl/databricks.yml": bundle({ a: "mine" }) });
    const linked = path.join(folder, `linked-${made++}`);
    await symlink(repository.root, linked, "junction");
    const load = mockValidate.getMockImplementation()!;
    const failing = (isBroken: (root: string) => boolean, written: (root: string) => string) =>
      mockValidate.mockImplementation(async (root, ...more) => {
        const message = [["etl", "a.yml"], ["shared", "jobs.yml"]].map((file) => `no job in ${path.join(written(path.dirname(root)), ...file)}`).join(", ");
        return isBroken(root) ? { ok: false, error: { error: "Bundle validation failed", bundleDir: root, bundleName: "t", diagnostics: [{ severity: "error", message }] } } : load(root, ...more);
      });
    const message = `no job in a.yml, no job in ${path.join("..", "shared", "jobs.yml")}`;
    for (const top of [repository.root, linked]) {
      const bundleRoot = path.join(top, "etl");
      for (const written of [(root: string) => root, realpathSync]) {
        failing((root) => root === bundleRoot, written);
        expect(names((await compareToDraw({ bundleRoot })).diff)).toEqual({ code: "notLoaded", version: "new", message });
        failing((root) => root !== bundleRoot, written);
        expect(names((await compareToDraw({ bundleRoot })).diff)).toEqual({ code: "notLoaded", version: "old", message });
      }
    }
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
