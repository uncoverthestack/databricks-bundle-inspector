import { describe, expect, test } from "@jest/globals";
import type { InspectorIssue } from "../../../bundle/issues.js";
import { oncePerNotebookLine } from "../../../bundle/repeatedFindings.js";

const finding = (task: string, over: Partial<InspectorIssue> = {}): InspectorIssue => ({
  id: `run-target:resources.jobs.j.tasks.${task}:/b/helper.py:2`,
  kind: "run_target_not_found",
  severity: "error",
  title: '%run target "./utill" may not exist.',
  file: "/b/helper.py",
  line: 2,
  taskId: `resources.jobs.j.tasks.${task}`,
  taskName: task,
  ...over,
});

describe("one mistake in a shared notebook is listed once (#935)", () => {
  test("three tasks give one finding, which names all three and no single one", () => {
    const listed = oncePerNotebookLine([finding("a"), finding("b"), finding("c")]);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ line: 2, tasks: ["a", "b", "c"] });
    expect(listed[0]).not.toHaveProperty("taskName");
    expect(listed[0]).not.toHaveProperty("taskId");
  });

  test("a single finding is unchanged, and the findings given are not changed", () => {
    const given = [finding("a"), finding("b")];
    const copy = structuredClone(given);
    oncePerNotebookLine(given);
    expect(given).toEqual(copy);
    expect(oncePerNotebookLine([given[0]!])).toEqual([given[0]]);
  });

  test("another line, file or message stays apart, and the order is kept", () => {
    const given = [finding("a"), finding("b", { line: 3 }), finding("c", { file: "/b/other.py" }), finding("d", { title: "Another." })];
    expect(oncePerNotebookLine(given)).toEqual(given);
  });

  test("findings about each task stay apart, even with the same words on the same line", () => {
    const widget = (task: string) => finding(task, { id: `widget:${task}`, kind: "widget_not_set" });
    expect(oncePerNotebookLine([widget("a"), widget("b")])).toHaveLength(2);
  });
});
