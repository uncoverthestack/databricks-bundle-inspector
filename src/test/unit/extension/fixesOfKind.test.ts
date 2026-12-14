import { describe, expect, test } from "@jest/globals";
import { fixesOfKind, type StoredFix } from "../../../extension/quickFixes.js";

const fix = (kind: StoredFix["kind"], line: number, column: number | null = 5): StoredFix =>
  ({ kind, line, column: column ?? undefined, message: "m", title: "t", oldText: "a", newText: "b" });

describe("the fixes one Fix all covers (#985)", () => {
  test("every fix of that kind, across the bundle's files, and no other kind", () => {
    const fixes = new Map([
      ["file:///b/one.yml", [fix("notebook_missing_extension", 3), fix("missing_file", 4)]],
      ["file:///b/two.yml", [fix("notebook_missing_extension", 9)]],
    ]);
    expect(fixesOfKind(fixes, "notebook_missing_extension").map(({ file, fix: found }) => [file, found.line])).toEqual([
      ["file:///b/one.yml", 3],
      ["file:///b/two.yml", 9],
    ]);
  });
  test("two findings at one place count once", () => {
    const fixes = new Map([["file:///b/one.yml", [fix("missing_file", 3), fix("missing_file", 3)]]]);
    expect(fixesOfKind(fixes, "missing_file")).toHaveLength(1);
  });
  test("a fix with no column, which the menu never offers, is left out", () => {
    const fixes = new Map([["file:///b/one.yml", [fix("missing_file", 3, null), fix("missing_file", 4)]]]);
    expect(fixesOfKind(fixes, "missing_file").map(({ fix: found }) => found.line)).toEqual([4]);
  });
});
