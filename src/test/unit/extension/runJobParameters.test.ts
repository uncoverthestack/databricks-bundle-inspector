import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

const ROOT = path.resolve("src/test/fixtures/run-job-parameters");
const CODE = "run_job_parameter_not_declared";
async function inspect() {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await extractBundleGraph(bundle, ROOT);
  return { graph, issues: buildInspectorIssues(graph, bundle, [], ROOT) };
}

describe("Run Job source parameters", () => {
  test("missing source names are information, also in loops and when supplied at runtime", async () => {
    const { issues, graph } = await inspect();
    const findings = issues.filter((issue) => issue.kind === CODE);
    expect(findings.map((issue) => issue.taskId?.split(".")[2]).sort()).toEqual([
      "unknown_reference", "source_case", "embedded_missing", "spaced_missing", "bracket_missing",
      "child_only_source", "plain_child_missing", "no_parent_missing", "loop_unknown_reference",
      "loop_child_only", "loop_spaced_missing", "runtime_added_source", "runtime_added_typo", "runtime_added_loop",
    ].sort());
    for (const issue of findings) {
      expect(issue.severity).toBe("info");
      expect(issue.title).toContain("may be supplied at runtime");
      expect(issue.fixHint).toContain("If it is missing");
      expect(issue.fixHint).not.toContain("Deploy fails");
      expect(graph.nodes.some((node) => node.id === issue.taskId)).toBe(true);
      const line = readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1];
      expect(line).toMatch(/\{\{\s*job\.parameters\./);
    }
    // The one error is wrong_namespace's {{job.parameter.typo}} (#790), tested below.
    expect(issues.filter((issue) => issue.severity === "error" && issue.kind !== "run_job_parameter_singular")).toEqual([]);
  });

  test("near miss (run_job_parameter_not_declared): declared names, extra keys and other references stay quiet", async () => {
    const { issues } = await inspect();
    const controls = ["control", "unknown_key", "defaults", "literal_extra", "destination_case",
      "embedded_control", "spaced_control", "bracket_control", "empty_value", "literal_braces",
      "wrong_namespace", "runtime_override", "plain_child_extra", "no_parent_control", "precedence",
      "loop_control", "loop_unknown_key", "loop_input"];
    expect(issues.filter((issue) => issue.kind === CODE && controls.includes(issue.taskId?.split(".")[2] ?? ""))).toEqual([]);
  });

  test("repeated names in one task are reported once, on the passed value", async () => {
    const { issues } = await inspect();
    const findings = issues.filter((issue) => issue.kind === CODE && issue.taskId === "resources.jobs.unknown_reference.tasks.call");
    expect(findings).toHaveLength(1);
    expect(readFileSync(findings[0]!.file!, "utf8").split(/\r?\n/)[findings[0]!.line! - 1]).toContain('"again": "{{job.parameters.typo}}"');
  });
});

describe("Run Job values written {{job.parameter.x}}, without the s (#790)", () => {
  const SINGULAR = "run_job_parameter_singular";
  const SINGULAR_ROOT = path.resolve("src/test/fixtures/run-job-parameter-singular");
  async function singular() {
    const bundle = JSON.parse(readFileSync(path.join(SINGULAR_ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await extractBundleGraph(bundle, SINGULAR_ROOT);
    return buildInspectorIssues(graph, bundle, [], SINGULAR_ROOT).filter((issue) => issue.kind === SINGULAR);
  }

  test("each form that failed live is an error on the passed value, pointing to {{job.parameters.<name>}}", async () => {
    const findings = await singular();
    expect(findings.map((issue) => issue.taskId).sort()).toEqual([
      "resources.jobs.declared_name.tasks.call",
      "resources.jobs.embedded.tasks.call",
      "resources.jobs.loop.tasks.loop",
      "resources.jobs.undeclared_name.tasks.call",
    ]);
    for (const finding of findings) {
      expect(finding.severity).toBe("error");
      expect(finding.title).toMatch(/to \{\{job\.parameters\.(source|typo)\}\}/);
      expect(finding.fixHint).toContain("Unexpected error while resolving references");
      expect(readFileSync(finding.file!, "utf8").split(/\r?\n/)[finding.line! - 1]).toMatch(/env: ".*\{\{job\.parameter\./);
    }
    expect(findings.find((issue) => issue.taskId === "resources.jobs.loop.tasks.loop")!.title).toContain('task "call_inner"');
  });

  test("the #789 matrix's wrong_namespace case is reported too", async () => {
    const { issues } = await inspect();
    expect(issues.filter((issue) => issue.kind === SINGULAR).map((issue) => issue.taskId)).toEqual(["resources.jobs.wrong_namespace.tasks.call"]);
  });

  test("near miss (run_job_parameter_singular): {{job.parameters.x}}, {{not_a_reference}} and untested forms stay quiet", async () => {
    const quiet = ["control", "literal_braces", "spaced_untested", "notebook_field_untested"];
    expect((await singular()).filter((issue) => quiet.includes(issue.taskId?.split(".")[2] ?? ""))).toEqual([]);
  });
});

describe("Run Job values with a dotted job parameter name (#939)", () => {
  const DOT = "run_job_parameter_reference_with_dot";
  const DOT_ROOT = path.resolve("src/test/fixtures/run-job-parameter-dot");
  async function dotIssues() {
    const bundle = JSON.parse(readFileSync(path.join(DOT_ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const graph = await extractBundleGraph(bundle, DOT_ROOT);
    return buildInspectorIssues(graph, bundle, [], DOT_ROOT);
  }

  test("declared, undeclared, embedded and loop forms are run errors on the passed value", async () => {
    const issues = await dotIssues();
    const findings = issues.filter((issue) => issue.kind === DOT);
    expect(findings.map((issue) => issue.taskId).sort()).toEqual([
      "resources.jobs.declared_dot.tasks.call",
      "resources.jobs.loop_dot.tasks.loop",
      "resources.jobs.undeclared_dot.tasks.call",
    ]);
    for (const finding of findings) {
      expect(finding.severity).toBe("error");
      expect(finding.fixHint).toContain("Unexpected error while resolving references");
      expect(readFileSync(finding.file!, "utf8").split(/\r?\n/)[finding.line! - 1]).toContain("{{job.parameters.a.b}}");
    }
    expect(findings.find((issue) => issue.taskId === "resources.jobs.loop_dot.tasks.loop")!.title).toContain('task "call_inner"');
    // The dotted name is not also reported as undeclared.
    expect(issues.filter((issue) => issue.kind === "run_job_parameter_not_declared")).toEqual([]);
  });

  test("spaced and bracketed forms, not tested live, are not reported as errors", async () => {
    const bundle = JSON.parse(readFileSync(path.join(DOT_ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const jobs = (bundle.resources as { jobs: Record<string, { tasks: Array<{ run_job_task: { job_parameters: Record<string, string> } }> }> }).jobs;
    jobs.undeclared_dot!.tasks[0]!.run_job_task.job_parameters = { env: "{{ job.parameters.a.b }}" };
    jobs.declared_dot!.tasks[0]!.run_job_task.job_parameters = { env: "{{job.parameters.[a.b]}}" };
    const graph = await extractBundleGraph(bundle, DOT_ROOT);
    const issues = buildInspectorIssues(graph, bundle, [], DOT_ROOT);
    expect(issues.filter((issue) => issue.kind === DOT).map((issue) => issue.taskId)).toEqual(["resources.jobs.loop_dot.tasks.loop"]);
    // The undeclared spaced form keeps the note it had before.
    expect(issues.filter((issue) => issue.kind === "run_job_parameter_not_declared").map((issue) => issue.taskId))
      .toEqual(["resources.jobs.undeclared_dot.tasks.call"]);
  });

  test("near miss (run_job_parameter_reference_with_dot): a name without a dot stays quiet", async () => {
    const issues = await dotIssues();
    expect(issues.filter((issue) => issue.taskId?.startsWith("resources.jobs.control.") && issue.severity !== "info")).toEqual([]);
  });
});
