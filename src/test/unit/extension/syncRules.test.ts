import { describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSyncExclusion, createSyncFilter, syncExcludeOrigins } from "../../../bundle/syncRules.js";

let bundleRoot: string;

beforeAll(async () => {
  bundleRoot = await mkdtemp(path.join(tmpdir(), "bdi-sync-test-"));
  await mkdir(path.join(bundleRoot, "src", "nested"), { recursive: true });
  await writeFile(
    path.join(bundleRoot, ".gitignore"),
    "src/__pycache__/\nsrc/ignored.py\nsrc/ignored_but_included/\nsrc/nested/*.log\n",
    "utf8",
  );
  await writeFile(
    path.join(bundleRoot, "src", "nested", ".gitignore"),
    "nested_ignored.py\n!keep.log\n",
    "utf8",
  );
});

afterAll(async () => {
  await rm(bundleRoot, { recursive: true, force: true });
});

function synced(relPaths: string[], sync?: { include?: string[]; exclude?: string[] }) {
  const isSynced = createSyncFilter(bundleRoot, sync);
  return Object.fromEntries(
    relPaths.map((rel) => [rel, isSynced(path.join(bundleRoot, rel))]),
  );
}

// Expected values match `databricks bundle sync --dry-run` on CLI v1.17.0.
describe("createSyncFilter", () => {
  test.each([
    ["a directory pruned before its file exception", "src/*\n!src/nb.py\n", "src/nb.py", false],
    ["a middle slash at nested depth", "config/local\n", "jobs/config/local/nb.py", false],
    ["near miss (excluded_from_sync): a narrow file glob", "src/*.tmp\n!src/nb.py\n", "src/nb.py", true],
    ["near miss (excluded_from_sync): a different folder name", "config/local-only\n", "jobs/config/local/nb.py", true],
    ["near miss (excluded_from_sync): a leading slash anchors the pattern", "/config/local\n", "jobs/config/local/nb.py", true],
  ])("matches CLI v1.30.0: %s", async (_name, pattern, file, expected) => {
    const dir = await mkdtemp(path.join(tmpdir(), "dbi-cli-ignore-"));
    try {
      await writeFile(path.join(dir, ".gitignore"), pattern);
      expect(createSyncFilter(dir)(path.join(dir, file))).toBe(expected);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  test("skips files matched by .gitignore, even outside a git repository", () => {
    expect(
      synced(["src/kept.py", "src/ignored.py", "src/__pycache__/x.pyc"]),
    ).toEqual({
      "src/kept.py": true,
      "src/ignored.py": false,
      "src/__pycache__/x.pyc": false,
    });
  });

  test("applies nested .gitignore files, which cannot re-include a parent's match", () => {
    expect(
      synced([
        "src/nested/nested_ignored.py",
        "src/nested/other.log",
        "src/nested/keep.log",
        "src/nested/ok.py",
      ]),
    ).toEqual({
      "src/nested/nested_ignored.py": false,
      "src/nested/other.log": false,
      "src/nested/keep.log": false,
      "src/nested/ok.py": true,
    });
  });

  test("sync.include adds back gitignored files", () => {
    expect(
      synced(["src/ignored_but_included/i.py"], {
        include: ["src/ignored_but_included/**"],
      }),
    ).toEqual({ "src/ignored_but_included/i.py": true });
  });

  test("sync.exclude uses gitignore syntax and wins over sync.include", () => {
    expect(
      synced(
        ["src/both/b.py", "src/plain_dir/p.py", "src/deep/a/x.tmp", "src/keep.py"],
        { exclude: ["src/both/**", "src/plain_dir", "*.tmp"], include: ["src/both/**"] },
      ),
    ).toEqual({
      "src/both/b.py": false,
      "src/plain_dir/p.py": false,
      "src/deep/a/x.tmp": false,
      "src/keep.py": true,
    });
  });

  test("never syncs .databricks or .git", () => {
    expect(synced([".databricks/.gitignore", ".git/HEAD"])).toEqual({
      ".databricks/.gitignore": false,
      ".git/HEAD": false,
    });
  });

  test("applies a parent .gitignore only when the bundle is inside a git repository", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "bdi-sync-repo-"));
    try {
      const bundle = path.join(repo, "sub");
      await mkdir(path.join(bundle, "src"), { recursive: true });
      await writeFile(path.join(repo, ".gitignore"), "parent_ignored.py\n", "utf8");
      const file = path.join(bundle, "src", "parent_ignored.py");

      expect(createSyncFilter(bundle)(file)).toBe(true);
      await mkdir(path.join(repo, ".git"));
      expect(createSyncFilter(bundle)(file)).toBe(false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  test("treats files outside the bundle root as synced", () => {
    const isSynced = createSyncFilter(bundleRoot);
    expect(isSynced(path.join(path.dirname(bundleRoot), "shared", "lib.py"))).toBe(true);
  });
});

describe("createSyncFilter: folders whose name starts with ..", () => {
  test("a child folder named ..data is inside the bundle, so sync.exclude applies", async () => {
    await mkdir(path.join(bundleRoot, "..data"), { recursive: true });
    await writeFile(path.join(bundleRoot, "..data", "task.py"), "print(1)\n", "utf8");
    expect(synced(["..data/task.py"], { exclude: ["**/*.py"] })).toEqual({ "..data/task.py": false });
  });
});

// #867: the warning names the sync.exclude pattern that left a file out, and where it is written.
describe("the sync.exclude pattern behind an exclusion", () => {
  test("names the last matching pattern, and its origin when known", () => {
    const origin = { written: "../src/*", file: "resources/sync.yml", line: 3 };
    const exclusionOf = createSyncExclusion(bundleRoot, { exclude: ["src/*", "!src/a.py", "src/a.py", "other/*"] }, { "src/a.py": [origin] });
    expect(exclusionOf(path.join(bundleRoot, "src", "a.py"))).toEqual({ rule: "sync_exclude", pattern: "src/a.py", origin });
    expect(exclusionOf(path.join(bundleRoot, "src", "b.py"))).toEqual({ rule: "sync_exclude", pattern: "src/*" });
  });

  test("a pattern written in more than one place names the first, and lists the others (#869)", () => {
    const places = [
      { written: "../src/*", file: "resources/sync.yml", line: 3 },
      { written: "src/*", file: "databricks.yml", line: 6 },
    ];
    const exclusionOf = createSyncExclusion(bundleRoot, { exclude: ["src/*", "src/*"] }, { "src/*": places });
    expect(exclusionOf(path.join(bundleRoot, "src", "a.py"))).toEqual({
      rule: "sync_exclude", pattern: "src/*", origin: places[0], alsoIn: [places[1]],
    });
  });

  test("keys each written pattern by the CLI's join, with its file and line, a picked target's too", () => {
    const files = [
      { file: path.join(bundleRoot, "databricks.yml"), doc: { sync: { exclude: ["/build/", "src/*"] }, targets: { dev: { sync: { exclude: ["tmp"] } }, prod: { sync: { exclude: ["logs"] } } } } },
      { file: path.join(bundleRoot, "resources", "sync.yml"), doc: { sync: { exclude: ["../src/*", "!../src/keep.py", 7] } } },
    ];
    const lines: Record<string, number> = { "sync.exclude[0]": 4, "sync.exclude[1]": 5, "targets.dev.sync.exclude[0]": 9 };
    const origins = syncExcludeOrigins(bundleRoot, files, (file, key) => (file.endsWith("databricks.yml") ? lines[key] : key === "sync.exclude[1]" ? 3 : undefined), "dev");
    expect(origins).toEqual({
      build: [{ written: "/build/", file: "databricks.yml", line: 4 }],
      "src/*": [{ written: "src/*", file: "databricks.yml", line: 5 }, { written: "../src/*", file: "resources/sync.yml" }],
      tmp: [{ written: "tmp", file: "databricks.yml", line: 9 }],
      "resources/!../src/keep.py": [{ written: "!../src/keep.py", file: "resources/sync.yml", line: 3 }],
    });
  });
});
