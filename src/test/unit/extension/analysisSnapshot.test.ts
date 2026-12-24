import { describe, expect, test } from "@jest/globals";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildTaskNodeData } from "../../../bundle/resources/task.js";
import { detectSqlTextParametersInFile } from "../../../bundle/taskFileDetections.js";
import { createAnalysisFacts, type AnalysisFacts, type FileAnalysisFacts, type TaskAnalysisFacts } from "../../../bundle/analysis/snapshot.js";
import { prepareAnalysis } from "../../../bundle/analysis/prepare.js";
import { analyzeSqlParameters } from "../../../bundle/analysis/sqlParameters.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { inspectBundleAnalysis, inspectorFindings, inspectorFindingsAt } from "../../../bundle/inspectBundle.js";

const root = path.resolve(__dirname, "../../fixtures/sql-parameter-names");
const config = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

async function facts(): Promise<{ task: TaskAnalysisFacts; file: FileAnalysisFacts }> {
  const job = config.resources!.jobs!.backticks_not_passed!;
  const data = buildTaskNodeData(job.tasks![0]!, job, "resources.jobs.backticks_not_passed", "q", root, "", path.join(root, "resources"));
  const reference = data.fileReferences[0]!;
  const textParameters = await detectSqlTextParametersInFile(reference.resolvedPath!);
  return {
    task: { id: "resources.jobs.backticks_not_passed.tasks.q", name: "q", data, usesGitSource: false },
    file: { id: `file:${reference.resolvedPath}`, code: { sqlTextParameters: textParameters } },
  };
}
const run = (snapshot: AnalysisFacts) => analyzeSqlParameters(snapshot).flatMap(task => task.parts.flatMap(part => part.findings));

describe("analysis snapshot without graph construction", () => {
  test("SQL findings come from recorded task facts and already collected code facts", async () => {
    const { task, file } = await facts();
    const removed = path.join(root, "removed-after-analysis.sql");
    expect(existsSync(removed)).toBe(false);
    const replay = { ...task, data: { ...task.data!, fileReferences: task.data!.fileReferences.map(ref => ({ ...ref, resolvedPath: removed })) } };
    const snapshot = createAnalysisFacts({ bundleRoot: root }, [replay], [{ ...file, id: `file:${removed}` }]);
    expect(run(snapshot)).toMatchObject([
      { kind: "sql_parameter_as_name", taskId: task.id, taskName: "q", file: removed, line: 1 },
      { kind: "sql_parameter_not_set", taskId: task.id, taskName: "q", file: removed, line: 1 },
    ]);
    expect(snapshot.context).toEqual({ bundleRoot: root });
  });

  test("task order and repeated identities are retained", async () => {
    const { task, file } = await facts();
    const snapshot = createAnalysisFacts({ bundleRoot: root, target: "prod", cliVersion: "v1.30.0" }, [task, { ...task, name: "second" }], [file]);
    expect(run(snapshot).map(issue => issue.taskName)).toEqual(["q", "q", "second", "second"]);
    expect(snapshot.context.target).toBe("prod");
  });

  test("nested parts retain their parent identity and order", async () => {
    const { task, file } = await facts();
    const data = { ...task.data!, nestedTask: { ...task.data!, taskKey: "inner" } };
    const result = analyzeSqlParameters(createAnalysisFacts({ bundleRoot: root }, [{ ...task, data }], [file]));
    expect(result[0]?.parts).toHaveLength(2);
    expect(result[0]?.parts.map(part => part.findings[0]?.taskId)).toEqual([task.id, task.id]);
  });

  test("Git jobs and unknown parameter containers stay outside the SQL check", async () => {
    const { task, file } = await facts();
    for (const skipped of [{ ...task, usesGitSource: true }, { ...task, data: { ...task.data!, parameterNamesUnknown: true as const } }]) {
      const analysis = analyzeSqlParameters(createAnalysisFacts({ bundleRoot: root }, [skipped], [file]));
      expect(analysis[0]?.parts[0]).toMatchObject({ state: "skipped", reason: skipped.usesGitSource ? "git_source" : "unknown_parameter_names", findings: [] });
    }
  });

  test("inapplicable and unavailable SQL sources never look like a clean completed check", async () => {
    const { task, file } = await facts();
    const absent = { ...task, data: { ...task.data!, fileReferences: [] } };
    expect(analyzeSqlParameters(createAnalysisFacts({ bundleRoot: root }, [absent], [file]))[0]?.parts[0])
      .toMatchObject({ state: "skipped", reason: "not_applicable" });
    const unavailable = { ...task, data: { ...task.data!, fileReferences: task.data!.fileReferences.map(ref => ({ ...ref, exists: false })) } };
    expect(analyzeSqlParameters(createAnalysisFacts({ bundleRoot: root }, [unavailable], [file]))[0]?.parts[0])
      .toMatchObject({ state: "incomplete", reason: "source_unavailable", findings: [] });
  });

  test("failed scans remain visible when no SQL finding can be established", async () => {
    const { task, file } = await facts();
    const failure = { file: task.data!.fileReferences[0]!.resolvedPath!, checks: ["SQL text parameters"] };
    const result = analyzeSqlParameters(createAnalysisFacts({ bundleRoot: root }, [task], [{ id: file.id, failures: [failure] }]));
    expect(result[0]?.parts[0]).toEqual({ state: "incomplete", findings: [], failures: [failure] });
  });
});

describe("legacy inspection compatibility", () => {
  test("old entry points retain their exact result shape and ordered findings", async () => {
    const validated = { ok: true as const, data: config, cliVersion: "v1.30.0" };
    const inspected = await inspectBundleAnalysis(validated, root);
    expect(inspected.analysis.findings).toBe(inspected.issues);
    expect(inspected.analysis.sqlParameters.flatMap(task => task.parts.flatMap(part => part.findings)))
      .toEqual(inspected.issues.filter(issue => issue.kind.startsWith("sql_parameter_")));
    expect(await inspectorFindings(validated, root)).toEqual({ graph: inspected.graph, issues: inspected.issues, ignored: [] });
    const selected = await inspectBundleAnalysis(validated, root, { resolutionBundle: config, target: "prod", preview: config });
    expect(await inspectorFindingsAt(validated, root, config, "prod", config)).toEqual({ graph: selected.graph, issues: selected.issues, ignored: [] });
    expect(selected.analysis.context).toEqual({ bundleRoot: root, target: "prod", cliVersion: "v1.30.0" });
  });

  test("a mismatched snapshot fails explicitly rather than silently omitting SQL checks", async () => {
    const inspected = await inspectBundleAnalysis({ ok: true, data: config }, root);
    const unrelated = createAnalysisFacts({ bundleRoot: root }, [], []);
    expect(() => buildInspectorIssues(inspected.graph, config, [], root, undefined, undefined, prepareAnalysis(unrelated))).toThrow("Analysis snapshot does not match the graph's task order");
    expect(() => buildInspectorIssues(inspected.graph, config, [], root, undefined, undefined, { ...inspected.analysis, sqlParameters: [] })).toThrow("Analysis snapshot does not match the graph's task order");
  });

  test("changing graph presentation does not change analysis findings", async () => {
    const inspected = await inspectBundleAnalysis({ ok: true, data: config }, root);
    const before = run(inspected.analysis);
    for (const node of inspected.graph.nodes) {
      node.displayName = "Different label";
      node.subtitle = "Different subtitle";
      node.triggerTooltip = "Different tooltip";
    }
    expect(run(inspected.analysis)).toEqual(before);
  });
});
