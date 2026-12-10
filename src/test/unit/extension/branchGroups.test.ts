import { describe, expect, test } from "@jest/globals";
import { branchGroups } from "../../../webview/lib/branchGroups.js";

describe("an If/else task's dependents by branch (#977)", () => {
  test("grouped in a fixed order, with only rejected outcomes marked broken", () => {
    const groups = branchGroups([
      { name: "unjudged", outcome: "${var.x}", broken: false },
      { name: "none", broken: true },
      { name: "typo", outcome: "False", broken: true },
      { name: "both", outcome: "false", broken: false },
      { name: "both", outcome: "true", broken: false },
    ]);
    expect(groups.map((group) => [group.title, group.broken, group.items.map((item) => item.name)])).toEqual([
      ["If True", false, ["both"]],
      ["If False", false, ["both"]],
      ["Invalid outcome", true, ["typo"]],
      ["No outcome", true, ["none"]],
      ["Other outcome", false, ["unjudged"]],
    ]);
  });

  test("no dependents, no groups", () => {
    expect(branchGroups([])).toEqual([]);
  });
});
