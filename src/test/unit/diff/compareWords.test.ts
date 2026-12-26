import { describe, expect, test } from "@jest/globals";
import type { CannotCompare, NotAnalyzed } from "../../../bundle/diff/bundleDiff.js";
import { needsBranch, oldVersionWords, onlyThereWords, versusWords } from "../../../shared/comparedWith.js";
import { cannotCompareWords, listed, noChangesWords, notComparedNotes } from "../../../bundle/diff/words/compareWords.js";
import type { ComparedWith } from "../../../shared/changesMessages.js";

const FROM_MAIN: ComparedWith = { choice: "start", branch: "main", startBranch: "main", leftIt: true };

describe("what the bundle is compared with", () => {
  test.each<[ComparedWith, string | undefined, string]>([
    [FROM_MAIN, "vs main", "where your branch left main"],
    [{ choice: "branch", branch: "develop", leftIt: true }, "vs develop", "where your branch left develop"],
    // On main itself, or with no branch checked out.
    [{ choice: "start", branch: "origin/main" }, "vs origin/main", "the last commit shared with origin/main"],
    [{ choice: "lastCommit" }, "vs last commit", "your last commit"],
    [{ choice: "start" }, undefined, "where your branch started"],
  ])("%j", (comparedWith, label, words) => {
    expect([versusWords(comparedWith), oldVersionWords(comparedWith)]).toEqual([label, words]);
  });
});

test("work only the picked branch has is counted, with the branch to switch to and, when that alone wouldn't show it, what to compare with", () => {
  const picked = { choice: "branch", branch: "example/work", current: "main" } as const;
  const said = (comparedWith: ComparedWith) => onlyThereWords(comparedWith)?.map((part) => (typeof part === "string" ? part : `<${part.branch}>`)).join("");
  expect(said({ ...picked, onlyThere: { commits: 5, showsThere: true } })).toBe("<example/work> is 5 commits ahead for this bundle. Switch to it to see them.");
  expect(said({ ...picked, onlyThere: { commits: 1, showsThere: true } })).toBe("<example/work> is 1 commit ahead for this bundle. Switch to it to see what changed.");
  expect(said({ choice: "branch", branch: "main", current: "work", onlyThere: { commits: 2, showsThere: false } })).toBe("<main> is 2 commits ahead for this bundle. Switch to it and compare it with <work> to see them.");
  // No branch checked out: there is one to switch to, and none to compare with.
  expect(said({ choice: "branch", branch: "dev", onlyThere: { commits: 2, showsThere: true } })).toBe("<dev> is 2 commits ahead for this bundle. Switch to it to see them.");
  expect([said({ choice: "branch", branch: "main", onlyThere: { commits: 2, showsThere: false } }), said(picked), said({ choice: "start" })]).toEqual([undefined, undefined, undefined]);
});

describe("why nothing could be compared", () => {
  const REASONS: CannotCompare[] = [
    { code: "noCli", message: "Not found. Install it." },
    { code: "cliTooOld", version: "v1.22.0", needed: "v1.26.0" },
    { code: "cliTooOld", needed: "v1.26.0" },
    { code: "noGit", message: "fatal: not a git repository" },
    { code: "noCommits" },
    { code: "noBranch", lastCommit: "c" },
    { code: "noBranch", branch: "develop", lastCommit: "c" },
    { code: "noCommonCommit", branch: "main", lastCommit: "c" },
    { code: "noBundle", version: "old" },
    { code: "noBundle", version: "old", movedFrom: ["etl/databricks.yml"] },
    { code: "noBundle", version: "new" },
    { code: "file", file: "databricks.yml", reason: "ignoredByGit" },
    { code: "notLoaded", version: "new", message: "yaml: line 3", location: { version: "new", file: "a.yml", line: 3, column: 1 } },
    { code: "notLoaded", version: "old", message: "yaml: line 3" },
    { code: "preinitScript", version: "new" },
    { code: "preinitScript", version: "old" },
  ];

  test.each(REASONS.map((reason) => [reason] as const))("%j says what happened and what to do", (reason) => {
    for (const comparedWith of [FROM_MAIN, { choice: "lastCommit" } as const, { choice: "start" } as const]) {
      const { title, next, offers } = cannotCompareWords(reason, comparedWith);
      for (const text of [title, next]) {
        expect(text).toMatch(/^(?:[A-Z]|databricks\.yml ).*[.]$/s);
        expect(text).not.toMatch(/undefined|\bin where\b|\.\.|[—–]/);
      }
      // What was just tried is not offered again; another branch always can be.
      expect(offers.filter((choice) => choice !== "branch")).not.toContain(comparedWith.choice);
    }
  });

  test("something else is offered only when it can help", () => {
    const offersOf = (reason: CannotCompare) => cannotCompareWords(reason, FROM_MAIN).offers;
    expect(REASONS.filter((reason) => offersOf(reason).length > 0).map((reason) => ("version" in reason ? `${reason.code} ${reason.version}` : reason.code))).toEqual([
      "noBranch", "noBranch", "noCommonCommit", "noBundle old", "noBundle old", "notLoaded old", "preinitScript old",
    ]);
  });

  test("the branch it is compared with by itself is offered only when there is one", () => {
    expect(cannotCompareWords({ code: "noBundle", version: "old" }, { choice: "lastCommit" }).offers).toEqual(["branch"]);
    expect(cannotCompareWords({ code: "noBundle", version: "old" }, { choice: "lastCommit", startBranch: "trunk" }).offers).toEqual(["start", "branch"]);
  });

  test("without a main or master the branches there are can be picked, and that is no fault", () => {
    const unknown: ComparedWith = { choice: "start", leftIt: false, others: ["trunk", "develop"] };
    expect([needsBranch(unknown), needsBranch(FROM_MAIN), needsBranch({ choice: "start" })]).toEqual([true, false, false]);
    expect(cannotCompareWords({ code: "noBranch", lastCommit: "c" }, unknown)).toEqual({
      title: "Pick a branch to compare with.",
      next: "This repository has no main or master branch.",
      offers: ["branch", "lastCommit"],
      branches: ["trunk", "develop"],
    });
    expect(cannotCompareWords({ code: "noBranch", branch: "gone", lastCommit: "c" }, { choice: "branch", branch: "gone", others: ["trunk"] })).toMatchObject({ title: "Branch gone was not found.", branches: ["trunk"] });
  });

  test("a new bundle is said to be new, with where it wasn't", () => {
    expect(cannotCompareWords({ code: "noBundle", version: "old" }, FROM_MAIN).next).toBe("There was no databricks.yml where your branch left main, so everything in it is added.");
    expect(cannotCompareWords({ code: "noBundle", version: "old" }, { choice: "lastCommit" }).next).toBe("There was no databricks.yml in your last commit, so everything in it is added.");
  });
});

describe("a bundle that may have moved (#1261)", () => {
  const titleOf = (...movedFrom: string[]) => cannotCompareWords({ code: "noBundle", version: "old", movedFrom }, FROM_MAIN).title;

  test("is never said to be new, and names where it may come from", () => {
    expect(cannotCompareWords({ code: "noBundle", version: "old", movedFrom: ["etl/databricks.yml"] }, FROM_MAIN)).toMatchObject({
      title: "This bundle may have moved from etl/databricks.yml.",
      next: "What changed in it isn't shown. Check for removed resources: the next deploy may delete them.",
    });
    expect(titleOf("a/databricks.yml", "b/databricks.yml")).toBe("This bundle may have moved from a/databricks.yml or b/databricks.yml.");
    expect(titleOf("a", "b", "c", "d", "e")).toBe("This bundle may have moved from a, b, c or 2 more.");
  });
});

describe("what was not compared", () => {
  const ALL: NotAnalyzed[] = [
    { code: "codeFiles", files: [{ file: "src/a.py", change: "changed" }, { file: "src/b.py", change: "removed" }] },
    { code: "oldNameInCode", resources: [{ type: "schemas", key: "raw" }] },
    { code: "pythonCode", changedFiles: ["resources/x.py"], versions: ["old", "new"] },
    { code: "file", file: "big.yml", reason: "tooLarge" },
    { code: "cliWarning", message: "unknown field: tsks", versions: ["old"] },
    { code: "secretValue", resource: { type: "secrets", key: "k" } },
    { code: "needsSignIn", reference: "${workspace.current_user.short_name}", resources: [{ type: "jobs", key: "a" }] },
    { code: "needsSignIn", reference: "${var.warehouse}", resources: [{ type: "jobs", key: "a" }] },
  ];
  const texts = (...given: Parameters<typeof notComparedNotes>) => notComparedNotes(...given).map(({ text }) => text);

  test("each has a line, and values that need a sign-in share one", () => {
    expect(texts(ALL)).toEqual([
      "2 code files changed that no resource names. Code that runs may still use them:",
      "Notebooks and other files may still use the old name of schema raw. Search for it there.",
      "Resources this bundle defines in Python are not shown. Its Python changed:",
      "big.yml: it is too large.",
      "The Databricks CLI left a setting out of the old version: unknown field: tsks",
      "Only known at deploy: the value of secret k.",
      "Only known after signing in: ${workspace.current_user.short_name} and ${var.warehouse}.",
    ]);
  });

  test("a job that runs from a Git repository is named beside the code files", () => {
    const from = (...keys: string[]) => texts([{ code: "gitSource", resources: keys.map((key) => ({ type: "jobs", key })) }], "code");
    expect(from("a")).toEqual(["Job a runs files from a Git repository, not the ones here."]);
    expect(from("a", "b")).toEqual(["Job a and job b run files from a Git repository, not the ones here."]);
  });

  test("one kind of change lists only its own", () => {
    expect(texts(ALL, "code")).toEqual(["2 code files changed that no resource names. Code that runs may still use them:"]);
    expect(texts(ALL, "names")).toHaveLength(1);
    expect(texts(ALL, "compute")).toEqual([]);
    expect(texts(ALL, "settings")).toEqual([]);
  });

  test("nothing changed is only said when nothing can have", () => {
    expect(noChangesWords([], false)).toBe("No settings changed");
    expect(noChangesWords(ALL.slice(0, 2), false)).toBe("No settings changed");
    expect(noChangesWords(ALL.slice(5), false)).toBe("No settings changed");
    for (const entry of ALL.slice(2, 5)) expect(noChangesWords([entry], false)).toBe("No changes found in what was compared");
    expect(noChangesWords([], true)).toBe("No changes here");
  });

  test("a long list of names is cut", () => {
    expect([[], ["a"], ["a", "b"], ["a", "b", "c", "d"], ["a", "b", "c", "d", "e"]].map((names) => listed(names, "and"))).toEqual(["", "a", "a and b", "a, b, c and d", "a, b, c and 2 more"]);
  });
});
