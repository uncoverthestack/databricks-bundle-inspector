import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { isNotChecked } from "../../../bundle/notCheckedFindings.js";
import { CONDITION_NODE_H, buildDagFlow, compactTaskName, dependencyOutcomeLabel, dependencyOutcomeTone, NODE_H, NODE_W, taskRunSettings } from "../../../webview/lib/dagFlow.js";
import { buildSearchItems, buildStatPanelItems, displayResolvedValue, variableResolutionLabel } from "../../../webview/lib/headerItems.js";
import { buildIssueItems } from "../../../webview/lib/issueItems.js";
import {
  basename,
  buildTaskAdjacency,
  collectReachable,
  formatSourceLocation,
  getCurrentJobTaskNodes,
  getFileStatus,
  getTaskPath,
  summarizeTaskIssues,
  type GraphLike,
  type TaskIssue,
} from "../../../webview/lib/taskIssues.js";
import type { TaskProblemIssue } from "../../../webview/lib/taskProblems.js";
import { UI_COLOR } from "../../../webview/lib/vscodeTheme.js";

// The panel's job screen logic, moved out of App.jsx (#392), on a graph built from a real bundle.
const YAML = `bundle:
  name: app-logic
variables:
  catalog:
    default: main
  no_default:
    description: set per target
  unused:
    default: x
targets:
  dev:
    variables:
      catalog: dev_main
      no_default: set
resources:
  secret_scopes:
    app_scope:
      name: app-secrets
    spare:
      name: spare
  jobs:
    nightly:
      name: nightly
      tasks:
        - task_key: check
          condition_task:
            op: EQUAL_TO
            left: "1"
            right: "1"
        - task_key: load
          depends_on: [{ task_key: check, outcome: "true" }]
          notebook_task:
            notebook_path: ./missing_notebook.py
            base_parameters:
              catalog: \${var.catalog}
              other: \${var.no_default}
              typo: \${var.not_defined}
          libraries:
            - whl: ./dist/missing.whl
        - task_key: skip
          depends_on: [{ task_key: check, outcome: "false" }]
          spark_python_task:
            python_file: ./present.py
        - task_key: a_task_with_a_name_longer_than_twenty_six
          depends_on: [{ task_key: load }, { task_key: skip }]
          sql_task:
            warehouse_id: 0f0f0f0f0f0f0f0f
            file:
              path: /Workspace/Shared/report.sql
`;

let dir: string;
let graph: GraphLike;
let bundle: ParsedBundleConfig;
let issues: Array<TaskIssue & TaskProblemIssue>;
const job = () => graph.nodes.find((node) => node.nodeType === "job")!;
const task = (key: string) => graph.nodes.find((node) => node.nodeType === "task" && node.displayName === key)!;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "dbi-392-"));
  writeFileSync(path.join(dir, "databricks.yml"), YAML);
  writeFileSync(path.join(dir, "present.py"), "print(1)\n");
  bundle = parse(YAML) as ParsedBundleConfig;
  const built = await enrichGraphWithFileContent(await extractBundleGraph(bundle, dir));
  // The panel gets the graph as JSON.
  graph = JSON.parse(JSON.stringify(built)) as GraphLike;
  issues = JSON.parse(JSON.stringify(buildInspectorIssues(built, bundle, [], dir))) as Array<TaskIssue & TaskProblemIssue>;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("task problems (#392)", () => {
  test("a file's status chip", () => {
    expect(getFileStatus({ path: "./x.py", resolvedPath: "/b/x.py", exists: false })).toEqual({ key: "missing", label: "MISSING", color: UI_COLOR.error });
    expect(getFileStatus({ path: "/Workspace/x" })).toEqual({ key: "remote", label: "REMOTE", color: UI_COLOR.link });
    expect(getFileStatus({ path: "${var.x}" })).toMatchObject({ key: "template", label: "TEMPLATE", color: UI_COLOR.warning });
    expect(getFileStatus({ path: "./x.py", exists: true })).toEqual({ key: "found", label: "FOUND", color: UI_COLOR.ok });
    expect(getFileStatus({})).toEqual({ key: "unknown", label: "UNKNOWN", color: UI_COLOR.muted });
  });

  test("with the inspector's problems, a task's details list those", () => {
    const summary = summarizeTaskIssues(task("load"), bundle, null, issues);
    expect(summary.length).toBe(issues.filter((issue) => issue.taskId === task("load").id).length);
    expect(summary.every((item) => item.location === null || /databricks\.yml(:\d+)?$/.test(item.location))).toBe(true);
  });

  test("without them, the task's details list nothing, never a recount of its files (#1066)", () => {
    expect(summarizeTaskIssues(task("load"), bundle, null, [])).toEqual([]);
    const elsewhere = issues.filter((issue) => issue.taskId !== task("load").id);
    expect(summarizeTaskIssues(task("load"), bundle, null, elsewhere)).toEqual([]);
  });

  test("small helpers", () => {
    expect(basename("a/b/c.py")).toBe("c.py");
    expect(basename("a/b/")).toBe("b");
    expect(basename(undefined)).toBe("");
    expect(formatSourceLocation("/b/res/job.yml", 12)).toBe("job.yml:12");
    expect(formatSourceLocation("/b/res/job.yml", 0)).toBe("job.yml");
    expect(formatSourceLocation(undefined, 3)).toBeNull();
    expect(getTaskPath(task("load"), job())).toEqual(["nightly", "load"]);
    expect(getTaskPath(task("load"), null)).toEqual(["load"]);
    expect(getCurrentJobTaskNodes(graph, job()).map((node) => node.displayName)).toEqual([
      "check",
      "load",
      "skip",
      "a_task_with_a_name_longer_than_twenty_six",
    ]);
    expect(getCurrentJobTaskNodes(null, job())).toEqual([]);
  });

  test("upstream and downstream tasks", () => {
    const ids = new Set(getCurrentJobTaskNodes(graph, job()).map((node) => node.id));
    const { upstream, downstream } = buildTaskAdjacency(graph.edges, ids);
    const last = task("a_task_with_a_name_longer_than_twenty_six").id;
    expect([...collectReachable(last, upstream)].sort()).toEqual([task("check").id, task("load").id, task("skip").id].sort());
    expect([...collectReachable(task("check").id, downstream)].sort()).toEqual([task("load").id, task("skip").id, last].sort());
    expect(collectReachable(task("check").id, upstream).size).toBe(0);
  });
});

describe("Issues list (#392)", () => {
  test("with a job, its tasks' problems and its own, grouped by kind", () => {
    const items = buildIssueItems(graph, job(), bundle, null, [], issues);
    expect(items.length).toBe(issues.filter((issue) => issue.taskId || issue.resourceId === job().id).length);
    expect(items.find((item) => item.title?.includes("missing_notebook"))?.group).toBe("Missing Files");
  });

  test("a problem on another resource is left out of a job's list, kept in the bundle-wide one", () => {
    const other: TaskIssue = { id: "x", kind: "missing_pipeline_source", severity: "error", title: "t", resourceId: "resources.pipelines.p" };
    expect(buildIssueItems(graph, job(), bundle, null, [], [other])).toEqual([]);
    expect(buildIssueItems(graph, null, bundle, null, [], [other]).map((item) => item.group)).toEqual(["Missing Pipeline Sources"]);
  });

  test("a bundle-wide problem is in the bundle's list and the copied review, not a job's list (#955)", () => {
    const wide: TaskIssue = { id: "w", kind: "missing_bundle_name", severity: "warning", title: "t" };
    expect(buildIssueItems(graph, job(), bundle, null, [], [wide])).toEqual([]);
    expect(buildIssueItems(graph, null, bundle, null, [], [wide])).toHaveLength(1);
    expect(buildIssueItems(graph, job(), bundle, null, [], [wide], { withBundleWide: true })).toHaveLength(1);
  });

  test("without the inspector's problems, only the CLI's diagnostics, never a recount of files (#1066)", () => {
    const validation = [{ message: "m", diagnostics: [{ message: "d", path: "databricks.yml", line: 4, severity: "error" }, {}] }];
    const items = buildIssueItems(graph, job(), bundle, null, validation, []);
    expect(items.map((item) => [item.group, item.title])).toEqual([
      ["Validation Diagnostics", "d"],
      ["Validation Diagnostics", "m"],
    ]);
    expect(items[0]).toMatchObject({ subtitle: "databricks.yml:4", severity: "error" });
    expect(items[1]).toMatchObject({ subtitle: "m", severity: "warning" });
    expect(buildIssueItems(graph, job(), bundle, null, [], [])).toEqual([]);
  });
});

describe("header panels and search (#392)", () => {
  test("the count panels", () => {
    const panels = buildStatPanelItems(graph, job(), bundle, null, [], issues);
    expect(panels.tasks.map((item) => item.title)).toEqual(["a_task_with_a_name_longer_than_twenty_six", "check", "load", "skip"]);
    expect(panels.files.map((item) => [item.title, item.subtitle, item.severity])).toEqual([
      ["missing_notebook.py", "MISSING · 1 task", "error"],
      ["present.py", "FOUND · 1 task", undefined],
      ["report.sql", "REMOTE · 1 task", undefined],
    ]);
    expect(panels.variables.map((item) => [item.title, item.group, item.subtitle])).toEqual([
      ["catalog", "Variables", "DEFAULT · 1 task"],
      ["no_default", "Variables", "NO DEFAULT · 1 task"],
      ["not_defined", "Variables", "UNRESOLVED · 1 task"],
      ["unused", "Defined, Not Used By This Job", "Not used by this job"],
    ]);
    expect(panels.secrets.map((item) => [item.title, item.group])).toEqual([
      ["app-secrets", "Defined, Not Used By This Job"],
      ["spare", "Defined, Not Used By This Job"],
    ]);
    expect(panels.compute.map((item) => [item.title, item.subtitle])).toEqual([
      ["0f0f0f0f0f0f0f0f", "warehouse · 1 task"],
      ["Serverless / inherited compute", "cluster · 2 tasks"],
    ]);
    expect(panels.issues).toEqual(buildIssueItems(graph, job(), bundle, null, [], issues));
  });

  test("with a target picked, a variable's value comes from the target", () => {
    const panels = buildStatPanelItems(graph, job(), bundle, "dev", [], issues);
    expect(panels.variables.find((item) => item.title === "catalog")?.subtitle).toBe("TARGET · 1 task");
  });

  test("search lists the job's tasks with their own problem counts", () => {
    const items = buildSearchItems(graph, job(), bundle, null, issues);
    const loadIssues = issues.filter((issue) => issue.taskId === task("load").id).length;
    expect(items.find((item) => item.label === "load")).toMatchObject({ issueCount: loadIssues, taskId: task("load").id });
    // No problems listed: the bundle is clean, so no box or search entry counts any (#1066).
    expect(buildSearchItems(graph, job(), bundle, null).find((item) => item.label === "load")).toMatchObject({ issueCount: 0, problemTone: "none" });
    expect(buildSearchItems(graph, null, bundle, null)).toEqual([]);
  });

  test("search and the Tasks panel count what the task's box counts, from the inspector's problems (#455)", () => {
    const listed: Array<TaskIssue & TaskProblemIssue> = [
      { id: "dep", kind: "unknown_task_dependency", severity: "error", title: "t", taskId: task("skip").id },
      { id: "warn", kind: "unused_parameter", severity: "warning", title: "t", taskId: task("check").id },
      { id: "note", kind: "path_not_checked", severity: "info", title: "t", taskId: task("a_task_with_a_name_longer_than_twenty_six").id },
    ];
    const search = buildSearchItems(graph, job(), bundle, null, listed);
    const box = (key: string) => buildDagFlow(graph, "nightly", bundle, null, listed).flowNodes.find((node) => node.id === task(key).id)?.data as {
      issueCounts: { total: number };
      problemTone: string;
    };
    for (const key of ["check", "load", "skip", "a_task_with_a_name_longer_than_twenty_six"]) {
      const item = search.find((entry) => entry.label === key)!;
      expect([key, item.issueCount, item.problemTone]).toEqual([key, box(key).issueCounts.total, box(key).problemTone]);
    }
    expect(search.find((entry) => entry.label === "skip")).toMatchObject({ issueCount: 1, problemTone: "error" });
    expect(search.find((entry) => entry.label === "check")).toMatchObject({ issueCount: 1, problemTone: "warning" });
    // load's missing files are not in this list, so like its box it shows none.
    expect(search.find((entry) => entry.label === "load")).toMatchObject({ issueCount: 0, problemTone: "none" });

    const severity = Object.fromEntries(buildStatPanelItems(graph, job(), bundle, null, [], listed).tasks.map((item) => [item.title, item.severity]));
    expect(severity).toEqual({ a_task_with_a_name_longer_than_twenty_six: undefined, check: "warning", load: undefined, skip: "error" });
  });

  test("a variable's chip and a resolved value", () => {
    expect(variableResolutionLabel({ unresolved: true, resolutionSource: "target_override" })).toBe("UNRESOLVED");
    expect(variableResolutionLabel({ source: "lookup" })).toBe("LOOKUP");
    expect(variableResolutionLabel({ resolutionSource: "outside_files" })).toBe("ENV / FILE");
    expect(variableResolutionLabel({})).toBe("BUNDLE");
    expect(displayResolvedValue("${var.catalog}.raw", bundle, "dev")).toBe("dev_main.raw");
    expect(displayResolvedValue("${var.catalog}.raw", bundle, null)).toBe("${var.catalog}.raw");
    expect(displayResolvedValue(42, bundle, "dev")).toBe(42);
  });
});

describe("job graph layout (#392)", () => {
  test("one column per level, left to right, If/else boxes taller", () => {
    const { flowNodes, jobNode, taskCount } = buildDagFlow(graph, "nightly", bundle, null, issues);
    expect(jobNode?.id).toBe(job().id);
    expect(taskCount).toBe(4);
    const x = (key: string) => (flowNodes.find((node) => node.id === task(key).id)?.position as { x: number }).x;
    expect([x("check"), x("load"), x("skip"), x("a_task_with_a_name_longer_than_twenty_six")]).toEqual([60, 400, 400, 740]);
    expect(flowNodes.every((node) => node.width === NODE_W)).toBe(true);
    expect(flowNodes.map((node) => [node.id, node.height])).toEqual(
      expect.arrayContaining([
        [task("check").id, CONDITION_NODE_H],
        [task("load").id, NODE_H],
      ]),
    );
  });

  const skipEdge = () => graph.edges.find((edge) => edge.kind === "depends_on" && edge.target === task("skip").id)!;
  const withOutcomes = (...outcomes: string[]) => ({
    ...graph,
    edges: [...graph.edges, ...outcomes.map((outcome) => ({ ...skipEdge(), id: `${skipEdge().id}-${outcome}`, data: { outcome } }))],
  });
  const exitsOf = (flow: ReturnType<typeof buildDagFlow>) =>
    (flow.flowNodes.find((node) => node.id === task("check").id)?.data as { branchExits: { other: boolean; otherIsError: boolean } }).branchExits;
  const toSkip = (flow: ReturnType<typeof buildDagFlow>) => flow.flowEdges.filter((edge) => edge.target === task("skip").id);

  test("a condition's branches start at their own exits, with no label on the line (#977)", () => {
    const flow = buildDagFlow(graph, "nightly", bundle, null, issues);
    expect(flow.flowEdges.map((edge) => edge.sourceHandle).filter(Boolean).sort()).toEqual(["false", "true"]);
    expect(flow.flowEdges.filter((edge) => edge.label)).toEqual([]);
    expect(flow.flowEdges).toHaveLength(4);
    expect(exitsOf(flow)).toEqual({ other: false, otherIsError: false });
  });

  test("a task waiting on both outcomes gets a line from each exit (#914, #977)", () => {
    const lines = toSkip(buildDagFlow(withOutcomes("true"), "nightly", bundle, null, issues));
    expect(lines.map((edge) => [edge.sourceHandle, edge.targetHandle]).sort()).toEqual([
      ["false", "in-false"],
      ["true", "in-true"],
    ]);
  });

  test("other outcomes share the middle exit and one quoted label (#915, #977)", () => {
    const flow = buildDagFlow(withOutcomes("False", "maybe"), "nightly", bundle, null, issues);
    expect(exitsOf(flow)).toEqual({ other: true, otherIsError: false });
    expect(toSkip(flow).map((edge) => [edge.sourceHandle, edge.label])).toEqual([
      ["false", undefined],
      ["other", '"False" / "maybe"'],
    ]);
  });

  test("an outcome a check rejects is drawn broken and red; one it does not judge stays grey (#977)", () => {
    const rejected = { kind: "invalid_outcome", severity: "error" as const, taskId: task("skip").id, dependency: { taskKey: "check", outcome: "maybe" } };
    const middle = (list: Parameters<typeof buildDagFlow>[4]) => {
      const flow = buildDagFlow(withOutcomes("maybe"), "nightly", bundle, null, list);
      const line = toSkip(flow).find((edge) => edge.sourceHandle === "other")!;
      const style = line.style as { stroke: string; strokeDasharray?: string };
      return [line.label, style.stroke, Boolean(style.strokeDasharray), exitsOf(flow).otherIsError];
    };
    expect(middle([rejected])).toEqual(['Invalid: "maybe"', UI_COLOR.error, true, true]);
    expect(middle([])).toEqual(['"maybe"', UI_COLOR.muted, false, false]);
  });

  test("a missing outcome leaves the crossed exit, with no label on its line (#977)", () => {
    const edges = graph.edges.map((edge) => (edge === skipEdge() ? { ...edge, data: {} } : edge));
    const missing = { kind: "outcome_missing", severity: "error" as const, taskId: task("skip").id, dependency: { taskKey: "check" } };
    const flow = buildDagFlow({ ...graph, edges }, "nightly", bundle, null, [missing]);
    expect(toSkip(flow).map((edge) => [edge.sourceHandle, edge.label])).toEqual([["other", undefined]]);
  });

  test("a shared line names only the rejected value as invalid (#977)", () => {
    const rejected = { kind: "invalid_outcome", severity: "error" as const, taskId: task("skip").id, dependency: { taskKey: "check", outcome: "False" } };
    const flow = buildDagFlow(withOutcomes("False", "${var.branch}"), "nightly", bundle, null, [rejected]);
    expect(toSkip(flow).find((edge) => edge.sourceHandle === "other")?.label).toBe('Invalid: "False"');
  });

  test("a box's problems come from the inspector's list; an empty list leaves it plain (#1066)", () => {
    const withIssues = buildDagFlow(graph, "nightly", bundle, null, issues).flowNodes.find((node) => node.id === task("load").id)?.data;
    const clean = buildDagFlow(graph, "nightly", bundle, null, []).flowNodes.find((node) => node.id === task("load").id)?.data;
    expect(withIssues).toMatchObject({ problemTone: "error" });
    expect(clean).toMatchObject({ issueCounts: { errors: 0, warnings: 0, infos: 0, total: 0 }, problemTone: "none" });
  });

  test("an unknown job is empty; no job key picks the first job", () => {
    expect(buildDagFlow(graph, "nope", bundle, null)).toEqual({ flowNodes: [], flowEdges: [], jobNode: null, taskCount: 0 });
    expect(buildDagFlow(graph, null, bundle, null).jobNode?.id).toBe(job().id);
  });

  test("names, outcome labels and colours", () => {
    expect(compactTaskName("x".repeat(26))).toBe("x".repeat(26));
    expect(compactTaskName("x".repeat(27))).toBe(`${"x".repeat(24)}...`);
    expect(dependencyOutcomeLabel({ data: { outcome: "true" } })).toBe("True");
    expect(dependencyOutcomeLabel({ data: { outcome: "false" } })).toBe("False");
    // Issue 915: a wrongly spelled outcome is shown as written, not as a valid branch.
    expect(dependencyOutcomeLabel({ data: { outcome: " TRUE " } })).toBe('" TRUE "');
    expect(dependencyOutcomeLabel({ data: { outcome: "False" } })).toBe('"False"');
    expect(dependencyOutcomeLabel({ data: { outcome: "" } })).toBeNull();
    // Spaces alone: deploy rejects it, so it keeps a label that shows it (#915).
    expect(dependencyOutcomeLabel({ data: { outcome: "   " } })).toBe('"   "');
    expect(dependencyOutcomeLabel({ data: { outcome: "maybe" } })).toBe('"maybe"');
    // Issue 554: every line is grey. No ok green, no link blue.
    expect(dependencyOutcomeTone().stroke).toBe(UI_COLOR.muted);
    expect([UI_COLOR.ok, UI_COLOR.link, UI_COLOR.error, UI_COLOR.warning]).not.toContain(dependencyOutcomeTone().labelColor);
  });
});

// A wheel built at deploy time (artifacts) does not exist before the build. The checks pass
// the bundle, so nothing on screen may call the wheel an error (#1066). Read from the CLI's
// recorded output of src/test/fixtures/deploy-built-wheel.
describe("a bundle with no findings (#1066)", () => {
  const FIXTURE = path.resolve(__dirname, "../../fixtures/deploy-built-wheel");
  let cleanGraph: GraphLike;
  let cleanBundle: ParsedBundleConfig;
  let shown: Array<TaskIssue & TaskProblemIssue>;

  beforeAll(async () => {
    cleanBundle = JSON.parse(readFileSync(path.join(FIXTURE, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const built = await enrichGraphWithFileContent(await extractBundleGraph(cleanBundle, FIXTURE));
    cleanGraph = JSON.parse(JSON.stringify(built)) as GraphLike;
    // What the panel shows: every finding but the "not checked" notes, as App.jsx filters them.
    const all = JSON.parse(JSON.stringify(buildInspectorIssues(built, cleanBundle, [], FIXTURE))) as Array<TaskIssue & TaskProblemIssue>;
    shown = all.filter((issue) => !isNotChecked(issue));
  });

  test("the checks find nothing, though the wheel is not built yet", () => {
    expect(shown).toEqual([]);
  });

  test("the for-each box is plain, and search, Issues and the task's details agree", () => {
    const foreach = cleanGraph.nodes.find((node) => node.nodeType === "task" && node.displayName === "tables_foreach")!;
    const box = buildDagFlow(cleanGraph, "bronze", cleanBundle, null, shown).flowNodes.find((node) => node.id === foreach.id)?.data;
    expect(box).toMatchObject({ issueCounts: { errors: 0, warnings: 0, infos: 0, total: 0 }, problemTone: "none" });
    const jobNode = cleanGraph.nodes.find((node) => node.nodeType === "job")!;
    expect(buildSearchItems(cleanGraph, jobNode, cleanBundle, null, shown).find((item) => item.label === "tables_foreach")).toMatchObject({ issueCount: 0, problemTone: "none" });
    expect(buildIssueItems(cleanGraph, jobNode, cleanBundle, null, [], shown)).toEqual([]);
    expect(summarizeTaskIssues(foreach, cleanBundle, null, shown)).toEqual([]);
  });
});

describe("taskRunSettings (#930)", () => {
  test("disabled: true and a run_if Databricks keeps are shown", () => {
    expect(taskRunSettings({ data: { disabled: true, run_if: "ALL_DONE" } })).toEqual({ disabled: true, runIf: "ALL_DONE" });
    expect(taskRunSettings({ data: { run_if: "AT_LEAST_ONE_FAILED" } })).toEqual({ runIf: "AT_LEAST_ONE_FAILED" });
  });

  test("near miss: the defaults, a value Databricks replaces, or a variable show nothing", () => {
    for (const data of [{}, { disabled: false }, { disabled: "true" }, { run_if: "ALL_SUCCESS" }, { run_if: "all_done" }, { run_if: " ALL_DONE" }, { run_if: "${var.run_if}" }]) {
      expect(taskRunSettings({ data })).toEqual({});
    }
    expect(taskRunSettings({})).toEqual({});
  });
});
