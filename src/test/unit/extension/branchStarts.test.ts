import { afterEach, beforeEach, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BranchStart, PickedBranch } from "../../../bundle/diff/gitVersions.js";
import { BranchStarts } from "../../../extension/branchStarts.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "dbi-starts-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const checkOut = (branch: string) => {
  mkdirSync(path.join(root, ".git"), { recursive: true });
  writeFileSync(path.join(root, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

function starts(answer: () => Promise<BranchStart>, pick: { branch?: PickedBranch; exists: boolean; isCheckedOut?: boolean } = { exists: false }) {
  const counts = { asked: 0, changed: 0 };
  return {
    counts,
    starts: new BranchStarts({
      onChange: () => counts.changed++,
      pickedBranch: () => pick.branch,
      branchStart: () => (counts.asked++, answer()),
      commitOf: () => Promise.resolve(pick.exists ? "c" : undefined),
      onPickedBranch: () => Promise.resolve(pick.isCheckedOut ? { cameFrom: MAIN } : undefined),
    }),
  };
}
const MAIN = { name: "main", ref: "refs/heads/main", isOnServer: false };
const from = (branch: string): BranchStart => ({ branch, leftIt: true, others: [] });

test("outside a repository there is no row, and Git isn't asked", async () => {
  const { counts, starts: found } = starts(() => Promise.resolve(from("main")));
  expect(found.known(root)).toBeUndefined();
  await settle();
  expect(counts).toEqual({ asked: 0, changed: 0 });
});

test("a row shows at once, gets its branch when Git answers, and asks again only for another branch", async () => {
  checkOut("feat");
  let branch = "main";
  const { counts, starts: found } = starts(() => Promise.resolve(from(branch)));
  expect([found.known(root), found.known(root)]).toEqual([{}, {}]);
  await settle();
  expect([found.known(root), counts]).toEqual([{ start: from("main") }, { asked: 1, changed: 1 }]);
  checkOut("other");
  branch = "develop";
  found.known(root);
  await settle();
  expect([found.known(root), counts]).toEqual([{ start: from("develop") }, { asked: 2, changed: 2 }]);
});

test("the tab asks each time, and the row changes only when the answer did", async () => {
  checkOut("feat");
  let branch = "main";
  const { counts, starts: found } = starts(() => Promise.resolve(from(branch)));
  await found.look(root);
  await found.look(root);
  expect(counts).toEqual({ asked: 2, changed: 1 });
  branch = "develop";
  expect(await found.look(root)).toMatchObject({ branch: "develop" });
  expect([found.known(root)?.start?.branch, counts.changed]).toEqual(["develop", 2]);
});

test("without Git on the computer the row still opens the tab, which says why", async () => {
  checkOut("feat");
  const { counts, starts: found } = starts(() => Promise.reject(new Error("Git was not found")));
  expect(await found.look(root)).toBeUndefined();
  expect([found.known(root), counts.asked]).toEqual([{}, 1]);
});

test("a slow answer for the pick before never replaces the new one", async () => {
  checkOut("feat");
  const pick: { branch?: PickedBranch; exists: boolean } = { branch: { name: "one", ref: "refs/heads/one" }, exists: true };
  const answers: ((start: BranchStart) => void)[] = [];
  const { starts: found } = starts(() => new Promise((resolve) => answers.push(resolve)), pick);
  const slow = found.look(root);
  pick.branch = { name: "two", ref: "refs/heads/two" };
  const quick = found.look(root);
  answers[1]!(from("main"));
  await quick;
  answers[0]!(from("main"));
  expect(await slow).toEqual(from("main"));
  expect(found.known(root)?.picked?.name).toBe("two");
});

test("the picked branch shows while it exists", async () => {
  checkOut("feat");
  const pick = { branch: { name: "dev", ref: "refs/heads/dev" }, exists: true, isCheckedOut: false };
  const { counts, starts: found } = starts(() => Promise.resolve(from("main")), pick);
  await found.look(root);
  expect(found.known(root)).toEqual({ start: from("main"), picked: pick.branch });
  pick.isCheckedOut = true;
  await found.look(root);
  expect(found.known(root)).toEqual({ start: from("main"), picked: pick.branch, onPicked: { cameFrom: MAIN } });
  pick.exists = false;
  await found.look(root);
  expect([found.known(root), counts.changed]).toEqual([{ start: from("main") }, 3]);
});
