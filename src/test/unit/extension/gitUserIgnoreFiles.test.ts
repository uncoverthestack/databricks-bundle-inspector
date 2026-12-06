import { describe, test, expect, beforeEach, afterEach } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import {
  createSyncExclusion,
  excludesFileSetting,
  ignoreFileLabel,
  useGitUserDirs,
  type GitUserDirs,
} from "../../../bundle/syncRules.js";

// Expected values match `databricks bundle sync --dry-run` on CLI v1.28.0 (#747): a file in
// the global git ignore file is skipped with or without a git repository, one in
// `.git/info/exclude` only inside one, and `sync.include` brings both back.

let scratch: string;
let dirs: GitUserDirs;

function write(file: string, text: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
  return file;
}

/** A bundle folder with a few files under `src/`, not in a git repository. */
function bundleAt(root: string): string {
  for (const name of ["keep.py", "global_skip.py", "info_skip.py", "global_back.py"]) {
    write(path.join(root, "src", name), "print(1)\n");
  }
  return root;
}

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "bdi-git-user-"));
  dirs = { home: path.join(scratch, "home") };
  mkdirSync(dirs.home, { recursive: true });
  useGitUserDirs(dirs);
});

afterEach(() => {
  // Back to the empty home every unit test gets (src/test/setup.ts).
  const empty = path.join(scratch, "empty-home");
  useGitUserDirs({ home: empty, xdgConfigHome: path.join(empty, ".config") });
  rmSync(scratch, { recursive: true, force: true });
});

describe("the global git ignore file", () => {
  test("skips its files outside a git repository, from ~/.config/git/ignore by default", () => {
    const bundle = bundleAt(path.join(scratch, "nogit"));
    const ignoreFile = write(path.join(dirs.home, ".config", "git", "ignore"), "global_skip.py\nglobal_back.py\n");
    const exclusionOf = createSyncExclusion(bundle, { include: ["src/global_back.py"] });

    expect(exclusionOf(path.join(bundle, "src", "keep.py"))).toBeUndefined();
    expect(exclusionOf(path.join(bundle, "src", "global_skip.py"))).toEqual({
      rule: "gitignore",
      gitignoreFile: ignoreFile,
      source: "global",
    });
    expect(exclusionOf(path.join(bundle, "src", "global_back.py"))).toBeUndefined();
  });

  test("is read from $XDG_CONFIG_HOME when it is set", () => {
    const bundle = bundleAt(path.join(scratch, "nogit"));
    dirs.xdgConfigHome = path.join(scratch, "xdg");
    write(path.join(dirs.home, ".config", "git", "ignore"), "keep.py\n");
    write(path.join(dirs.xdgConfigHome, "git", "ignore"), "global_skip.py\n");
    const exclusionOf = createSyncExclusion(bundle);

    expect(exclusionOf(path.join(bundle, "src", "keep.py"))).toBeUndefined();
    expect(exclusionOf(path.join(bundle, "src", "global_skip.py"))?.rule).toBe("gitignore");
  });

  test("follows core.excludesfile, with ~/ expanded and the repository's config last", () => {
    const repo = path.join(scratch, "repo");
    const bundle = bundleAt(repo);
    mkdirSync(path.join(repo, ".git"));
    write(path.join(dirs.home, ".config", "git", "ignore"), "keep.py\n");
    write(path.join(dirs.home, ".gitconfig"), "[core]\n\texcludesFile = ~/my-ignore\n");
    write(path.join(dirs.home, "my-ignore"), "global_skip.py\n");

    expect(createSyncExclusion(bundle)(path.join(bundle, "src", "keep.py"))).toBeUndefined();
    expect(createSyncExclusion(bundle)(path.join(bundle, "src", "global_skip.py"))).toMatchObject({
      gitignoreFile: path.join(dirs.home, "my-ignore"),
      source: "global",
    });

    const repoIgnore = write(path.join(scratch, "repo-ignore"), "info_skip.py\n");
    write(path.join(repo, ".git", "config"), `[core]\n\texcludesfile = "${repoIgnore.split(path.sep).join("/")}"\n`);
    const exclusionOf = createSyncExclusion(bundle);
    expect(exclusionOf(path.join(bundle, "src", "global_skip.py"))).toBeUndefined();
    expect(exclusionOf(path.join(bundle, "src", "info_skip.py"))?.rule).toBe("gitignore");
  });

  test("is matched from the repository root, so a pattern with a folder names it from there", () => {
    const repo = path.join(scratch, "repo");
    mkdirSync(path.join(repo, ".git"), { recursive: true });
    const bundle = bundleAt(path.join(repo, "bundle"));
    write(path.join(dirs.home, ".config", "git", "ignore"), "/bundle/src/global_skip.py\n/src/keep.py\n");
    const exclusionOf = createSyncExclusion(bundle);

    expect(exclusionOf(path.join(bundle, "src", "global_skip.py"))?.rule).toBe("gitignore");
    expect(exclusionOf(path.join(bundle, "src", "keep.py"))).toBeUndefined();
  });

  test("skips folders it names, and sync.exclude still wins", () => {
    const bundle = bundleAt(path.join(scratch, "nogit"));
    write(path.join(bundle, "scratch", "notes.py"), "print(1)\n");
    write(path.join(dirs.home, ".config", "git", "ignore"), "scratch/\n");
    const exclusionOf = createSyncExclusion(bundle, { exclude: ["src/keep.py"], include: ["src/keep.py"] });

    expect(exclusionOf(path.join(bundle, "scratch"), true)?.rule).toBe("gitignore");
    expect(exclusionOf(path.join(bundle, "scratch", "notes.py"))?.rule).toBe("gitignore");
    expect(exclusionOf(path.join(bundle, "src", "keep.py"))).toEqual({ rule: "sync_exclude", pattern: "src/keep.py" });
  });

  test("a committed .gitignore that matches too is the one named", () => {
    const bundle = bundleAt(path.join(scratch, "nogit"));
    write(path.join(dirs.home, ".config", "git", "ignore"), "global_skip.py\n");
    const committed = write(path.join(bundle, "src", ".gitignore"), "global_skip.py\n");

    expect(createSyncExclusion(bundle)(path.join(bundle, "src", "global_skip.py"))).toEqual({
      rule: "gitignore",
      gitignoreFile: committed,
    });
  });
});

describe(".git/info/exclude", () => {
  test("skips its files inside a git repository only", () => {
    const repo = path.join(scratch, "repo");
    const bundle = bundleAt(repo);
    const exclude = write(path.join(repo, ".git", "info", "exclude"), "# comment\ninfo_skip.py\n");

    expect(createSyncExclusion(bundle)(path.join(bundle, "src", "info_skip.py"))).toEqual({
      rule: "gitignore",
      gitignoreFile: exclude,
      source: "info_exclude",
    });
    expect(createSyncExclusion(bundle, { include: ["src/info_skip.py"] })(path.join(bundle, "src", "info_skip.py")))
      .toBeUndefined();

    // The same file outside a repository: a `.git` that is a plain folder name elsewhere.
    const other = bundleAt(path.join(scratch, "nogit"));
    write(path.join(other, "git", "info", "exclude"), "info_skip.py\n");
    expect(createSyncExclusion(other)(path.join(other, "src", "info_skip.py"))).toBeUndefined();
  });

  test("of a git worktree is read from the main repository's git folder", () => {
    const main = path.join(scratch, "main");
    const exclude = write(path.join(main, ".git", "info", "exclude"), "info_skip.py\n");
    const linkedGitDir = path.join(main, ".git", "worktrees", "wt");
    write(path.join(linkedGitDir, "commondir"), "../..\n");
    const worktree = bundleAt(path.join(scratch, "wt"));
    write(path.join(worktree, ".git"), `gitdir: ${linkedGitDir}\n`);

    expect(createSyncExclusion(worktree)(path.join(worktree, "src", "info_skip.py"))).toMatchObject({
      gitignoreFile: exclude,
      source: "info_exclude",
    });
  });
});

describe("excludesFileSetting", () => {
  const home = path.join(tmpdir(), "home-for-setting");
  const elsewhere = path.join(tmpdir(), "elsewhere", "ignore").split(path.sep).join("/");

  test("reads core.excludesfile in any case, the last one winning", () => {
    expect(excludesFileSetting("[Core]\n  ExcludesFile = ~/one\n[core]\nexcludesfile=~/two\n", home))
      .toBe(path.join(home, "two"));
  });

  test("drops quotes and trailing comments", () => {
    expect(excludesFileSetting(`[core]\n\texcludesfile = "${elsewhere}" # mine\n`, home)).toBe(elsewhere);
  });

  test("ignores a core subsection even when it follows a plain core section", () => {
    expect(excludesFileSetting('[core]\nexcludesfile = ~/keep\n[core "custom"]\nexcludesfile = ~/ignore\n', home))
      .toBe(path.join(home, "keep"));
  });

  test("keeps comment characters in a quoted path and ignores the trailing comment", () => {
    const filename = path.join(home, "ignore #local ; copy");
    expect(excludesFileSetting(`[core]\nexcludesfile = "${filename}" # shared comment\n`, home)).toBe(filename);
  });

  test("ignores other sections and relative paths", () => {
    expect(excludesFileSetting('[remote "origin"]\n\texcludesfile = ~/no\n[user]\n\tname = x\n', home)).toBeUndefined();
    expect(excludesFileSetting("[core]\n\texcludesfile = relative/ignore\n", home)).toBeUndefined();
  });
});

describe("the finding", () => {
  // From the Databricks CLI's own output for the structural preview; see the fixture's README.
  const fixture = path.resolve(__dirname, "../../fixtures/git-user-ignore");

  async function findings() {
    const bundle = JSON.parse(readFileSync(path.join(fixture, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, fixture));
    return buildInspectorIssues(graph, bundle, [], fixture)
      .filter((issue) => issue.kind === "excluded_from_sync")
      .map((issue) => ({ at: issue.yamlPath, title: issue.title, fixHint: issue.fixHint }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }

  test("names the global file from the home folder and says it is on this computer", async () => {
    write(path.join(dirs.home, ".config", "git", "ignore"), "global_skip.py\nglobal_back.py\ndlt/\n");
    const note = "That file isn't committed, so a deploy from another computer may upload it.";

    expect(await findings()).toEqual([
      {
        at: "resources.pipelines.p.libraries[0].glob.include",
        title: 'Add "src/dlt/**" to sync.include: ~/.config/git/ignore on this computer stops every file in "./src/dlt/**" from being deployed, so the pipeline may find no source files at run time.',
        fixHint: `Add the files to sync.include in databricks.yml, or remove the rule that matches them from ~/.config/git/ignore. ${note}`,
      },
      {
        at: "tasks.global_skip.spark_python_task.python_file",
        title: 'Add "./src/global_skip.py" to sync.include: ~/.config/git/ignore on this computer stops it from being deployed, so it may be missing at run time.',
        fixHint: `Add the file to sync.include in databricks.yml, or remove the rule that matches it from ~/.config/git/ignore. ${note}`,
      },
    ]);
  });

  test("gives nothing without a global git ignore file", async () => {
    expect(await findings()).toEqual([]);
  });

  test("labels .git/info/exclude from the bundle root", () => {
    const repo = path.join(scratch, "repo");
    const exclude = path.join(repo, ".git", "info", "exclude");
    expect(ignoreFileLabel({ gitignoreFile: exclude, source: "info_exclude" }, path.join(repo, "bundle")))
      .toBe("../.git/info/exclude");
  });

  test("strips unquoted inline comments even without a space before # or ;", () => {
    expect(excludesFileSetting(`[core]\n  excludesfile = ~/.git_ignore#comment\n`, dirs.home))
      .toBe(path.join(dirs.home, ".git_ignore"));
    expect(excludesFileSetting(`[core]\n  excludesfile = ~/.git_ignore;comment\n`, dirs.home))
      .toBe(path.join(dirs.home, ".git_ignore"));
  });
});
