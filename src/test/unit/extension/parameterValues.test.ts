import { describe, expect, it } from "@jest/globals";
import { classifyValue, effectiveParameters } from "../../../bundle/parameterValues.js";
import { buildTaskNodeData } from "../../../bundle/resources/task.js";

type Job = Array<{ name: string; default?: string }>;
function parameters(kind: "sql_task" | "notebook_task", task: Record<string, string>, job: Job = []) {
  const payload = kind === "sql_task" ? { file: { path: "/b/q.sql" }, parameters: task } : { notebook_path: "/b/n.py", base_parameters: task };
  return effectiveParameters(buildTaskNodeData({ [kind]: payload }, { parameters: job }, "job", "t", "/b"));
}

describe.each(["sql_task", "notebook_task"] as const)("effective parameter values, %s", (kind) => {
  it.each([
    ["an empty task value is known", { v: "" }, [], { state: "known", value: "" }],
    ["an empty job default is known", {}, [{ name: "v", default: "" }], { state: "known", value: "" }],
    ["a job parameter without a default is empty and wins", { v: "task" }, [{ name: "v" }], { state: "known", value: "" }],
    ["a job parameter wins on a shared name", { v: "task" }, [{ name: "v", default: "job" }], { state: "known", value: "job" }],
    ["a reference to a job parameter is filled", { v: "x_{{job.parameters.p}}" }, [{ name: "p", default: "d" }], { state: "known", value: "x_d" }],
    ["a run-time reference stays unknown", { v: "{{job.run_id}}" }, [], { state: "runtime", written: "{{job.run_id}}" }],
    ["a variable left in the value", { v: "${var.x}" }, [], { state: "unresolved", written: "${var.x}", reason: "variable", variable: "x" }],
    ["a variable left in a job default", {}, [{ name: "v", default: "${var.x}" }], { state: "unresolved", written: "${var.x}", reason: "variable", variable: "x" }],
    ["a job parameter the job doesn't have", { v: "{{job.parameters.nope}}" }, [], { state: "unresolved", written: "{{job.parameters.nope}}", reason: "unknown_job_parameter" }],
    ["a parameter nothing passes is not there", {}, [], undefined],
  ] as Array<[string, Record<string, string>, Job, object | undefined]>)("%s", (_name, task, job, expected) => {
    expect(parameters(kind, task, job).get("v")?.value).toEqual(expected);
  });

  it("says where the value comes from", () => {
    expect(parameters(kind, { v: "task" }, [{ name: "v", default: "job" }]).get("v")!.origin).toEqual({ kind: "job", jobParameter: "v", replacedTaskValue: "task" });
    const own = parameters(kind, { v: "{{job.parameters.p}}" }, [{ name: "p", default: "d" }]).get("v")!.origin;
    expect(own).toMatchObject({ kind: "task", jobParameter: "p" });
    expect(own.yamlPath).toContain(".v");
  });

  it("treats escaped $${var.x} as a known literal value, while catching unescaped ${var.y} beside it", () => {
    expect(classifyValue("$${var.x}")).toEqual({ state: "known", value: "$${var.x}" });
    expect(classifyValue("${var.x_${bundle.target}}")).toEqual({ state: "unresolved", written: "${var.x_${bundle.target}}", reason: "variable", variable: "x_${bundle.target}" });
    expect(classifyValue("$${var.x}-${var.y}")).toEqual({
      state: "unresolved",
      written: "$${var.x}-${var.y}",
      reason: "variable",
      variable: "y",
    });
    expect(parameters(kind, { v: "$${var.x}" }).get("v")?.value).toEqual({ state: "known", value: "$${var.x}" });
    expect(parameters(kind, { v: "$${var.x}" }).get("v")?.fromVariable).toBe(false);
  });
});
