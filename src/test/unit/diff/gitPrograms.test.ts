import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, cp, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { copyCommit } from "../../../bundle/diff/commitCopy.js";
import {
  aheadOn,
  branchStart,
  bundleFilesOnDisk,
  changedFiles,
  gitChangePlaces,
  GitError,
  hasUnignored,
  ignoredByGit,
  lineCounts,
  noPrograms,
  oldFile,
  onPickedBranch,
  otherBranches, otherTags,
  readOldFiles,
  repositoryRoot,
  startingPoint,
  trackedOffLimits,
  untrackedOffLimits,
} from "../../../bundle/diff/gitVersions.js";
import { GitRepository, useEmptyGitSettings } from "../../gitRepository.js";

/** Comparing reads a repository and starts none of the programs its settings name. */

jest.setTimeout(60_000);

const environmentBefore = { ...process.env };
let folder: string;
let made = 0;
/** Hooks can be written in the settings since Git 2.54. */
let hasHooksInSettings = false;
beforeAll(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-git-programs-")));
  await writeFile(path.join(folder, "empty"), "");
  useEmptyGitSettings(path.join(folder, "empty"));
  const [major = 0, minor = 0] = (await new GitRepository(folder).git("--version")).match(/\d+/g)!.map(Number);
  hasHooksInSettings = major > 2 || (major === 2 && minor >= 54);
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** With "/" on Windows too: Git's settings and the shell both drop a "\". */
const slashes = (file: string) => file.replaceAll("\\", "/");

/** Gives the last commit a signature, as Git stores one. */
async function sign(repository: GitRepository): Promise<void> {
  const signed = path.join(path.dirname(repository.root), "signed");
  const [head, ...message] = (await repository.git("cat-file", "commit", "HEAD")).split("\n\n");
  await writeFile(signed, `${head}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\n${message.join("\n\n")}\n`);
  await repository.git("update-ref", "-m", "commit: signed", "HEAD", await repository.git("hash-object", "-t", "commit", "-w", "--no-filters", slashes(signed)));
}

/** A repository on the branch `feat` with work of its own, made once: each test gets a copy. */
let original: Promise<string> | undefined;
async function makeOriginal(): Promise<string> {
  const place = path.join(folder, "original");
  const library = await GitRepository.create(path.join(place, "library"), { "a.py": "1\n", "b.sql": "1\n", ".gitattributes": "*.py filter=own\n" });
  const repository = await GitRepository.create(path.join(place, "me"), { "databricks.yml": "a: 1\n", "a.py": "1\n", "same.py": "1\n", ".gitattributes": "*.py filter=mine diff=mine\n" });
  await repository.git("submodule", "add", "-q", library.url, "sub");
  await repository.commit();
  // The server's copy known here is behind, so whose commits are on the local main is asked too.
  await repository.git("remote", "add", "origin", repository.url);
  await repository.git("update-ref", "refs/remotes/origin/main", "main");
  await repository.git("branch", "-q", "--set-upstream-to=origin/main", "main");
  await repository.commit({ "b.py": "1\n" });
  await sign(repository);
  await repository.git("branch", "other");
  await repository.git("tag", "-a", "v1", "-m", "v1");
  await repository.git("checkout", "-qb", "feat");
  await repository.commit({ "databricks.yml": "a: 2\n" });
  await sign(repository);
  return place;
}

/** A copy of that repository, and a program that only leaves a mark. */
async function prepare() {
  const place = path.join(folder, String(made++));
  await cp(await (original ??= makeOriginal()), place, { recursive: true });
  const repository = new GitRepository(path.join(place, "me"));

  const mark = path.join(place, "started");
  const program = slashes(path.join(place, "program"));
  await writeFile(program, `#!/bin/sh\ntouch "${slashes(mark)}"\n`, { mode: 0o755 });
  const edit = async () => {
    // As long as before: for another length, some versions of Git know enough without looking inside.
    await repository.write({ "a.py": "2\n", "sub/a.py": "2\n" });
    // Written again with the same text: Git looks inside, and notes in its index that nothing changed.
    await utimes(path.join(repository.root, "same.py"), new Date(), new Date(Date.UTC(2020, 0, ++made)));
  };
  await edit();
  return { repository, program, edit, hasStarted: () => existsSync(mark) };
}

/** Everything that is asked from Git to compare, and to look at another branch. */
async function askEverything({ root }: GitRepository): Promise<void> {
  const temp = await mkdtemp(path.join(folder, "temp-"));
  const { commit } = await startingPoint(root);
  if (commit === undefined) throw new Error("There is nothing to compare with");
  await branchStart(root);
  const [other] = await otherBranches(root);
  await aheadOn(root, other!);
  await onPickedBranch(root, other!);
  await otherTags(root);
  await onPickedBranch(root, { name: "v1", ref: "refs/tags/v1" });
  await gitChangePlaces(root);
  await oldFile(root, commit, "databricks.yml");
  await readOldFiles(root, commit, "", temp);
  const tracked = await trackedOffLimits(root);
  await untrackedOffLimits(root, await bundleFilesOnDisk(root), tracked);
  await ignoredByGit(root, ["a.py"]);
  await hasUnignored(root, ["a.py"]);
  await lineCounts(root, commit, await changedFiles(root, commit));
  await copyCommit(root, commit, await mkdtemp(path.join(folder, "copy-")), { codeOf: "" });
}

type Settings = (repository: GitRepository, program: string) => Promise<unknown>;
const hookInSettings: Settings = async (repository, program) => {
  await repository.git("config", "hook.my hook.event", "post-index-change");
  await repository.git("config", "hook.my hook.command", program);
  await repository.git("config", "hook.my hook.enabled", "true");
};

describe("a program the repository's settings name is not started", () => {
  const cases: [string, Settings, control: string[]][] = [
    ["to check signatures", async (repository, program) => {
      await repository.git("config", "log.showSignature", "true");
      await repository.git("config", "gpg.program", program);
    }, ["reflog", "show", "--format=%H", "HEAD"]],
    ["to find changed files", (repository, program) => repository.git("config", "core.fsmonitor", program), ["diff", "HEAD"]],
    ["to store files through", (repository, program) => repository.git("config", "filter.mine.clean", program), ["diff", "HEAD"]],
    ["to store a submodule's files through", (repository, program) => repository.git("-C", "sub", "config", "filter.own.clean", program), ["diff", "HEAD"]],
    ["to store the files of a submodule in a submodule through", async (repository, program) => {
      await repository.git("-C", "sub", "submodule", "add", "-q", pathToFileURL(path.join(repository.root, "..", "library")).href, "inner");
      await repository.git("-C", "sub", "commit", "-qam", "next");
      await repository.git("commit", "-qm", "the next one", "sub");
      // Where the branch starts too, so the submodule doesn't already count as changed.
      await repository.git("branch", "-f", "main");
      await repository.git("update-ref", "refs/remotes/origin/main", "HEAD");
      await repository.git("-C", "sub/inner", "config", "filter.own.clean", program);
      await repository.write({ "sub/inner/a.py": "2\n" });
    }, ["diff", "HEAD"]],
    ["to store a submodule's files through, with settings that ask to look inside", async (repository, program) => {
      await repository.git("-C", "sub", "config", "filter.own.clean", program);
      await repository.git("config", "submodule.sub.ignore", "none");
      await repository.git("config", "diff.ignoreSubmodules", "none");
    }, ["diff", "HEAD"]],
    ["to show a file as text", (repository, program) => repository.git("config", "diff.mine.textconv", program), ["diff", "HEAD"]],
    ["to compare one kind of file", (repository, program) => repository.git("config", "diff.mine.command", program), ["diff", "HEAD"]],
    ["to compare files", (repository, program) => repository.git("config", "diff.external", program), ["diff", "HEAD"]],
    ["as a hook", async (repository, program) => {
      await mkdir(path.join(repository.root, ".git", "hooks"), { recursive: true });
      await writeFile(path.join(repository.root, ".git", "hooks", "post-index-change"), `#!/bin/sh\n"${program}"\n`, { mode: 0o755 });
    }, ["diff", "HEAD"]],
    ["as a hook in another folder", async (repository, program) => {
      await repository.write({ "hooks/post-index-change": `#!/bin/sh\n"${program}"\n` });
      await repository.git("update-index", "--add", "--chmod=+x", "hooks/post-index-change");
      await repository.git("checkout-index", "-f", "hooks/post-index-change");
      await repository.git("config", "core.hooksPath", "hooks");
    }, ["diff", "HEAD"]],
  ];
  test.each(cases)("%s", async (_, set, control) => {
    const { repository, program, edit, hasStarted } = await prepare();
    await set(repository, program);
    await edit();
    await askEverything(repository);
    expect(hasStarted()).toBe(false);
    // Git itself does start it, so the line above can fail.
    await edit();
    await repository.gitMayStop(...control);
    expect(hasStarted()).toBe(true);
  });

  test("as a hook written in the settings", async () => {
    const { repository, program, edit, hasStarted } = await prepare();
    await hookInSettings(repository, program);
    await edit();
    await askEverything(repository);
    expect(hasStarted()).toBe(false);
    await edit();
    await repository.gitMayStop("diff", "HEAD");
    expect(hasStarted()).toBe(hasHooksInSettings);
  });

  test.each([
    ["with a sign that ends the name of an option", Buffer.from("a=b")],
    ["that isn't text", Buffer.from([0x63, 0x61, 0x66, 0xe9])],
  ])("under a name %s: nothing is compared, and it is said", async (_, name) => {
    const { repository, program, edit, hasStarted } = await prepare();
    await appendFile(path.join(repository.root, ".git", "config"), Buffer.concat([Buffer.from('[filter "'), name, Buffer.from(`"]\n\tclean = ${program}\n`)]));
    await writeFile(path.join(repository.root, ".gitattributes"), Buffer.concat([Buffer.from("*.py filter="), name, Buffer.from("\n")]));
    await edit();
    await expect(askEverything(repository)).rejects.toThrow(/^Comparing starts none of the programs in Git's settings, and this one can't be switched off: filter\./);
    await expect(changedFiles(repository.root, "HEAD")).rejects.toThrow(GitError);
    expect(hasStarted()).toBe(false);
    await repository.gitMayStop("diff", "HEAD");
    expect(hasStarted()).toBe(true);
  });
});

test("a program called git that came with the repository is not run", async () => {
  const { repository, program, hasStarted } = await prepare();
  const { root } = repository;
  const before = process.env.PATH;
  // Windows looks in the folder it runs in by itself, other systems when PATH says so.
  if (process.platform === "win32") await copyFile(path.join(process.env.SystemRoot!, "System32", "whoami.exe"), path.join(root, "git.exe"));
  else {
    await copyFile(program, path.join(root, "git"));
    process.env.PATH = `.:${before}`;
  }
  try {
    expect(await repositoryRoot(root)).toBe(root);
    expect(hasStarted()).toBe(false);
    // Run by its name, it is the one that starts, so the lines above can fail. In a process of its own: a
    // variable can keep Windows from looking there, and it counts as it was when the process started.
    const { NoDefaultCurrentDirectoryInExePath: _, ...env } = process.env;
    const byName = 'process.stdout.write(String(require("child_process").spawnSync("git", ["--version"]).stdout))';
    expect(spawnSync(process.execPath, ["-e", byName], { cwd: root, env, encoding: "utf8" })).toMatchObject({ status: 0, stdout: expect.not.stringContaining("git version") });
  } finally {
    process.env.PATH = before;
  }
});

test("the names in the settings, each switched off once, and what isn't a program left alone", async () => {
  const { root } = await GitRepository.create(path.join(folder, String(made++)), {});
  expect(await noPrograms(root)).toEqual([]);
  await appendFile(
    path.join(root, ".git", "config"),
    '[Filter "Big.Name x"]\n\tCLEAN = one\n\tclean = two\n\trequired = true\n\tother = x\n[filter]\n\tclean = x\n[hook]\n\tjobs = 2\n[hook "a.b"]\n\tevent = pre-commit\n\tevent = pre-push\n\tcommand = x\n[hook "off"]\n\tenabled = false\n',
  );
  expect(await noPrograms(root)).toEqual(["-c", "filter.Big.Name x.clean=", "-c", "filter.Big.Name x.required=false", "-c", "hook.a.b.enabled=false"]);
  await appendFile(path.join(root, ".git", "config"), "[broken\n");
  await expect(noPrograms(root)).rejects.toThrow(GitError);
});

describe("a submodule", () => {
  /** With no edits yet. */
  const withSubmodule = async () => {
    const { repository } = await prepare();
    await repository.git("-C", "sub", "checkout", "-q", "a.py");
    return { repository, changes: async () => (await changedFiles(repository.root, "HEAD")).filter(({ file }) => file.startsWith("sub")) };
  };
  const CHANGED = [{ file: "sub", change: "changed" }];

  test("counts when it is on another commit or has edits, and so does one inside it", async () => {
    const { repository, changes } = await withSubmodule();
    await repository.write({ "sub/new.sql": "1\n" });
    expect(await changes()).toEqual([]);
    await repository.write({ "sub/b.sql": "2\n" });
    expect(await changes()).toEqual(CHANGED);
    await repository.git("-C", "sub", "checkout", "-q", "b.sql");

    await repository.git("-C", "sub", "submodule", "add", "-q", pathToFileURL(path.join(repository.root, "..", "library")).href, "inner");
    await repository.git("-C", "sub", "commit", "-qm", "next");
    expect(await changes()).toEqual(CHANGED);
    await repository.git("commit", "-qm", "the next one", "sub");
    expect(await changes()).toEqual([]);
    await repository.write({ "sub/inner/b.sql": "2\n" });
    expect(await changes()).toEqual(CHANGED);
  });

  test("a file in it stored through a filter counts once it is staged", async () => {
    const { repository, changes } = await withSubmodule();
    // What is on disk is never what Git has, as with Git LFS.
    await repository.write({ "sub/a.py": "2\n" });
    expect(await changes()).toEqual([]);
    await repository.git("-C", "sub", "add", "a.py");
    expect(await changes()).toEqual(CHANGED);
  });

  test("one that isn't checked out has no edits, and one Git can't read is named", async () => {
    const { repository, changes } = await withSubmodule();
    await repository.write({ "b.py": "2\n" });
    await rm(path.join(repository.root, "sub"), { recursive: true });
    await mkdir(path.join(repository.root, "sub"));
    expect(await changes()).toEqual([]);
    await mkdir(path.join(repository.root, "sub", ".git"));
    await expect(changes()).rejects.toThrow(/sub[\\/]\.git/);
  });
});
