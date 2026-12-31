import { describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bundleSyncPathFolders, bundleSyncRules, createSyncExclusion, createSyncFilter, inspectBundleSyncPaths, syncExcludeOrigins, uploadRoot } from "../../../bundle/syncRules.js";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";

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

  test("sync.exclude skips files, folders and names, and wins over sync.include", () => {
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

  // Each row is what `databricks bundle sync --dry-run` lists on CLI v1.34.0 (#1369).
  test.each<[string, string[], string, boolean]>([
    ["a folder's files, at any depth", ["tests/*"], "src/tests/nb.py", false],
    ["a path with a middle slash, at any depth", ["scripts/local"], "src/scripts/local/x.py", false],
    ["`folder/**`, at any depth", ["docs/**"], "src/docs/a/nb.py", false],
    ["a leading slash, which doesn't anchor", ["/data/"], "src/data/nb.py", false],
    ["near miss (excluded_from_sync): a file brought back by `!folder/**`", ["*", "!src/**"], "src/nb.py", true],
    ["near miss (excluded_from_sync): a file brought back by `!/folder`", ["/*", "!/src"], "src/nb.py", true],
    ["a file that nothing brings back", ["*", "!src/**"], "other/nb.py", false],
    ["near miss (excluded_from_sync): a folder in other letter case", ["Data/"], "src/data/nb.py", true],
    ["near miss (excluded_from_sync): a longer folder name", ["tests/*"], "src/unit_tests/nb.py", true],
  ])("sync.exclude matches as the CLI does: %s", (_name, exclude, file, expected) => {
    expect(synced([file], { exclude })).toEqual({ [file]: expected });
  });

  test("sync.include matches as the CLI does: `folder/*` brings back a file at any depth (#1369)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dbi-sync-include-"));
    try {
      await writeFile(path.join(dir, ".gitignore"), "generated/\n");
      const isSynced = createSyncFilter(dir, { include: ["generated/*"] });
      expect(isSynced(path.join(dir, "src", "generated", "nb.py"))).toBe(true);
      expect(createSyncFilter(dir, { include: ["other/*"] })(path.join(dir, "src", "generated", "nb.py"))).toBe(false);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  test("a folder that matches is still read when a later pattern brings a file in it back (#1369)", () => {
    const folder = (exclude: string[]) => createSyncFilter(bundleRoot, { exclude })(path.join(bundleRoot, "src"), true);
    expect(folder(["*", "!src/nested/**"])).toBe(true);
    expect(folder(["*"])).toBe(false);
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

test("a pattern named like something every object has keeps its place, and names it (#1351)", () => {
  const names = ["constructor", "toString", "__proto__"];
  const origins = syncExcludeOrigins(bundleRoot, [{ file: path.join(bundleRoot, "databricks.yml"), doc: { sync: { exclude: names } } }], () => 4);
  expect(Object.entries(origins)).toEqual(names.map((written) => [written, [{ written, file: "databricks.yml", line: 4 }]]));
  expect(createSyncExclusion(bundleRoot, { exclude: names }, origins)(path.join(bundleRoot, "constructor"))).toEqual({
    rule: "sync_exclude", pattern: "constructor", origin: { written: "constructor", file: "databricks.yml", line: 4 },
  });
});

describe("bundleSyncRules: a sync section with a value of the wrong kind, read as the CLI reads it (#1351)", () => {
  const rules = (sync: unknown, file = "databricks.yml") => bundleSyncRules(bundleRoot, { bundle: { name: "b" } }, [{ file: path.join(bundleRoot, file), doc: { sync } }]).sync;

  test("text where a list is expected is left out, and the other lists still count", () => {
    expect(rules({ exclude: "*.tmp", include: ["*.txt"] })).toEqual({ include: ["*.txt"], exclude: [] });
    expect(rules({ include: "*.txt", exclude: ["*.tmp"] })).toEqual({ include: [], exclude: ["*.tmp"] });
    expect(rules({ paths: "./src", exclude: ["*.tmp"] })).toEqual({ include: [], exclude: ["*.tmp"] });
    expect(rules({ exclude: { a: "b" }, include: 3 })).toEqual({ include: [], exclude: [] });
  });

  test("an empty entry, a list and a map are left out; a number and true become text", () => {
    expect(rules({ exclude: ["*.tmp", null, true, 3.5, ["a"], { a: "b" }, 2024] })).toEqual({ include: [], exclude: ["*.tmp", "true", "3.5", "2024"] });
    expect(rules({ paths: [null, 2024] }).paths).toEqual([path.join(bundleRoot, "2024")]);
  });

  test("a correct section reads as before, from the folder of its file", () => {
    expect(rules({ exclude: ["../src/*"], include: ["a/"], paths: [".."] }, path.join("resources", "sync.yml"))).toEqual({ include: ["resources/a"], exclude: ["src/*"], paths: [path.resolve(bundleRoot)] });
    expect(rules(["*.tmp"])).toEqual({ include: [], exclude: [] });
  });
});

// `sync.paths` as validate prints it, CLI v0.299.2 and v1.34.0, 2026-12-31 (#1464).
describe("uploadRoot: the folder deploy uploads from", () => {
  // Worked out from the YAML alone, so the folders needn't exist.
  const bundle = path.resolve("/work/team/sales");
  const above = path.dirname(bundle);
  const root = (...docs: [string, unknown][]) => uploadRoot(bundle, docs.map(([file, doc]) => ({ file: path.join(bundle, file), doc })), "dev");
  const paths = (...entries: string[]) => ({ sync: { paths: entries } });

  test("the bundle folder, unless an entry is outside it", () => {
    expect(root()).toBe(bundle);
    expect(root(["databricks.yml", paths("src", "./lib")])).toBe(bundle);
    expect(root(["databricks.yml", paths(".", "../common")])).toBe(above);
    expect(root(["databricks.yml", paths("../common/lib")])).toBe(above);
    expect(root(["databricks.yml", paths("..")])).toBe(above);
    expect(root(["databricks.yml", paths("../../common", "../lib")])).toBe(path.dirname(above));
  });

  test("an entry counts from its own file, and only the chosen target's are added", () => {
    expect(root(["resources/sync.yml", paths("../src")])).toBe(bundle);
    expect(root(["resources/sync.yml", paths("../../common")])).toBe(above);
    expect(root(["databricks.yml", { ...paths("."), targets: { dev: paths("../common") } }])).toBe(above);
    expect(root(["databricks.yml", { ...paths("."), targets: { prod: paths("../common") } }])).toBe(bundle);
  });

  test("an entry from a variable counts as a folder of that name, as the CLI fills it in later", () => {
    expect(root(["databricks.yml", paths(".", "${var.shared}")])).toBe(bundle);
    expect(root(["databricks.yml", paths(".", "../${var.shared}")])).toBe(above);
  });

  test("a folder whose name starts like the bundle's isn't inside it", () => {
    expect(root(["databricks.yml", paths("../sales-common")])).toBe(above);
  });
});

describe("inspectBundleSyncPaths (#639)", () => {
  const doc = (rel: string, content: unknown) => ({ file: path.join(bundleRoot, rel), doc: content });

  test("returns undefined for default sync settings, [.], [., ./sub], and normal include/exclude", () => {
    const base: ParsedBundleConfig = { bundle: { name: "b" } };
    expect(inspectBundleSyncPaths(bundleRoot, base, [])).toBeUndefined();
    expect(inspectBundleSyncPaths(bundleRoot, { ...base, sync: { paths: ["."] } }, [])).toBeUndefined();
    expect(inspectBundleSyncPaths(bundleRoot, { ...base, sync: { include: ["src/**"], exclude: ["*.tmp"] } }, [])).toBeUndefined();
    expect(
      inspectBundleSyncPaths(bundleRoot, base, [doc("databricks.yml", { sync: { paths: [".", "./sub"] } })]),
    ).toBeUndefined();
  });

  test("classifies outside_bundle_root; a folder inside the root is checked, not a limitation", () => {
    const base: ParsedBundleConfig = { bundle: { name: "b" } };
    expect(
      inspectBundleSyncPaths(bundleRoot, base, [doc("databricks.yml", { sync: { paths: [".."] } })]),
    ).toBe("outside_bundle_root");
    expect(
      inspectBundleSyncPaths(bundleRoot, base, [doc("databricks.yml", { sync: { paths: [".", "../shared"] } })]),
    ).toBe("outside_bundle_root");
    const subDocs = [doc("databricks.yml", { sync: { paths: ["./sub"] } })];
    expect(inspectBundleSyncPaths(bundleRoot, base, subDocs)).toBeUndefined();
    expect(bundleSyncPathFolders(bundleRoot, base, subDocs)).toEqual([path.join(bundleRoot, "sub")]);
    // With the root itself in the list, everything is uploaded: no folders to apply.
    expect(bundleSyncPathFolders(bundleRoot, base, [doc("databricks.yml", { sync: { paths: [".", "./sub"] } })])).toBeUndefined();
    // validate's printed paths aren't read for folders: they may be from a sync root above.
    expect(bundleSyncPathFolders(bundleRoot, { bundle: { name: "b" }, sync: { paths: ["bundle", "common"] } }, [])).toBeUndefined();
  });

  // `bundle sync --dry-run` and `bundle validate -o json`, CLI v1.34.0, 2026-12-30 (#1384).
  test("a number or true in sync.paths is a folder's name, and what isn't one is left out", () => {
    const base: ParsedBundleConfig = { bundle: { name: "b" } };
    const folders = (paths: unknown) => bundleSyncPathFolders(bundleRoot, base, [doc("databricks.yml", { sync: { paths } })]);
    expect(folders(["src", 2024, true, 1.5])).toEqual(["src", "2024", "true", "1.5"].map((name) => path.join(bundleRoot, name)));
    expect(folders(["src", null, ["x"], { y: 1 }])).toEqual([path.join(bundleRoot, "src")]);
  });

  // Upload lists of 26 CLI versions, v0.299.0 to v1.34.0, and job runs on v1.34.0, 2026-12-30 (#1405).
  test("an empty sync.paths uploads no folder; one that isn't set, or is blank, uploads the bundle", () => {
    const base: ParsedBundleConfig = { bundle: { name: "b" } };
    const folders = (sync: unknown, target?: { sync: unknown }) =>
      bundleSyncPathFolders(bundleRoot, base, [doc("databricks.yml", { sync, ...(target ? { targets: { dev: target } } : {}) })], target ? "dev" : undefined);
    expect(folders({ paths: [] })).toEqual([]);
    expect(folders({ paths: [null] })).toEqual([]);
    expect(folders({ paths: [] }, { sync: { paths: [] } })).toEqual([]);
    expect(folders({ paths: null })).toBeUndefined();
    expect(folders({ exclude: [] })).toBeUndefined();
    // A target's list is added to the bundle's.
    expect(folders({ paths: [] }, { sync: { paths: ["src"] } })).toEqual([path.join(bundleRoot, "src")]);
    // validate's own printed config isn't what the author wrote.
    expect(bundleSyncPathFolders(bundleRoot, { ...base, sync: { paths: [] } }, [])).toBeUndefined();
  });

  test("resolves sync.paths relative to included YAML files such as resources/sync.yml", () => {
    const previewConfig: ParsedBundleConfig = { bundle: { name: "b" }, sync: { paths: [".."] } };
    expect(
      inspectBundleSyncPaths(bundleRoot, previewConfig, [doc("resources/sync.yml", { sync: { paths: [".."] } })]),
    ).toBeUndefined();
    expect(
      inspectBundleSyncPaths(bundleRoot, previewConfig, [doc("resources/sync.yml", { sync: { paths: ["../.."] } })]),
    ).toBe("outside_bundle_root");
    const resourcesDot = [doc("resources/sync.yml", { sync: { paths: ["."] } })];
    expect(inspectBundleSyncPaths(bundleRoot, { bundle: { name: "b" } }, resourcesDot)).toBeUndefined();
    expect(bundleSyncPathFolders(bundleRoot, { bundle: { name: "b" } }, resourcesDot)).toEqual([path.join(bundleRoot, "resources")]);
  });

  test("handles target overrides even when CLI normalizes parsedBundle.sync.paths to [.]", () => {
    const cliNormalized: ParsedBundleConfig = { bundle: { name: "b", target: "dev" }, sync: { paths: ["."] } };
    const docs = [doc("databricks.yml", { targets: { dev: { sync: { paths: [".."] } } } })];
    expect(inspectBundleSyncPaths(bundleRoot, cliNormalized, docs, "dev")).toBe("outside_bundle_root");

    const overrideToDotDocs = [
      doc("databricks.yml", { sync: { paths: [".."] }, targets: { dev: { sync: { paths: ["."] } } } }),
    ];
    // A target's list is added to the root's, not put in its place (live, CLI v1.30.0).
    expect(inspectBundleSyncPaths(bundleRoot, cliNormalized, overrideToDotDocs, "dev")).toBe("outside_bundle_root");
    const rootDotTargetDot = [doc("databricks.yml", { sync: { paths: ["."] }, targets: { dev: { sync: { paths: ["."] } } } })];
    expect(inspectBundleSyncPaths(bundleRoot, cliNormalized, rootDotTargetDot, "dev")).toBeUndefined();
    expect(
      inspectBundleSyncPaths(bundleRoot, { bundle: { name: "b", target: "prod" }, sync: { paths: [".."] } }, overrideToDotDocs, "prod"),
    ).toBe("outside_bundle_root");
  });

  test("classifies unresolved ${var.p} vs resolved target sync.paths and ignores escaped $${var.p}", () => {
    const docs = [doc("databricks.yml", { sync: { paths: ["${var.p}"] } })];
    expect(
      inspectBundleSyncPaths(bundleRoot, { bundle: { name: "b" }, variables: { p: { default: "." } } }, docs),
    ).toBe("unresolved_paths");
    expect(
      inspectBundleSyncPaths(
        bundleRoot,
        { bundle: { name: "b", target: "dev" }, sync: { paths: ["."] } },
        docs,
        "dev",
      ),
      // validate prints sync.paths from the sync root, not the bundle root, so they can't
      // stand in for a variable the inspector can't resolve.
    ).toBe("unresolved_paths");
    expect(
      inspectBundleSyncPaths(
        bundleRoot,
        { bundle: { name: "b", target: "dev" }, sync: { paths: ["."] }, variables: { p: { value: ".." } } },
        docs,
        "dev",
      ),
    ).toBe("outside_bundle_root");
    expect(
      inspectBundleSyncPaths(
        bundleRoot,
        { bundle: { name: "b", target: "dev" }, sync: { paths: ["${var.missing}"] } },
        docs,
        "dev",
      ),
    ).toBe("unresolved_paths");
    expect(
      inspectBundleSyncPaths(
        bundleRoot,
        { bundle: { name: "b" } },
        [doc("databricks.yml", { sync: { paths: ["$${var.p}"] } })],
      ),
    ).toBeUndefined();
  });
});
