import { describe, expect, it } from "@jest/globals";
import type { BundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { previewText } from "../../../bundle/sqlPreview.js";
import { buildTaskNodeData } from "../../../bundle/resources/task.js";
import { SqlPreviewIndex } from "../../../extension/sqlPreview.js";

// What Databricks ran for each, as `bundle validate` writes the job (CLI v1.30.0, serverless
// SQL warehouse, 2026-12-05, 2 runs each, issue 820).
function use(parameters: Record<string, string>, jobParameters: Array<{ name: string; default?: string }>) {
  const data = buildTaskNodeData(
    { sql_task: { file: { path: "/b/q.sql" }, parameters } },
    { parameters: jobParameters },
    "job",
    "t",
    "/b",
  );
  const index = new SqlPreviewIndex();
  index.set("/b", { nodes: [{ displayName: "t", taskData: data }] } as unknown as BundleGraph);
  return index.usesOf("/b/q.sql")[0]!;
}

describe("SQL preview values", () => {
  it.each([
    ["an empty task value is passed", { v: "" }, [], "''"],
    ["a job parameter without a default replaces the task value with an empty one", { v: "TASKVAL" }, [{ name: "v" }], "''"],
    ["a job parameter without a default and no task value is empty", {}, [{ name: "v" }], "''"],
    ["a task value naming a job parameter without a default is empty", { v: "{{job.parameters.p}}" }, [{ name: "p" }], "''"],
    ["a task value pointing at the same job parameter takes its default", { v: "{{job.parameters.v}}" }, [{ name: "v", default: "dev" }], "'dev'"],
    ["a parameter that isn't passed stays", {}, [], "{{v}}"],
  ] as Array<[string, Record<string, string>, Array<{ name: string; default?: string }>, string]>)("%s", (_name, task, job, expected) => {
    expect(previewText("{{v}}", use(task, job).values)).toBe(expected);
  });

  it("says the job's value replaces a different task value, not a reference to itself", () => {
    expect(use({ v: "TASKVAL" }, [{ name: "v", default: "dev" }]).values.get("v")!.source).toContain("used over the task's TASKVAL");
    for (const reference of ["{{job.parameters.v}}", "{{ job.parameters.v }}"]) {
      expect(use({ v: reference }, [{ name: "v", default: "dev" }]).values.get("v")!.source).toBe("job parameter");
    }
    expect(use({ v: "x_{{job.parameters.v}}" }, [{ name: "v", default: "dev" }]).values.get("v")!.source).toContain("used over");
  });
});
