import { describe, expect, test } from "@jest/globals";
import { issueLines } from "../../../bundle/issueMessage.js";
import { buildIssueItems } from "../../../webview/lib/issueItems.js";
import { buildNotCheckedItems } from "../../../webview/lib/notCheckedItems.js";
import { summarizeTaskIssues, type TaskIssue } from "../../../webview/lib/taskIssues.js";

/**
 * Which half of a finding a list shows first. Its second line is grey and cut at the edge, so an
 * alert's row read "Columns: Total" and hid that the alert may fail.
 */

const noGraph = { nodes: [], edges: [] };
const row = (issue: Partial<TaskIssue>) => {
  const [item] = buildIssueItems(noGraph, null, null, null, null, [{ id: "a", severity: "warning", ...issue }]);
  return { title: item?.title, subtitle: item?.subtitle };
};

describe("a finding's two lines in a list", () => {
  // The titles and details of the checks themselves.
  test.each([
    ["alert_column_not_found", 'The alert\'s query may not return a column named "total", so the alert may fail when it runs. Did you mean "Total"?', "Columns: Total"],
    ["pipeline_setting_not_set", '"region" may not be set. Pipeline "orders" doesn\'t have it under configuration, so the run may fail.', "Also read at src/regions.sql:6"],
    ["variable_reference_loop", "Variables refer to each other in a loop: loop_a → loop_b → loop_a.", "loop_b"],
    ["wheel_artifact_without_build", 'Wheel artifact "etl" needs a build command. Its project has pyproject.toml and no setup.py.', 'Applies to target "prod".'],
    ["unsupported_pipeline_file", 'Add "src/a.txt" to sync.exclude: deployed under "src/**", it may fail the pipeline, which only takes .py and .sql files.', "src/a.txt"],
  ])("%s: a title that says the whole problem comes first", (kind, title, detail) => {
    expect(row({ kind, title, detail })).toEqual({ title, subtitle: detail });
  });

  test.each([
    ["missing_file", "File not found", "./gone.py"],
    ["unresolved_variable", "Unresolved variable", "catalgo"],
    ["missing_pipeline_source", "Pipeline source folder has no files", "../src/empty/**"],
    ["unknown_or_deprecated_field", "Unknown or deprecated field", "bogus_field"],
  ])("%s: a title that is only a label comes after what it is about", (kind, title, detail) => {
    expect(row({ kind, title, detail })).toEqual({ title: detail, subtitle: title });
  });

  test("a task's finding says the problem, then its task and the detail", () => {
    const title = "Task has source: GIT, but its job has no git_source, so deploy may fail.";
    const issue = { id: "a", kind: "git_source_not_recommended", severity: "error", title, taskId: "t", taskName: "load" };
    expect(row({ ...issue, detail: "./load.py" })).toEqual({ title, subtitle: "load · ./load.py" });
    expect(row({ ...issue, title: "File not found", detail: "./load.py" })).toEqual({ title: "./load.py", subtitle: "load" });
    expect(row(issue)).toEqual({ title, subtitle: "load" });
    // Its details panel shows both in full, in the same order.
    expect(summarizeTaskIssues({ id: "t" } as never, null, null, [{ ...issue, detail: "./load.py" }])[0]).toMatchObject({ title, detail: "./load.py" });
  });

  test("what wasn't checked says so, not only the file", () => {
    const title = 'Not checked: all files uploaded by "src/**". The folder could not be read.';
    const [item] = buildNotCheckedItems(noGraph, null, [{ id: "a", kind: "check_incomplete", severity: "info", title, detail: "/bundle/src/deep" }], true);
    expect(item?.title).toContain('all files uploaded by "src/**"');
  });

  test("one line stays one line", () => {
    expect(issueLines({ title: "The bundle has no name." })).toEqual({ main: "The bundle has no name." });
    expect(issueLines({ title: "Same", detail: "Same" })).toEqual({ main: "Same" });
    expect(issueLines({ detail: "Only a detail" })).toEqual({ main: "Only a detail" });
  });
});
