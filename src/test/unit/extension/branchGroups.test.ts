import { describe, expect, test } from "@jest/globals";
import { branchGroups, isRejectedDependency, splitOperator } from "../../../webview/lib/branchGroups.js";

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

test("the operator's name comes from the task's op, not from the text (#977)", () => {
  expect(splitOperator("{{x}} >= 0 - Greater than or equal", "GREATER_THAN_OR_EQUAL")).toEqual({
    comparison: "{{x}} >= 0",
    operator: "Greater than or equal",
  });
  const literal = "x ${var.op} message - Equal to";
  expect(splitOperator(literal, "${var.op}")).toEqual({ comparison: literal, operator: undefined });
});

test("only the dependency a check rejects is marked, not the task's others (#977)", () => {
  const target = "resources.jobs.demo.tasks.sink";
  const edge = (gate: string, outcome?: string) => ({ source: `resources.jobs.demo.tasks.${gate}`, target, data: { outcome } });
  const issues = [{ kind: "invalid_outcome", taskId: target, dependency: { taskKey: "gate_a", outcome: "False" } }];
  expect(isRejectedDependency(issues, edge("gate_a", "False"))).toBe(true);
  expect(isRejectedDependency(issues, edge("gate_b", "${var.branch}"))).toBe(false);
  expect(isRejectedDependency(issues, edge("gate_a", "${var.branch}"))).toBe(false);
});
