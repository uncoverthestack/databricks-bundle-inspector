import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BundleGraph, ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { BundleSession } from "../../../extension/bundleSession.js";

interface Watcher {
  bundle: string;
  folder: string;
  pattern: string;
}

let top: string;
/** The watchers running now, as the extension would have asked VS Code for them. */
let running: Watcher[];
/** How many were ever started, so a needless restart shows. */
let started: number;
let session: BundleSession;

const at = (...parts: string[]) => path.join(top, ...parts);
const below = (folder: string) => path.relative(top, folder).split(path.sep).join("/");
const always = () => true;
const noTasks: BundleGraph = { nodes: [], edges: [] };

function write(file: string, text: string): string {
  const full = at(...file.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

function bundle(name: string, ...include: string[]): string {
  write(`${name}/databricks.yml`, `bundle:\n  name: ${name}\ninclude: ${JSON.stringify(include)}\n`);
  return at(name);
}

/** What a check that succeeded says the bundle loaded. */
const loaded = (...include: string[]): ParsedBundleConfig => ({ bundle: { name: "demo" }, include });

const bundlesFor = (file: string) => session.watches.changesFrom(file).map(({ bundleRoot, change }) => `${below(bundleRoot)}: ${change}`);

beforeEach(() => {
  top = mkdtempSync(path.join(os.tmpdir(), "dbi-session-"));
  running = [];
  started = 0;
  session = new BundleSession((bundleRoot, folder, pattern) => {
    const watcher = { bundle: below(bundleRoot), folder: below(folder), pattern };
    running.push(watcher);
    started++;
    return { dispose: () => void running.splice(running.indexOf(watcher), 1) };
  });
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

describe("what is watched when a check fails (#1206)", () => {
  test("before the first check's result, a file an include entry selects already counts", async () => {
    const root = bundle("demo", "resources/*.yml");
    await session.watches.beforeCheck(root, always);
    expect(running).toEqual([{ bundle: "demo", folder: "demo", pattern: "**/*" }]);
    expect(session.watches.changeFor(root, at("demo", "resources", "job.yml"))).toBe("config");
    expect(session.watches.changeFor(root, at("demo", "databricks.yml"))).toBe("config");
    // Near miss: YAML the bundle doesn't include, and a file no check has named yet.
    expect(session.watches.changeFor(root, at("demo", "other", "job.yml"))).toBeUndefined();
    expect(session.watches.changeFor(root, at("demo", "src", "load.py"))).toBeUndefined();
  });

  test("an entry that leads out of the bundle folder is watched there, that folder alone", async () => {
    const root = bundle("demo", "../shared/*.yml", "../one/job.yml", "../*/deep/*.yml");
    await session.watches.beforeCheck(root, always);
    expect(running.slice(1)).toEqual([
      { bundle: "demo", folder: "one", pattern: "job.yml" },
      { bundle: "demo", folder: "shared", pattern: "*" },
      { bundle: "demo", folder: "", pattern: "**/*" },
    ]);
    expect(bundlesFor(at("shared", "new.yml"))).toEqual(["demo: config"]);
    expect(bundlesFor(at("one", "job.yml"))).toEqual(["demo: config"]);
    expect(bundlesFor(at("team", "deep", "job.yml"))).toEqual(["demo: config"]);
    // Near misses: `*` never goes a folder deeper, and the other file isn't named.
    expect(bundlesFor(at("shared", "deeper", "new.yml"))).toEqual([]);
    expect(bundlesFor(at("one", "other.yml"))).toEqual([]);
  });

  test("an entry added to a bundle that was fine counts, and what the last good check found still does", async () => {
    const root = bundle("demo", "resources/*.yml");
    const helper = write("libs/helper.yml", "a: 1\n");
    await session.watches.afterCheck(root, loaded("resources/job.yml", "../libs/helper.yml"), noTasks, always);
    bundle("demo", "conf/*.yml");
    await session.watches.beforeCheck(root, always);
    expect(bundlesFor(at("demo", "conf", "broken.yml"))).toEqual(["demo: config"]);
    expect(bundlesFor(helper)).toEqual(["demo: config"]);
    expect(bundlesFor(at("demo", "resources", "job.yml"))).toEqual(["demo: config"]);
    // Once a check succeeds, only what it found and what `include` says now count.
    await session.watches.afterCheck(root, loaded("conf/broken.yml"), noTasks, always);
    expect(bundlesFor(helper)).toEqual([]);
    expect(bundlesFor(at("demo", "resources", "job.yml"))).toEqual([]);
  });

  test("a databricks.yml that can't be read keeps what the last good check found", async () => {
    const root = bundle("demo", "resources/*.yml");
    await session.watches.afterCheck(root, loaded("resources/job.yml"), noTasks, always);
    write("demo/databricks.yml", "include: [\n");
    await session.watches.beforeCheck(root, always);
    expect(bundlesFor(at("demo", "resources", "job.yml"))).toEqual(["demo: config"]);
    expect(bundlesFor(at("demo", "databricks.yml"))).toEqual(["demo: config"]);
  });

  test("checking again doesn't restart a watcher that is still needed", async () => {
    const root = bundle("demo", "../shared/job.yml");
    for (let check = 0; check < 3; check++) {
      await session.watches.beforeCheck(root, always);
      await session.watches.afterCheck(root, loaded("../shared/job.yml"), noTasks, always);
    }
    expect([running.length, started]).toEqual([2, 2]);
    bundle("demo");
    await session.watches.afterCheck(root, loaded(), noTasks, always);
    expect(running.map(({ folder }) => folder)).toEqual(["demo"]);
  });
});

describe("a bundle no check has looked at yet (#1206)", () => {
  test("counts a file it includes, and starts no watcher for it", async () => {
    const root = bundle("demo", "resources/*.yml", "../shared/*.yml");
    const includes = (...file: string[]) => session.watches.uncheckedIncludes(root, at(...file));
    expect(await includes("demo", "resources", "job.yml")).toBe(true);
    expect(await includes("shared", "job.yml")).toBe(true);
    // Near misses: YAML it doesn't include, a file that isn't YAML, another bundle's file.
    expect(await includes("demo", "other", "job.yml")).toBe(false);
    expect(await includes("demo", "resources", "load.py")).toBe(false);
    expect(await includes("other", "resources", "job.yml")).toBe(false);
    expect(running).toEqual([]);
  });

  test("a file is the bundle's from the moment its check begins, by the CLI's include rules", async () => {
    const root = bundle("demo", "./resources/*.yml", "../shared/job.yml");
    expect(session.watches.bundleIncluding(at("demo", "resources", "job.yml"))).toBeUndefined();
    await session.watches.beforeCheck(root, always);
    expect(session.watches.bundleIncluding(at("demo", "resources", "job.yml"))).toBe(root);
    expect(session.watches.bundleIncluding(at("shared", "job.yml"))).toBe(root);
    // Near misses: a folder deeper than `*` reaches, and files the entries don't name.
    expect(session.watches.bundleIncluding(at("demo", "resources", "deeper", "job.yml"))).toBeUndefined();
    expect(session.watches.bundleIncluding(at("demo", "other.yml"))).toBeUndefined();
    expect(session.watches.bundleIncluding(at("shared", "other.yml"))).toBeUndefined();
    session.forgetBundle(root);
    expect(session.watches.bundleIncluding(at("demo", "resources", "job.yml"))).toBeUndefined();
  });

  test("of two bundles that include a file, it belongs to the deepest", async () => {
    await session.watches.beforeCheck(bundle("demo", "teams/sales/resources/*.yml"), always);
    await session.watches.beforeCheck(bundle("demo/teams/sales", "resources/*.yml"), always);
    expect(session.watches.bundleIncluding(at("demo", "teams", "sales", "resources", "job.yml"))).toBe(at("demo", "teams", "sales"));
  });

  test("an outer bundle that loaded a file leaves it to a deeper one with no check yet (#1228)", async () => {
    const outer = bundle("demo", "teams/sales/resources/*.yml");
    const inner = bundle("demo/teams/sales", "resources/*.yml");
    const file = at("demo", "teams", "sales", "resources", "job.yml");
    await session.watches.beforeCheck(outer, always);
    await session.watches.beforeCheck(inner, always);
    const loadedFiles = new Map([[outer, new Set([file])]]);
    expect(session.bundleOfFile(file, loadedFiles)).toBe(inner);
    // Near miss: once the deeper one was checked, what it loaded counts, not what it might include.
    loadedFiles.set(inner, new Set([at("demo", "teams", "sales", "databricks.yml")]));
    expect(session.bundleOfFile(file, loadedFiles)).toBe(outer);
    loadedFiles.get(inner)!.add(file);
    expect(session.bundleOfFile(file, loadedFiles)).toBe(inner);
  });

  test("a folder name with brackets is not read as a pattern", async () => {
    const root = bundle("team [a]/demo", "resources/*.yml", "../shared/job.yml");
    await session.watches.beforeCheck(root, always);
    expect(session.watches.bundleIncluding(at("team [a]", "demo", "resources", "job.yml"))).toBe(root);
    expect(session.watches.changeFor(root, at("team [a]", "shared", "job.yml"))).toBe("config");
    expect(running.slice(1)).toEqual([{ bundle: "team [a]/demo", folder: "team [a]/shared", pattern: "job.yml" }]);
  });

  test("a bundle that is watched is left to its watcher", async () => {
    const root = bundle("demo", "resources/*.yml");
    await session.watches.beforeCheck(root, always);
    expect(await session.watches.uncheckedIncludes(root, at("demo", "resources", "job.yml"))).toBe(false);
  });
});

describe("a bundle that is removed (#652)", () => {
  test("a file several bundles load counts for each that is still open", async () => {
    for (const name of ["alpha", "beta", "gamma"]) {
      await session.watches.beforeCheck(bundle(name, "../shared/job.yml"), always);
    }
    const shared = at("shared", "job.yml");
    expect(bundlesFor(shared)).toEqual(["alpha: config", "beta: config", "gamma: config"]);
    session.forgetBundle(at("beta"));
    expect(bundlesFor(shared)).toEqual(["alpha: config", "gamma: config"]);
    expect(running.some(({ bundle }) => bundle === "beta")).toBe(false);
  });

  test.each(["beforeCheck", "afterCheck"] as const)("removed while %s reads the disk: nothing is watched", async (step) => {
    const root = bundle("demo", "../shared/job.yml");
    const stillOpen = session.stillOpen(root);
    const reading = step === "beforeCheck"
      ? session.watches.beforeCheck(root, stillOpen)
      : session.watches.afterCheck(root, loaded("../shared/job.yml"), noTasks, stillOpen);
    session.forgetBundle(root);
    await reading;
    expect(running).toEqual([]);
    expect(bundlesFor(at("shared", "job.yml"))).toEqual([]);
  });

  test("a check that ends after its bundle was removed records nothing, also when the folder is back", () => {
    const root = at("demo");
    const generation = session.checks.generationOf(root);
    const stillOpen = session.stillOpen(root);
    const record = (from: number) => session.checks.record(
      root,
      { ok: true, data: { bundle: { name: "demo" } }, issues: [], targetOptions: ["dev"] },
      undefined,
      from,
    );
    expect(stillOpen()).toBe(true);
    session.forgetBundle(root);
    expect(stillOpen()).toBe(false);
    expect(record(generation)).toBe(false);
    expect(session.checks.get(root)).toBeUndefined();
    expect(record(session.checks.generationOf(root))).toBe(true);
    expect(stillOpen()).toBe(false);
  });

  test("what the panel shows of another bundle stays", () => {
    const request = session.panelRequests.begin();
    session.panelNavigation.begin("/workspace/other", "dev");
    session.forgetBundle("/workspace/demo");
    expect(request.isCurrent()).toBe(true);
    expect(session.panelNavigation.current.bundleRoot).toBe("/workspace/other");
    expect(session.panelNavigation.current.requestedTarget).toBe("dev");
  });

  test("closing the extension stops every watcher", async () => {
    await session.watches.beforeCheck(bundle("alpha", "../shared/job.yml"), always);
    await session.watches.beforeCheck(bundle("beta"), always);
    expect(running).toHaveLength(3);
    session.watches.dispose();
    expect(running).toEqual([]);
  });
});

describe("the bundle the status bar is about (#652)", () => {
  test("the open file's bundle, then the last one while no file is in front", () => {
    for (const name of ["one", "two", "two/inner"]) session.found.add(at(...name.split("/")));
    expect(session.bundleInView(undefined)).toBe(at("one"));
    expect(session.bundleInView(at("two", "src", "load.py"))).toBe(at("two"));
    expect(session.bundleInView(undefined)).toBe(at("two"));
    // A bundle inside another: the deepest one holds the file.
    expect(session.bundleInView(at("two", "inner", "databricks.yml"))).toBe(at("two", "inner"));
    // Near miss: a folder whose name only starts the same, and a file outside every bundle.
    expect(session.bundleInView(at("one-more", "load.py"))).toBe(at("two", "inner"));
  });

  test("opening a bundle's graph moves it there", () => {
    session.found.add(at("one")).add(at("two"));
    session.lookAt(at("two"));
    expect(session.bundleInView(undefined)).toBe(at("two"));
  });

  test("a forgotten bundle isn't shown, also when it comes back", () => {
    session.found.add(at("one")).add(at("two"));
    session.lookAt(at("two"));
    session.forgetBundle(at("two"));
    expect([...session.found]).toEqual([at("one")]);
    session.found.add(at("two"));
    expect(session.bundleInView(undefined)).toBe(at("one"));
    session.forgetBundle(at("one"));
    session.forgetBundle(at("two"));
    expect(session.bundleInView(undefined)).toBeUndefined();
  });
});

describe("more bundles than the sidebar lists at first (#1343)", () => {
  const names = (folder: string, count: number) =>
    Array.from({ length: count }, (_, i) => path.join(folder, `b${String(i).padStart(3, "0")}`));

  test("lists the first 200 found, then the next ones on request, without watching any", () => {
    const open = at("open");
    const all = names(open, 450);
    expect(session.takeFound(all, [open])).toEqual(all.slice(0, 200));
    expect([...session.found]).toEqual(all.slice(0, 200));
    expect(session.notShown()).toEqual(all.slice(200));
    session.takeMore(always);
    expect([...session.found]).toEqual(all.slice(0, 400));
    session.takeMore(always);
    expect([...session.found]).toEqual(all);
    expect(session.notShown()).toEqual([]);
    session.takeMore(always);
    expect(session.found.size).toBe(450);
    expect(started).toBe(0);
  });

  test("exactly 200 leaves nothing out", () => {
    session.takeFound(names(at("open"), 200), [at("open")]);
    expect(session.notShown()).toEqual([]);
  });

  test("each open folder has its own first 200, so a large one can't push out a small one", () => {
    const large = names(at("large"), 300);
    // Its name starts like the other folder's.
    const small = names(at("large-not"), 3);
    session.takeFound([...large, ...small], [at("large"), at("large-not")]);
    expect(session.found.size).toBe(203);
    expect(session.notShown()).toEqual(large.slice(200));
  });

  test("a bundle saved or opened before its turn is listed once and no longer counted", () => {
    const all = names(at("open"), 402);
    session.takeFound(all, [at("open")]);
    session.found.add(all[250]!);
    expect(session.notShown()).toHaveLength(201);
    session.takeMore(always);
    expect(session.found.size).toBe(401);
    expect(session.notShown()).toEqual([all[401]]);
  });

  test("searching again keeps what was added, and finds what is new or gone", () => {
    const all = names(at("open"), 450);
    session.takeFound(all, [at("open")]);
    session.takeMore(always);
    const near = at("open");
    // One is new at the top, and one of those not listed yet was deleted.
    session.takeFound([near, ...all.slice(0, 449)], [at("open")]);
    expect(session.found.size).toBe(401);
    expect(session.found.has(near)).toBe(true);
    expect(session.notShown()).toEqual(all.slice(400, 449));
  });

  test("bundles deleted since the search are passed over, and a forgotten one doesn't come back", () => {
    const all = names(at("open"), 403);
    session.takeFound(all, [at("open")]);
    session.found.add(all[402]!);
    session.forgetBundle(all[402]!);
    expect(session.notShown()).toHaveLength(202);
    session.takeMore((root) => root !== all[200]);
    expect(session.found.has(all[200]!)).toBe(false);
    expect(session.found.size).toBe(400);
    expect(session.notShown()).toEqual([all[401]]);
  });

  test("a closed folder takes its waiting bundles along, and a search it was closed in adds none", () => {
    const one = names(at("one"), 201);
    const two = names(at("two"), 201);
    session.takeFound([...one, ...two], [at("one"), at("two")]);
    session.forgetNotShown([at("one")]);
    expect(session.notShown()).toEqual([two[200]]);
    session.forgetNotShown([at("two")]);
    session.found.clear();
    expect(session.takeFound([...one, ...two], [at("two")])).toEqual(two.slice(0, 200));
    expect(session.notShown()).toEqual([two[200]]);
  });
});
