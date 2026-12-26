import { describe, expect, test } from "@jest/globals";
import path from "node:path";
import type { DiffLocation } from "../../../bundle/diff/bundleDiff.js";
import type { Compared, CompareOptions } from "../../../bundle/diff/compareWithGit.js";
import type { DrawnChanges } from "../../../bundle/diff/drawChanges.js";
import type { BranchStart, OnlyThere, PickedBranch } from "../../../bundle/diff/gitVersions.js";
import { ChangesSession, comparedWith } from "../../../extension/changesSession.js";
import type { ChangesMessage, ComparedDiff } from "../../../shared/changesMessages.js";
import { nextChanges, type ChangesInTab } from "../../../webview/lib/changesView.js";

/** What the tab is told, and when. Git, the CLI and the drawing are stand-ins that answer when the test says so. */

const at = (version: "old" | "new", file: string): DiffLocation => ({ version, file, line: 3, column: 1 });
const works = (name: string, targets = ["dev", "prod"]): Compared => ({
  diff: {
    schemaVersion: 1,
    status: "compared",
    base: { branch: "origin/main", commit: name },
    targets,
    changes: [],
    settings: [{ change: "changed", path: ["sync", "include"], targets, location: at("new", "databricks.yml") }],
    wires: [],
    files: [],
    preview: { changes: [], settings: [], wires: [] },
    notAnalyzed: [
      { code: "codeFiles", files: [{ file: `src/${name}.py`, change: "changed" }] },
      { code: "pythonCode", changedFiles: ["mutators.py"] },
    ],
  } as ComparedDiff,
  versions: {} as never,
  oldCommit: name,
});
const fails = (reason: Extract<Compared["diff"], { status: "cannotCompare" }>["reason"], oldCommit?: string): Compared => ({ diff: { schemaVersion: 1, status: "cannotCompare", reason }, ...(oldCommit ? { oldCommit } : {}) });

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

const DEV = { name: "dev", ref: "refs/remotes/origin/dev", isOnServer: true };
const MAIN: BranchStart = { current: "feat", branch: "main", ref: "refs/remotes/origin/main", leftIt: true, others: [DEV] };

function start(options: { start?: BranchStart | undefined; picked?: Record<string, PickedBranch | undefined>; isOnPicked?: boolean; onlyThere?: OnlyThere } = { start: MAIN }, drawing?: DrawnChanges) {
  const picked = options.picked ?? {};
  const sent: ChangesMessage[] = [];
  const comparisons: { options: CompareOptions; answer: (compared: Compared) => Promise<void>; break: (error: Error) => Promise<void> }[] = [];
  const drawings: { target: string | undefined; answer: () => Promise<void>; break: () => Promise<void> }[] = [];
  let tab: ChangesInTab | undefined;
  const session = new ChangesSession({
    compare: (asked) =>
      new Promise((resolve, reject) => {
        comparisons.push({ options: asked, answer: (compared) => (resolve(compared), settle()), break: (error) => (reject(error), settle()) });
      }),
    draw: (_compared, _root, target) =>
      new Promise((resolve, reject) => {
        drawings.push({ target, answer: () => (resolve(drawing ?? ({ target } as unknown as DrawnChanges)), settle()), break: () => (reject(new Error("no drawing")), settle()) });
      }),
    branchStart: () => (options.start ? Promise.resolve(options.start) : Promise.reject(new Error("no git"))),
    pickedBranch: (root) => picked[root],
    pickBranch: (root, branch) => (picked[root] = branch),
    isPickCheckedOut: () => Promise.resolve(options.isOnPicked === true),
    onlyOnPicked: () => Promise.resolve(options.onlyThere),
    cliPath: () => "/cli",
    publish: (message) => {
      sent.push(message);
      tab = nextChanges(tab, message);
    },
  });
  /** What each message says, in a few words. */
  const said = () => sent.splice(0).map((message) => [message.state, ...(message.state === "compared" ? [message.diff.base.commit, String(message.target)] : [])].join(" "));
  return { session, comparisons, drawings, said, sent, picked, tab: () => tab };
}

/** A tab with one comparison shown. */
async function shown() {
  const parts = start();
  void parts.session.open("/w/shop");
  await parts.comparisons[0]!.answer(works("one"));
  await parts.drawings[0]!.answer();
  expect(parts.said()).toEqual(["comparing", "compared one null"]);
  return parts;
}

describe("what the tab is told", () => {
  test("that it is comparing, then the changes on the structural preview, with where they are counted from", async () => {
    const { session, comparisons, drawings, sent } = start();
    void session.open("/w/shop");
    expect(sent).toEqual([{ type: "bundleChanges", bundleRoot: "/w/shop", bundleName: "shop", state: "comparing", comparedWith: { choice: "start", leftIt: false } }]);
    expect(comparisons[0]!.options).toEqual({ bundleRoot: "/w/shop", cliPath: "/cli" });
    await comparisons[0]!.answer(works("one"));
    expect(drawings.map(({ target }) => target)).toEqual([undefined]);
    await drawings[0]!.answer();
    expect(sent.at(-1)).toMatchObject({ state: "compared", target: null, comparedWith: { choice: "start", branch: "main", startBranch: "main", leftIt: true, others: ["dev"] } });
  });

  test("on the only branch it says the last commit, and names the branch once there is one to name", async () => {
    const git: { start: BranchStart } = { start: { current: "trunk", leftIt: false, isLastCommit: true, others: [] } };
    const { session, comparisons, drawings, sent } = start(git);
    void session.open("/w/shop");
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    expect(sent.at(-1)).toMatchObject({ state: "compared", comparedWith: { choice: "lastCommit" } });
    expect(sent.at(-1)?.comparedWith).not.toHaveProperty("startBranch");
    git.start = { current: "feat", branch: "trunk", ref: "refs/heads/trunk", leftIt: true, others: [] };
    void session.compareAgain();
    expect(comparisons[1]!.options).not.toHaveProperty("commit");
    await comparisons[1]!.answer(works("two"));
    await drawings[1]!.answer();
    expect(sent.at(-1)?.comparedWith).toEqual({ choice: "start", current: "feat", branch: "trunk", startBranch: "trunk", leftIt: true });
  });

  test("no message has the two versions, which hold secrets' values", async () => {
    const { session, comparisons, drawings, sent } = start();
    void session.open("/w/shop");
    await comparisons[0]!.answer({ ...works("one"), versions: { old: "SECRET", new: "SECRET" } as never });
    await drawings[0]!.answer();
    expect(sent.at(-1)?.state).toBe("compared");
    expect(JSON.stringify(sent)).not.toContain("SECRET");
  });

  test("where the branch started isn't known without Git: the reason still is", async () => {
    const { session, comparisons, sent } = start({ start: undefined });
    void session.open("/w/shop");
    await comparisons[0]!.answer(fails({ code: "noGit", message: "Git was not found on this computer." }));
    expect(sent.at(-1)).toMatchObject({ state: "cannotCompare", reason: { code: "noGit" }, comparedWith: { choice: "start", leftIt: false } });
  });

  test("a tab that starts again gets the last view, and what came after it", async () => {
    const { session, comparisons, said } = await shown();
    session.replay();
    expect(said()).toEqual(["compared one null"]);
    void session.compareAgain();
    said();
    session.replay();
    expect(said()).toEqual(["compared one null", "comparing"]);
    await comparisons[1]!.answer(fails({ code: "noCommits" }));
    said();
    session.replay();
    expect(said()).toEqual(["compared one null", "cannotCompare"]);
  });
});

describe("the report on the bundle", () => {
  const drawn = (name?: string) => ({ now: { config: { ...(name !== undefined ? { bundle: { name } } : {}), resources: {} } }, old: { resources: {} } }) as unknown as DrawnChanges;

  test("there is none before a comparison worked, nor after another one was asked for", async () => {
    const { session, comparisons } = start();
    expect(await session.report("1.2.3")).toBeUndefined();
    void session.open("/w/shop");
    expect(await session.report("1.2.3")).toBeUndefined();
    await comparisons[0]!.answer(works("one"));
    expect(await session.report("1.2.3")).toBeUndefined();
  });

  test("it is of the whole bundle with no target applied, whatever target is in view", async () => {
    const { session, comparisons, drawings } = start({ start: MAIN }, drawn("shop_bundle"));
    void session.open("/w/shop");
    await comparisons[0]!.answer({ ...works("0123456789"), cliVersion: "v1.33.0" });
    await drawings[0]!.answer();
    void session.selectTarget("prod");
    await drawings[1]!.answer();
    const text = await session.report("1.2.3");
    expect(text).toMatch(/^## Bundle changes: shop\\?_bundle\n\nCompared with `main` \(0123456\): /);
    expect(text).toContain("Databricks Bundle Inspector 1.2.3, Databricks CLI v1.33.0.</sub>");
    // The preview was drawn already.
    expect(drawings.map(({ target }) => target)).toEqual([undefined, "prod"]);
  });

  test("a bundle without a name has its folder's, and the last commit its number", async () => {
    const { session, comparisons, drawings } = start({ start: MAIN }, drawn());
    void session.open("/w/shop");
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    void session.compareWith({ choice: "lastCommit" });
    await comparisons[1]!.answer(works("0123456789"));
    await drawings[1]!.answer();
    expect(await session.report("1.2.3")).toMatch(/^## Bundle changes: `shop`\n\nCompared with commit 0123456: /);
  });

  test("after a save that doesn't load it is the one the tab still shows, and says so", async () => {
    const { session, comparisons, drawings } = start({ start: MAIN }, drawn("shop"));
    void session.open("/w/shop");
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    void session.compareAgain();
    expect(await session.report("1.2.3")).not.toContain("not the newest files");
    await comparisons[1]!.answer(fails({ code: "notLoaded", version: "new", message: "yaml: bad" }));
    expect(await session.report("1.2.3")).toMatch(/^## Bundle changes: shop\n\nFrom the last comparison that worked, not the newest files\. .+\n\nCompared with `main` \(one\)/);
  });

  test("a newer comparison that isn't drawn yet, or can't be, isn't in it", async () => {
    const { session, comparisons, drawings } = start({ start: MAIN }, drawn("shop"));
    void session.open("/w/shop");
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    void session.compareAgain();
    await comparisons[1]!.answer(works("two"));
    expect(await session.report("1.2.3")).toContain("Compared with `main` (one)");
    await drawings[1]!.break();
    const text = await session.report("1.2.3");
    expect(text).toContain("Compared with `main` (one)");
    expect(text).toContain("The inspector couldn't finish the comparison.");
  });

  test("a drawing that failed is tried again", async () => {
    const { session, comparisons, drawings } = start({ start: MAIN }, drawn("shop"));
    void session.open("/w/shop");
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    void session.selectTarget("prod");
    await drawings[1]!.break();
    void session.selectTarget("prod");
    expect(drawings).toHaveLength(3);
  });
});

describe("another target", () => {
  test("is drawn from the same comparison, once", async () => {
    const { session, comparisons, drawings, said } = await shown();
    void session.selectTarget("prod");
    await drawings[1]!.answer();
    void session.selectTarget(null);
    await settle();
    void session.selectTarget("prod");
    await settle();
    expect(said()).toEqual(["compared one prod", "compared one null", "compared one prod"]);
    expect([comparisons.length, drawings.length]).toEqual([1, 2]);
  });

  test("the last one asked for wins, whichever is drawn first", async () => {
    const { session, drawings, said } = await shown();
    void session.selectTarget("dev");
    void session.selectTarget("prod");
    await drawings[2]!.answer();
    await drawings[1]!.answer();
    expect(said()).toEqual(["compared one prod"]);
  });

  test("one the bundle doesn't have is not drawn", async () => {
    const { session, drawings, said } = await shown();
    await session.selectTarget("../x");
    expect([said(), drawings.length]).toEqual([[], 1]);
  });

  test("stays in view after a save, until the bundle no longer has it", async () => {
    const { session, comparisons, drawings, said } = await shown();
    void session.selectTarget("prod");
    await drawings[1]!.answer();
    void session.compareAgain();
    await comparisons[1]!.answer(works("two"));
    expect(drawings[2]!.target).toBe("prod");
    await drawings[2]!.answer();
    void session.compareAgain();
    await comparisons[2]!.answer(works("three", ["dev"]));
    await drawings[3]!.answer();
    expect(said()).toEqual(["compared one prod", "comparing", "compared two prod", "comparing", "compared three null"]);
  });

  test("picked while a newer comparison is drawn: only the newer one shows, for that target", async () => {
    const { session, comparisons, drawings, said } = await shown();
    void session.compareAgain();
    await comparisons[1]!.answer(works("two"));
    void session.selectTarget("prod");
    await drawings[1]!.answer();
    await drawings[2]!.answer();
    expect(said()).toEqual(["comparing", "compared two prod"]);
  });

  test("that a newer comparison failed is said again after it", async () => {
    const { session, comparisons, drawings, said, tab } = await shown();
    void session.compareAgain();
    await comparisons[1]!.answer(fails({ code: "notLoaded", version: "new", message: "bad YAML" }));
    void session.selectTarget("prod");
    await drawings[1]!.answer();
    expect(said()).toEqual(["comparing", "cannotCompare", "compared one prod", "cannotCompare"]);
    expect([tab()?.latest.state, tab()?.view?.target]).toEqual(["cannotCompare", "prod"]);
  });

  test("a drawing that breaks says so", async () => {
    const { session, drawings, said } = await shown();
    void session.selectTarget("prod");
    await drawings[1]!.break();
    expect(said()).toEqual(["failed"]);
  });
});

describe("a save, a commit or a switch", () => {
  test("changes that come during a comparison share the next one", async () => {
    const { session, comparisons, drawings, said } = await shown();
    void session.compareAgain();
    void session.compareAgain();
    void session.compareAgain();
    expect(comparisons).toHaveLength(2);
    await comparisons[1]!.answer(works("two"));
    await drawings[1]!.answer();
    expect(comparisons).toHaveLength(3);
    await comparisons[2]!.answer(works("three"));
    await drawings[2]!.answer();
    expect(comparisons).toHaveLength(3);
    expect(said()).toEqual(["comparing", "compared two null", "comparing", "compared three null"]);
  });

  test("the last view stays in the tab while one can't be made, and goes on after", async () => {
    const { session, comparisons, drawings, tab } = await shown();
    void session.compareAgain();
    await comparisons[1]!.break(new Error("unexpected"));
    expect([tab()?.latest, tab()?.view?.diff.base.commit]).toMatchObject([{ state: "failed", message: "unexpected" }, "one"]);
    void session.compareAgain();
    await comparisons[2]!.answer(works("two"));
    await drawings[1]!.answer();
    expect([tab()?.latest.state, tab()?.view?.diff.base.commit]).toEqual(["compared", "two"]);
  });
});

describe("something else to compare with", () => {
  test("the last commit, and a picked branch by its full name in Git and its short one in the tab", async () => {
    const { session, comparisons, drawings, sent, tab } = await shown();
    void session.compareWith({ choice: "lastCommit" });
    expect(comparisons[1]!.options).toMatchObject({ commit: "HEAD" });
    // The old view answers another question.
    expect(tab()).toMatchObject({ latest: { state: "comparing", comparedWith: { choice: "lastCommit", startBranch: "main" } } });
    expect(tab()?.view).toBeUndefined();
    void session.compareWith({ choice: "branch", branch: { name: "origin/dev", ref: "refs/remotes/origin/dev" } });
    await settle();
    expect(comparisons[2]!.options).toMatchObject({ branch: "refs/remotes/origin/dev" });
    await comparisons[2]!.answer(works("two"));
    await drawings[1]!.answer();
    expect(sent.at(-1)).toMatchObject({ state: "compared", comparedWith: { choice: "branch", branch: "origin/dev", startBranch: "main", leftIt: false } });
  });

  test("a picked branch is kept for the next time, until the one it starts with is picked again; the last commit changes neither", async () => {
    const { session, picked } = await shown();
    expect(session.offered("dev")).toEqual(DEV);
    expect(session.offered("prod")).toBeUndefined();
    void session.compareWith({ choice: "branch", branch: DEV });
    void session.compareWith({ choice: "lastCommit" });
    expect(picked).toEqual({ "/w/shop": DEV });
    session.close();
    void session.compareWith({ choice: "start" });
    expect(picked).toEqual({ "/w/shop": DEV });
    void session.open("/w/shop");
    void session.compareWith({ choice: "start" });
    expect(picked).toEqual({ "/w/shop": undefined });
  });

  test("the kept one is used when the bundle is opened, and dropped when that branch is gone", async () => {
    const { session, comparisons, drawings, sent, picked } = start({ start: MAIN, picked: { "/w/shop": DEV } });
    void session.open("/w/shop");
    await settle();
    expect(comparisons[0]!.options).toMatchObject({ branch: "refs/remotes/origin/dev" });
    await comparisons[0]!.answer(fails({ code: "noBranch", branch: "refs/remotes/origin/dev", lastCommit: "x" }));
    expect(comparisons[1]!.options).not.toHaveProperty("branch");
    expect(picked).toEqual({ "/w/shop": undefined });
    await comparisons[1]!.answer(works("one"));
    await drawings[0]!.answer();
    expect(sent.map(({ state }) => state)).toEqual(["comparing", "comparing", "compared"]);
    expect(sent.at(-1)?.comparedWith).toMatchObject({ choice: "start", branch: "main" });
  });

  test("the server's copy of the branch checked out is named with its server", () => {
    const onDev: BranchStart = { ...MAIN, current: "dev", others: [] };
    expect(comparedWith({ choice: "branch", branch: DEV }, onDev)).toEqual({ choice: "branch", branch: "origin/dev", leftIt: false, startBranch: "main", current: "dev" });
  });

  test("the pick stays when another branch is checked out; on the picked one it is where that started, and then it is back", async () => {
    const git: { start: BranchStart; picked: Record<string, PickedBranch | undefined>; isOnPicked: boolean } = { start: { ...MAIN, current: "one" }, picked: { "/w/shop": DEV }, isOnPicked: false };
    const { session, comparisons, drawings, sent, picked, tab } = start(git);
    void session.open("/w/shop");
    await settle();
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    expect(sent.at(-1)?.comparedWith).toMatchObject({ choice: "branch", branch: "dev", current: "one" });

    git.start = { ...MAIN, current: "two" };
    void session.compareAgain();
    await settle();
    expect(comparisons[1]!.options).toMatchObject({ branch: DEV.ref });
    await comparisons[1]!.answer(works("two"));
    await drawings[1]!.answer();
    expect(sent.at(-1)?.comparedWith).toMatchObject({ choice: "branch", branch: "dev", current: "two" });

    git.start = { ...MAIN, current: "dev", others: [] };
    git.isOnPicked = true;
    void session.compareAgain();
    await settle();
    expect(comparisons[2]!.options).toEqual({ bundleRoot: "/w/shop", cliPath: "/cli" });
    // It says so before the answer is there.
    expect(tab()?.latest).toMatchObject({ state: "comparing", comparedWith: { choice: "start", branch: "main" } });
    await comparisons[2]!.answer(works("three"));
    await drawings[2]!.answer();
    expect(sent.at(-1)?.comparedWith).toEqual({ choice: "start", current: "dev", branch: "main", startBranch: "main", leftIt: true });
    expect(picked).toEqual({ "/w/shop": DEV });

    git.start = { ...MAIN, current: "one" };
    git.isOnPicked = false;
    void session.compareAgain();
    await settle();
    expect(comparisons[3]!.options).toMatchObject({ branch: DEV.ref });
  });

  test("opened on the picked branch: the last commit when nothing says where it started, and the pick is never dropped for it", async () => {
    const git = { start: { current: "dev", leftIt: false, others: [] } as BranchStart, picked: { "/w/shop": DEV }, isOnPicked: true };
    const { session, comparisons, drawings, sent, picked } = start(git);
    void session.open("/w/shop");
    await settle();
    expect(comparisons[0]!.options).toMatchObject({ commit: "HEAD" });
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    git.start = { ...MAIN, current: "dev", others: [] };
    void session.compareAgain();
    await settle();
    await comparisons[1]!.answer(fails({ code: "noBranch", lastCommit: "x" }));
    expect(sent.at(-1)).toMatchObject({ state: "cannotCompare", comparedWith: { choice: "start" } });
    expect(picked).toEqual({ "/w/shop": DEV });
  });

  test("picked, the branch this one was made from stays the pick on a branch made from another", async () => {
    const main = { name: "origin/main", ref: "refs/remotes/origin/main", on: "feat" };
    const git = { start: MAIN, picked: { "/w/shop": main } };
    const { session, comparisons, drawings, sent } = start(git);
    void session.open("/w/shop");
    await settle();
    // Compared as without a pick, which also knows when the server's copy here is behind.
    expect(comparisons[0]!.options).toEqual({ bundleRoot: "/w/shop", cliPath: "/cli" });
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    expect(sent.at(-1)?.comparedWith).toMatchObject({ choice: "start", branch: "main" });
    git.start = { current: "hotfix", branch: "release", ref: "refs/remotes/origin/release", leftIt: true, others: [] };
    void session.compareAgain();
    await settle();
    expect(comparisons[1]!.options).toMatchObject({ branch: main.ref });
  });

  test("another branch checked out is named at once, and when its comparison fails the old view is gone", async () => {
    const git = { start: MAIN };
    const { session, comparisons, drawings, tab } = start(git);
    void session.open("/w/shop");
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    git.start = { ...MAIN, current: "next" };
    void session.compareAgain();
    await settle();
    expect(tab()).toMatchObject({ latest: { state: "comparing", comparedWith: { current: "next" } }, view: { comparedWith: { current: "feat" } } });
    await comparisons[1]!.break(new Error("unexpected"));
    expect(tab()?.latest).toMatchObject({ state: "failed", comparedWith: { current: "next" } });
    expect(tab()?.view).toBeUndefined();
  });

  test("the commits only the picked branch has go with the comparison, for a pick alone", async () => {
    const { session, comparisons, drawings, sent } = start({ start: { ...MAIN, current: "main" }, picked: { "/w/shop": DEV }, onlyThere: { commits: 5, showsThere: true } });
    void session.open("/w/shop");
    await settle();
    await comparisons[0]!.answer(works("one"));
    await drawings[0]!.answer();
    expect(sent.at(-1)?.comparedWith).toMatchObject({ branch: "dev", current: "main", onlyThere: { commits: 5, showsThere: true } });
    void session.compareWith({ choice: "start" });
    await comparisons[1]!.answer(works("two"));
    await drawings[1]!.answer();
    expect(sent.at(-1)?.comparedWith).not.toHaveProperty("onlyThere");
  });

  test("an answer to the question before never shows", async () => {
    const { session, comparisons, drawings, said } = await shown();
    void session.compareAgain();
    void session.compareWith({ choice: "lastCommit" });
    await comparisons[1]!.answer(works("late"));
    await comparisons[2]!.answer(works("two"));
    await drawings[1]!.answer();
    expect(said()).toEqual(["comparing", "comparing", "compared two null"]);
  });

  test("a picked branch that is gone is named as it was picked", async () => {
    const { session, comparisons, sent } = await shown();
    void session.compareWith({ choice: "branch", branch: { name: "origin/dev", ref: "refs/remotes/origin/dev" } });
    await settle();
    await comparisons[1]!.answer(fails({ code: "noBranch", branch: "refs/remotes/origin/dev", lastCommit: "x" }));
    expect(sent.at(-1)).toMatchObject({ state: "cannotCompare", reason: { branch: "origin/dev" } });
  });

  test("another bundle starts afresh; the same one keeps what it is compared with and its target", async () => {
    const { session, comparisons, drawings, said, tab } = await shown();
    void session.selectTarget("prod");
    await drawings[1]!.answer();
    void session.open("/w/shop");
    await comparisons[1]!.answer(works("two"));
    await drawings[2]!.answer();
    void session.open("/w/other");
    expect(tab()?.view).toBeUndefined();
    await comparisons[2]!.answer(works("three"));
    await drawings[3]!.answer();
    expect(said()).toEqual(["compared one prod", "comparing", "compared two prod", "comparing", "compared three null"]);
  });

  test("a closed tab is told nothing more", async () => {
    const { session, comparisons, said } = await shown();
    void session.compareAgain();
    session.close();
    said();
    await comparisons[1]!.answer(works("two"));
    session.replay();
    expect([said(), session.bundleRoot]).toEqual([[], undefined]);
  });
});

describe("the files the tab may open", () => {
  test("only the ones the comparison names, the old version from its commit", async () => {
    const { session } = await shown();
    expect(session.placeOf(at("new", "databricks.yml"))).toEqual({ bundleRoot: "/w/shop", file: "databricks.yml", oldCommit: undefined });
    expect(session.placeOf(at("old", "databricks.yml"))).toEqual({ bundleRoot: "/w/shop", file: "databricks.yml", oldCommit: "one" });
    expect(session.diffOf("src/one.py")).toEqual({ bundleRoot: "/w/shop", file: "src/one.py", oldCommit: "one" });
    expect(session.diffOf("mutators.py")).toBeDefined();
    for (const file of ["../../.ssh/id_rsa", path.resolve("/etc/hosts"), "resources/other.yml", ""]) expect([session.placeOf(at("new", file)), session.placeOf(at("old", file)), session.diffOf(file)]).toEqual([undefined, undefined, undefined]);
  });

  test("and the line a failed comparison names", async () => {
    const { session, comparisons, drawings } = await shown();
    void session.compareAgain();
    await comparisons[1]!.answer(fails({ code: "notLoaded", version: "old", message: "bad", location: at("old", "resources/bad.yml") }, "two"));
    expect(session.placeOf(at("old", "resources/bad.yml"))).toMatchObject({ oldCommit: "two" });
    expect(session.placeOf(at("new", "resources/bad.yml"))).toBeUndefined();
    void session.compareAgain();
    await comparisons[2]!.answer(works("three"));
    await drawings[1]!.answer();
    expect(session.placeOf(at("old", "resources/bad.yml"))).toBeUndefined();
  });
});
