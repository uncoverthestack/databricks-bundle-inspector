import { afterAll, describe, test, expect } from "@jest/globals";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MAX_BUNDLES_CHECKED_ON_OPEN,
  SKIPPED_FOLDERS_GLOB,
  isWorktreeCopy,
  selectBundleRoots,
  withoutWorktreeCopies,
} from "../../../bundle/bundleDiscovery.js";

describe("selectBundleRoots", () => {
  test("returns the folder of each bundle file, nested ones included", () => {
    expect(
      selectBundleRoots([
        "/repo/teams/sales/etl/databricks.yml",
        "/repo/databricks.yml",
        "/repo/teams/ops/databricks.yaml",
      ]),
    ).toEqual(["/repo", "/repo/teams/ops", "/repo/teams/sales/etl"]);
  });

  test("counts a folder with both databricks.yml and databricks.yaml once", () => {
    expect(
      selectBundleRoots(["/repo/app/databricks.yml", "/repo/app/databricks.yaml"]),
    ).toEqual(["/repo/app"]);
  });

  test("skips bundles inside installed or generated folders", () => {
    expect(
      selectBundleRoots([
        "/repo/node_modules/pkg/databricks.yml",
        "/repo/.venv/lib/site-packages/templates/databricks.yml",
        "/repo/venv/templates/databricks.yml",
        "/repo/app/.databricks/bundle/dev/databricks.yml",
        "/repo/.git/databricks.yml",
        "/repo/app/databricks.yml",
      ]),
    ).toEqual(["/repo/app"]);
  });

  test("keeps a folder whose name only starts like a skipped one", () => {
    expect(selectBundleRoots(["/repo/venv-tools/databricks.yml"])).toEqual([
      "/repo/venv-tools",
    ]);
  });

  test("keeps the bundles closest to the top when there are more than the limit", () => {
    const deep = Array.from({ length: 30 }, (_, i) => `/repo/deep/more/b${i}/databricks.yml`);
    const roots = selectBundleRoots([...deep, "/repo/top/databricks.yml", "/repo/databricks.yml"]);

    expect(roots).toHaveLength(MAX_BUNDLES_CHECKED_ON_OPEN);
    expect(roots.slice(0, 2)).toEqual(["/repo", "/repo/top"]);
  });

  test("returns nothing for no files or a zero limit", () => {
    expect(selectBundleRoots([])).toEqual([]);
    expect(selectBundleRoots(["/repo/databricks.yml"], 0)).toEqual([]);
  });

  describe("names above the folder that was searched don't count (#1353)", () => {
    const at = (...parts: string[]) => path.resolve("/work", ...parts);
    const found = [at("venv", "shop", "databricks.yml"), at("venv", "shop", "etl", "databricks.yml"), at("venv", "shop", "node_modules", "pkg", "databricks.yml")];

    test("a project below a folder named venv", () => {
      expect(selectBundleRoots(found, Infinity, { within: [at("venv", "shop")] })).toEqual([at("venv", "shop"), at("venv", "shop", "etl")]);
    });

    test("a venv inside the searched folder still does", () => {
      expect(selectBundleRoots(found, Infinity, { within: [at()] })).toEqual([]);
    });

    test("with folders inside each other, the closest one decides", () => {
      expect(selectBundleRoots(found, Infinity, { within: [at(), at("venv", "shop", "etl")] })).toEqual([at("venv", "shop", "etl")]);
    });

    test("a bundle in none of them is judged by its whole path, as without them", () => {
      expect(selectBundleRoots(found, Infinity, { within: [at("other"), at("venv", "shop-2")] })).toEqual([]);
      expect(selectBundleRoots([at("app", "databricks.yml")], Infinity, { within: [at("other")] })).toEqual([at("app")]);
    });
  });

  test("keeps skipped-folder bundles only when explicitly opted in (#608)", () => {
    const paths = [
      "/repo/node_modules/pkg/databricks.yml",
      "/repo/.venv/lib/databricks.yml",
      "/repo/app/databricks.yml",
    ];
    expect(selectBundleRoots(paths)).toEqual(["/repo/app"]);
    expect(selectBundleRoots(paths, Infinity, { includeSkipped: true })).toEqual([
      "/repo/app",
      "/repo/.venv/lib",
      "/repo/node_modules/pkg",
    ]);
    expect(
      selectBundleRoots(paths, Infinity, {
        explicitFilePaths: ["/repo/node_modules/pkg/databricks.yml", "/repo/node_modules/pkg/databricks.yaml"],
      }),
    ).toEqual(["/repo/app", "/repo/node_modules/pkg"]);
  });
});

describe("SKIPPED_FOLDERS_GLOB", () => {
  test("lists every skipped folder at any depth", () => {
    expect(SKIPPED_FOLDERS_GLOB).toBe("**/{node_modules,.git,.databricks,.venv,venv,site-packages,.tox,__pycache__}/**");
  });
});

describe("the same bundle in Git worktrees inside its repository (#1332)", () => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "dbi-worktrees-")));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const at = (...parts: string[]) => path.join(dir, ...parts);
  /** A folder whose `.git` is a file with this link in it, as Git writes one. */
  const linked = (folder: string, gitFolder: string) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, ".git"), `gitdir: ${gitFolder}\n`);
    return folder;
  };
  const folders = (...all: string[]) => {
    for (const folder of all) mkdirSync(folder, { recursive: true });
    return all;
  };
  const repo = at("repo");
  folders(at("repo", ".git", "worktrees", "a"), at("repo", "etl"));
  const worktree = linked(at("repo", ".worktrees", "a"), at("repo", ".git", "worktrees", "a"));
  const [copy, onlyThere] = folders(path.join(worktree, "etl"), path.join(worktree, "new")) as [string, string];
  const etl = at("repo", "etl");

  test("the copy is left out, a bundle only the worktree has is kept", () => {
    expect(withoutWorktreeCopies([etl, copy, onlyThere], [repo])).toEqual([etl, onlyThere]);
    // The bundle at the top of the repository, and a link written from the worktree's own folder.
    const relative = linked(at("repo", ".worktrees", "b"), "../../.git/worktrees/b");
    expect(withoutWorktreeCopies([repo, worktree, relative], [repo])).toEqual([repo]);
  });

  test("a worktree that was opened itself keeps its bundles, also next to its repository", () => {
    expect(withoutWorktreeCopies([copy], [worktree])).toEqual([copy]);
    expect(withoutWorktreeCopies([etl, copy], [repo, worktree])).toEqual([etl, copy]);
    expect(withoutWorktreeCopies([etl, copy], [repo, copy])).toEqual([etl, copy]);
  });

  test("kept when the repository's own copy wasn't found", () => {
    expect(withoutWorktreeCopies([copy], [repo])).toEqual([copy]);
  });

  test("one new bundle is told apart the same way, also when the folder was opened through a link", () => {
    expect(isWorktreeCopy(copy, [repo, etl], [repo])).toBe(true);
    expect(isWorktreeCopy(onlyThere, [repo, etl], [repo])).toBe(false);
    expect(isWorktreeCopy(copy, [repo], [repo])).toBe(false);
    expect(isWorktreeCopy(copy, [etl], [worktree])).toBe(false);
    expect(isWorktreeCopy(etl, [repo], [repo])).toBe(false);
    const link = at("link");
    // "junction" needs no special rights on Windows; elsewhere it is ignored.
    symlinkSync(repo, link, "junction");
    const throughLink = path.join(link, ".worktrees", "a", "etl");
    expect(isWorktreeCopy(throughLink, [path.join(link, "etl")], [link])).toBe(true);
    expect(withoutWorktreeCopies([path.join(link, "etl"), throughLink], [link])).toEqual([path.join(link, "etl")]);
  });

  test("a submodule, a repository inside another, and worktrees of a bare repository are no copies", () => {
    const submodule = linked(at("repo", "libs", "etl"), at("repo", ".git", "modules", "etl"));
    const [nested] = folders(at("repo", "nested")) as [string];
    folders(path.join(nested, ".git"));
    const bare = linked(at("bare", "main"), at("bare", "repo.git", "worktrees", "main"));
    const other = linked(at("bare", "feature"), at("bare", "repo.git", "worktrees", "feature"));
    const all = [repo, submodule, nested, bare, other];
    expect(withoutWorktreeCopies(all, [dir])).toEqual(all);
    writeFileSync(path.join(submodule, ".git"), "not a link");
    expect(withoutWorktreeCopies(all, [dir])).toEqual(all);
  });
});
