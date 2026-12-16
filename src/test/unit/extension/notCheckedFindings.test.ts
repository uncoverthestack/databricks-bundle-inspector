import { describe, expect, test } from "@jest/globals";
import { CHECKS } from "../../../bundle/checkList.js";
import { PICK_TARGET_IN_GRAPH } from "../../../bundle/issues.js";
import {
  countNotChecked,
  countProblems,
  isNotChecked,
  NOT_CHECKED_STEP_TEXT,
  notCheckedLine,
  notCheckedStep,
  notCheckedSubject,
  pickTargetLine,
  withoutPickTarget,
} from "../../../bundle/notCheckedFindings.js";
import { buildNotCheckedItems, taskNotChecked } from "../../../webview/lib/notCheckedItems.js";

const NOT_CHECKED = ["path_not_checked", "environments_not_checked", "parameters_not_checked", "check_incomplete", "unknown_task_type", "job_only_in_target"];

describe("what wasn't checked is not a problem (#979)", () => {
  test.each(NOT_CHECKED)("%s says what wasn't checked", (kind) => {
    expect(isNotChecked({ kind })).toBe(true);
    expect(notCheckedSubject(kind)).not.toBe("Not checked");
  });

  test("a mistake in the bundle, and a finding with no code, are not", () => {
    expect(isNotChecked({ kind: "missing_file" })).toBe(false);
    expect(isNotChecked({ kind: "parameter_not_read" })).toBe(false);
    expect(isNotChecked({})).toBe(false);
  });

  // A new coverage code must be placed on purpose: with these, or with the two that stay problems.
  test("every coverage code in the check list is either here or stays a problem", () => {
    const coverage = Object.entries(CHECKS).filter(([, info]) => "stops" in info && info.stops === "coverage").map(([kind]) => kind);
    expect(coverage.sort()).toEqual([...NOT_CHECKED, "file_scan_failed", "inspector_check_failed"].sort());
    expect(isNotChecked({ kind: "file_scan_failed" })).toBe(false);
    expect(isNotChecked({ kind: "inspector_check_failed" })).toBe(false);
  });
});

describe("the next step", () => {
  test("a variable or a target-only job: pick a target, in the preview only", () => {
    for (const kind of ["path_not_checked", "environments_not_checked", "job_only_in_target"]) {
      expect(notCheckedStep(kind, false)).toBe("pick_target");
      // Still unresolved with a target picked: no step is confirmed to work.
      expect(notCheckedStep(kind, true)).toBeUndefined();
    }
  });

  test("names set at run time and an unknown task type: nothing to do", () => {
    expect(NOT_CHECKED_STEP_TEXT[notCheckedStep("parameters_not_checked", false)!]).toBe("Nothing to do; only a run shows this");
    expect(NOT_CHECKED_STEP_TEXT[notCheckedStep("unknown_task_type", true)!]).toBe("Nothing to do; the inspector doesn't support it yet");
  });

  test("an incomplete upload or sync check promises no step", () => {
    expect(notCheckedStep("check_incomplete", false)).toBeUndefined();
  });
});

describe("the count and its line", () => {
  const found = [
    { kind: "path_not_checked" }, { kind: "environments_not_checked" }, { kind: "parameters_not_checked" },
    { kind: "missing_file" }, { kind: "parameter_not_read" },
  ];

  test("counts what a target would check apart from the rest, and no problems or notes", () => {
    expect(countNotChecked(found, false)).toEqual({ pickTarget: 2, other: 1 });
    expect(countNotChecked(found, true)).toEqual({ pickTarget: 0, other: 3 });
  });

  test("leads with the action, alone or with others", () => {
    expect(notCheckedLine({ pickTarget: 2, other: 0 })).toBe("Pick a target to check 2 more");
    expect(notCheckedLine({ pickTarget: 2, other: 1 })).toBe("Pick a target to check 2 more");
  });

  test("with nothing to do in the editor, says how many, and the status bar says nothing", () => {
    expect(notCheckedLine({ pickTarget: 0, other: 1 })).toBe("1 can't be checked here");
    expect(pickTargetLine({ pickTarget: 0, other: 1 })).toBeUndefined();
  });

  test("a fully read bundle has no line", () => {
    expect(notCheckedLine({ pickTarget: 0, other: 0 })).toBeUndefined();
    expect(notCheckedLine(undefined)).toBeUndefined();
  });
});

describe("the graph's rows", () => {
  const graph = {
    nodes: [
      { id: "job:a", nodeType: "job" },
      { id: "task:a.load", nodeType: "task", parentId: "job:a", displayName: "load" },
      { id: "task:b.other", nodeType: "task", parentId: "job:b", displayName: "other" },
    ],
    edges: [],
  } as never;
  const path = { id: "p", kind: "path_not_checked", severity: "info", taskId: "task:a.load", taskName: "load", title: `Not checked: "x" uses a variable, so the file isn't known yet. ${PICK_TARGET_IN_GRAPH}`, file: "/b/job.yml", line: 7 };
  const widgets = { id: "w", kind: "parameters_not_checked", severity: "info", taskId: "task:a.load", taskName: "load", title: 'Not checked whether the notebook uses "a": it reads widgets by names only known at runtime.' };
  const elsewhere = { id: "o", kind: "unknown_task_type", severity: "info", taskId: "task:b.other", title: "Task type not recognised by the inspector" };

  test("drops the closing sentence the row's own step replaces, and only that", () => {
    expect(withoutPickTarget(path.title)).toBe('Not checked: "x" uses a variable, so the file isn\'t known yet.');
    expect(withoutPickTarget(widgets.title)).toBe(widgets.title);
  });

  test("a job's list holds its own tasks, with no severity and each row's step", () => {
    const items = buildNotCheckedItems(graph, { id: "job:a" }, [path, widgets, elsewhere], false);
    expect(items.map((item) => [item.id, item.severity, item.step])).toEqual([
      ["p", undefined, "Pick a target"],
      ["w", undefined, "Nothing to do; only a run shows this"],
    ]);
    expect(buildNotCheckedItems(graph, null, [path, widgets, elsewhere], false)).toHaveLength(3);
  });

  test("a task's rows name what wasn't checked, never a bare \"Not checked\"", () => {
    expect(taskNotChecked("task:a.load", [path, widgets, elsewhere], false).map((item) => [item.subject, item.step, item.location])).toEqual([
      ["File not checked", "Pick a target", "job.yml:7"],
      ["Parameters not checked", "Nothing to do; only a run shows this", null],
    ]);
  });

  test("with a target picked, a path that is still a variable gets no step", () => {
    expect(taskNotChecked("task:a.load", [path], true)[0]?.step).toBeUndefined();
  });
});

describe("the problem count sent with a check (#1084)", () => {
  test("counts errors and warnings only, as the Problems panel does", () => {
    const findings = [
      { kind: "missing_file", severity: "error" },
      { kind: "parameter_name_case", severity: "warning" },
      { kind: "unused_parameter", severity: "info" },
      { kind: "path_not_checked", severity: "info" },
      { kind: "parameters_not_checked", severity: "warning" },
    ];
    expect(countProblems(findings)).toBe(2);
  });

  test("a finding with no severity counts, as VS Code shows it as a warning", () => {
    expect(countProblems([{ kind: "missing_file" }])).toBe(1);
  });

  test("nothing found is zero", () => {
    expect(countProblems([])).toBe(0);
  });
});
