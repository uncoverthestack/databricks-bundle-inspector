import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverBundles, displayPath, repositoryPath } from "../../../cli/discover.js";
import { runCli } from "../../../cli/main.js";

let dir: string;
const bundle = (...parts: string[]) => {
  const folder = path.join(dir, ...parts.slice(0, -1));
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, parts.at(-1)!), "bundle:\n  name: x\n");
};
const rel = (roots: string[]) => roots.map((root) => displayPath(root, dir));

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "dbi-cli-discover-"));
  bundle("databricks.yml");
  bundle("jobs", "nightly", "databricks.yaml");
  bundle("jobs", "both", "databricks.yml");
  bundle("jobs", "both", "databricks.yaml");
  bundle("node_modules", "pkg", "databricks.yml");
  bundle(".venv", "lib", "databricks.yml");
  bundle("deep", ".databricks", "bundle", "databricks.yml");
  writeFileSync(path.join(dir, "notes.txt"), "x");
  try {
    // A link back up the tree: following it would loop. Windows may refuse links without rights.
    symlinkSync(dir, path.join(dir, "jobs", "loop"), "dir");
  } catch {
    // Without the link the other cases still hold.
  }
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("finding bundles (#348)", () => {
  test("every bundle folder below, closest first, skipping installed and generated folders and links", () => {
    const found = discoverBundles(["."], dir);
    expect(found.ok).toBe(true);
    expect(rel((found as { roots: string[] }).roots)).toEqual([".", "jobs/both", "jobs/nightly"]);
  });

  test("a bundle file or a folder given directly", () => {
    const found = discoverBundles([path.join("jobs", "nightly", "databricks.yaml"), path.join("jobs", "both")], dir);
    expect(rel((found as { roots: string[] }).roots)).toEqual(["jobs/both", "jobs/nightly"]);
  });

  describe("a file as GitHub looks it up for a note on its line", () => {
    const at = (...parts: string[]) => path.join(dir, "run", ...parts);
    const git = (...parts: string[]) => mkdirSync(at(...parts, ".git"), { recursive: true });
    beforeAll(() => {
      git("repo");
      git("workspace", "main");
      mkdirSync(at("repo", "libs", "sub"), { recursive: true });
      writeFileSync(at("repo", "libs", "sub", ".git"), "gitdir: ../../.git/modules/sub\n");
    });

    test("from the top of the repository, wherever the command ran", () => {
      expect(repositoryPath("databricks.yml", at("repo", "teams", "shop"), at("repo"))).toBe("teams/shop/databricks.yml");
      expect(repositoryPath("../jobs/a.yml", at("repo", "teams", "shop"), at("repo"))).toBe("teams/jobs/a.yml");
      expect(repositoryPath("teams/shop/databricks.yml", at("repo"), at("repo"))).toBe("teams/shop/databricks.yml");
      expect(repositoryPath("databricks.yml", at("repo", "teams"), undefined)).toBe("teams/databricks.yml");
    });

    test("in a repository checked out in a folder of the workspace, from that folder", () => {
      expect(repositoryPath("databricks.yml", at("workspace", "main", "shop"), at("workspace"))).toBe("shop/databricks.yml");
    });

    test("in a submodule, from the top of the repository it is in", () => {
      expect(repositoryPath("databricks.yml", at("repo", "libs", "sub"), at("repo"))).toBe("libs/sub/databricks.yml");
    });

    test("in a checkout made without Git, from the workspace; with neither, as it is", () => {
      expect(repositoryPath("databricks.yml", at("plain", "shop"), at("plain"))).toBe("shop/databricks.yml");
      expect(repositoryPath("databricks.yml", path.join(path.parse(dir).root, "no-such-folder"), at("plain"))).toBe("databricks.yml");
    });
  });

  test("a path given twice counts once", () => {
    const found = discoverBundles(["jobs", path.join("jobs", "nightly")], dir);
    expect(rel((found as { roots: string[] }).roots)).toEqual(["jobs/both", "jobs/nightly"]);
  });

  test.each([
    [["missing-folder"], "No such file or folder: missing-folder"],
    [["notes.txt"], "Not a bundle file or a folder: notes.txt"],
    [["node_modules"], "No databricks.yml or databricks.yaml found under: node_modules"],
    [[".venv"], "No databricks.yml or databricks.yaml found under: .venv"],
    [[path.join("deep", ".databricks")], "No databricks.yml or databricks.yaml found under: "],
  ])("wrong usage %j", (paths, message) => {
    const found = discoverBundles(paths, dir);
    expect(found).toEqual({ ok: false, message: expect.stringContaining(message) });
  });

  test("explicitly targeted bundle files or root folders under skipped directories are discovered (#608)", () => {
    const byManifest = discoverBundles(
      [
        path.join("node_modules", "pkg", "databricks.yml"),
        path.join(".venv", "lib", "databricks.yml"),
        path.join("deep", ".databricks", "bundle", "databricks.yml"),
      ],
      dir,
    );
    expect(byManifest.ok).toBe(true);
    expect(rel((byManifest as { roots: string[] }).roots)).toEqual([
      ".venv/lib",
      "node_modules/pkg",
      "deep/.databricks/bundle",
    ]);

    const byFolder = discoverBundles(
      [
        path.join("node_modules", "pkg"),
        path.join(".venv", "lib"),
        path.join("deep", ".databricks", "bundle"),
      ],
      dir,
    );
    expect(byFolder.ok).toBe(true);
    expect(rel((byFolder as { roots: string[] }).roots)).toEqual([
      ".venv/lib",
      "node_modules/pkg",
      "deep/.databricks/bundle",
    ]);

    const combined = discoverBundles([".", path.join("node_modules", "pkg")], dir);
    expect(combined.ok).toBe(true);
    expect(rel((combined as { roots: string[] }).roots)).toEqual([
      ".",
      "jobs/both",
      "jobs/nightly",
      "node_modules/pkg",
    ]);
  });

  test("an explicit bundle root inside a skipped folder does not recursively walk nested bundles (#608)", () => {
    bundle("node_modules", "pkg", "nested", "databricks.yml");
    const found = discoverBundles([path.join("node_modules", "pkg")], dir);
    expect(found.ok).toBe(true);
    expect(rel((found as { roots: string[] }).roots)).toEqual(["node_modules/pkg"]);
  });

  test("a project below a folder named venv has all its bundles, wherever the command runs (#1353)", () => {
    const shop = ["venv", "work", "shop"];
    bundle(...shop, "databricks.yml");
    bundle(...shop, "etl", "databricks.yml");
    bundle(...shop, ".venv", "lib", "databricks.yml");
    const at = (...parts: string[]) => path.join(dir, ...shop, ...parts);
    const names = (paths: string[], cwd: string) => {
      const found = discoverBundles(paths, cwd);
      return found.ok ? found.roots.map((root) => path.relative(at(), root).split(path.sep).join("/") || ".") : found.message;
    };
    expect(names(["."], at())).toEqual([".", "etl"]);
    expect(names([".."], at("etl"))).toEqual([".", "etl"]);
    expect(names([at()], at("etl"))).toEqual([".", "etl"]);
    expect(names([at()], path.join(dir, "jobs"))).toEqual([".", "etl"]);
    expect(names(["."], path.join(dir, "venv", "work"))).toEqual([".", "etl"]);
    // Asked for from outside, with `venv` in the path given: that folder only, as before (#608).
    expect(names([path.join(...shop)], dir)).toEqual(["."]);
  });

  test("paths in the report are relative, with / on every OS", () => {
    expect(displayPath(path.join(dir, "a", "b.yml"), dir)).toBe("a/b.yml");
    expect(displayPath(dir, dir)).toBe(".");
    expect(displayPath(path.join(path.dirname(dir), "other"), dir)).toBe("../other");
  });

  test("paths outside cwd by two or more parent levels use a clean absolute path", () => {
    const nestedCwd = path.join(dir, "workspace", "project");
    const twoLevelsUp = path.join(dir, "other-bundle", "databricks.yml");
    expect(displayPath(twoLevelsUp, nestedCwd)).toBe(twoLevelsUp.split(path.sep).join("/"));
    expect(displayPath(twoLevelsUp, nestedCwd)).not.toContain("..");

    const grandparent = path.dirname(path.dirname(nestedCwd));
    expect(displayPath(grandparent, nestedCwd)).toBe(grandparent.split(path.sep).join("/"));

    const deepCwd = path.join(dir, "a", "b", "c", "d", "e");
    const externalBundle = path.join(dir, "external", "bundle", "src", "job.py");
    expect(displayPath(externalBundle, deepCwd)).toBe(externalBundle.split(path.sep).join("/"));
  });
});

describe("error messages", () => {
  test("never print a line a CI log reads as a workflow command", async () => {
    let stderr = "";
    const io = { stdout: () => {}, stderr: (text: string) => (stderr += text), cwd: dir, env: {}, isTty: false };
    const code = await runCli(["check", "missing\n::error::injected", "--format", "github"], io);
    expect(code).toBe(2);
    expect(stderr).toContain("injected");
    expect(stderr.split(/\r?\n/).some((line) => /^\s*::/.test(line))).toBe(false);
  });
});
