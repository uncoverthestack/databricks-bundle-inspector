import { afterEach, beforeEach, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BranchStart } from "../../../bundle/diff/gitVersions.js";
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

function starts(answer: () => Promise<BranchStart>) {
  const counts = { asked: 0, changed: 0 };
  return { counts, starts: new BranchStarts(() => counts.changed++, () => (counts.asked++, answer())) };
}

test("outside a repository there is no row, and Git isn't asked", async () => {
  const { counts, starts: found } = starts(() => Promise.resolve({ branch: "main", leftIt: true }));
  expect(found.known(root)).toBeUndefined();
  await settle();
  expect(counts).toEqual({ asked: 0, changed: 0 });
});

test("a row shows at once, gets its branch when Git answers, and asks again only for another branch", async () => {
  checkOut("feat");
  let branch = "main";
  const { counts, starts: found } = starts(() => Promise.resolve({ branch, leftIt: true }));
  expect([found.known(root), found.known(root)]).toEqual([{ leftIt: false }, { leftIt: false }]);
  await settle();
  expect([found.known(root), counts]).toEqual([{ branch: "main", leftIt: true }, { asked: 1, changed: 1 }]);
  checkOut("other");
  branch = "develop";
  found.known(root);
  await settle();
  expect([found.known(root), counts]).toEqual([{ branch: "develop", leftIt: true }, { asked: 2, changed: 2 }]);
});

test("the tab asks each time, and the row changes only when the answer did", async () => {
  checkOut("feat");
  let branch = "main";
  const { counts, starts: found } = starts(() => Promise.resolve({ branch, leftIt: true }));
  await found.look(root);
  await found.look(root);
  expect(counts).toEqual({ asked: 2, changed: 1 });
  branch = "develop";
  expect(await found.look(root)).toMatchObject({ branch: "develop" });
  expect([found.known(root)?.branch, counts.changed]).toEqual(["develop", 2]);
});

test("without Git on the computer the row still opens the tab, which says why", async () => {
  checkOut("feat");
  const { counts, starts: found } = starts(() => Promise.reject(new Error("Git was not found")));
  expect(await found.look(root)).toBeUndefined();
  expect([found.known(root), counts.asked]).toEqual([{ leftIt: false }, 1]);
});
