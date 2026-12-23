import { describe, expect, test } from "@jest/globals";
import type { ChangesMessage, ComparedWith } from "../../../shared/changesMessages.js";
import { isChangesMessage, nextChanges, type ComparedMessage } from "../../../webview/lib/changesView.js";

const about = (comparedWith: ComparedWith, bundleRoot = "/shop") => ({ type: "bundleChanges" as const, bundleRoot, bundleName: "shop", comparedWith });
const MAIN: ComparedWith = { choice: "start", branch: "main" };
const compared = { ...about(MAIN), state: "compared", target: null } as ComparedMessage;
const comparing = (comparedWith: ComparedWith, bundleRoot?: string): ChangesMessage => ({ ...about(comparedWith, bundleRoot), state: "comparing" });

describe("the last comparison that worked", () => {
  const before = nextChanges(undefined, compared);

  test("stays while the same one is done again, or fails", () => {
    expect(before).toEqual({ latest: compared, view: compared });
    for (const message of [comparing(MAIN), comparing({ choice: "start" }), { ...about(MAIN), state: "failed", message: "x" } as const]) {
      expect(nextChanges(before, message)).toEqual({ latest: message, view: compared });
    }
  });

  test.each([
    ["another bundle", comparing(MAIN, "/other")],
    ["another choice", comparing({ choice: "lastCommit" })],
    ["another branch", comparing({ choice: "start", branch: "develop" })],
  ])("is dropped for %s", (_name, message) => {
    expect(nextChanges(before, message)).toEqual({ latest: message });
  });
});

test("only a whole message of this tab is drawn", () => {
  expect(isChangesMessage(compared)).toBe(true);
  for (const other of [null, "text", { type: "bundleData" }, { ...compared, state: "other" }, { ...compared, comparedWith: null }, { ...compared, bundleRoot: 1 }]) {
    expect(isChangesMessage(other)).toBe(false);
  }
});
