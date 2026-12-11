import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";

// Which notebooks fail on a SQL warehouse: live, CLI v1.31.0, 2026-12-11, two runs each (#934).
const root = path.resolve(__dirname, "../../fixtures/warehouse-cells");
let found: InspectorIssue[];
beforeAll(async () => {
  const config = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
  found = buildInspectorIssues(graph, config, [], root).filter((issue) => issue.kind === "warehouse_notebook_not_sql");
});
const of = (task: string) =>
  found.filter((issue) => issue.taskName === task).map((issue) => `${path.basename(issue.file!)}:${issue.line} ${issue.title}`);
const title = (what: string, file: string) => `This ${what} cell in ${file} may fail the run: a SQL warehouse runs only SQL cells.`;

describe("warehouse_notebook_not_sql", () => {
  test.each([
    ["python_code", "python_code.py", 2, "Python"],
    ["comment_only", "comment_only.py", 7, "Python"],
    ["python_cell", "python_cell.sql", 7, "Python"],
    ["shell", "shell.sql", 6, "%sh"],
    ["pip", "pip.sql", 6, "%pip"],
    ["runs_python", "helper.py", 2, "Python"],
    ["loop", "python_code.py", 2, "Python"],
  ])("%s", (task, file, line, what) => {
    expect(of(task)).toEqual([`${file}:${line} ${title(what, file)}`]);
  });

  test("a Jupyter notebook's Python cell", () => {
    expect(of("jupyter")).toHaveLength(1);
  });

  test.each(["plain", "all_sql", "empty_cell", "titled_py", "titled_sql", "jupyter_empty", "no_warehouse"])(
    "near miss (warehouse_notebook_not_sql): %s is not reported", (task) => {
      expect(of(task)).toEqual([]);
    });
});
