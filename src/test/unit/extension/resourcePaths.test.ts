import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { classifyChange, collectWatchSpec } from "../../../bundle/watchedFiles.js";

// The resource-paths fixture (#960), from the Databricks CLI's own structural preview output.
// With a real target, `bundle validate` stops on a missing dashboard or alert file_path and on a
// missing app source_code_path (live, CLI v1.30.0, 2026-12-09); the preview gave no finding.
const ROOT = path.resolve("src/test/fixtures/resource-paths");

async function check(cliMessages: string[] = []) {
  const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  const failure = { code: "BUNDLE_VALIDATE_FAILED" as const, message: "", diagnostics: cliMessages.map((message) => ({ severity: "error" as const, message })) };
  return { bundle, graph, issues: buildInspectorIssues(graph, bundle, cliMessages.length ? [failure] : [], ROOT) };
}

async function findings() {
  return (await check()).issues
    .filter((issue) => issue.kind === "missing_file" && !issue.taskId)
    .map((issue) => {
      const at = readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!.trim();
      return `${issue.resourceId} | ${path.relative(ROOT, issue.file!).replaceAll("\\", "/")} | ${at} | ${issue.title}`;
    })
    .sort();
}

describe("missing_file for dashboards, alerts and apps", () => {
  test("reports each missing path at its own line, relative to the YAML file it is written in", async () => {
    expect(await findings()).toEqual([
      "resources.alerts.missing_alert | databricks.yml | file_path: ./src/nope.dbalert.json | File not found",
      "resources.apps.file_app | databricks.yml | source_code_path: ./src/app/app.py | Not a folder",
      "resources.apps.missing_app | databricks.yml | source_code_path: ./src/no_app | Folder not found",
      "resources.dashboards.included_missing | resources/included.yml | file_path: ../src/inner.lvdash.json | File not found",
      "resources.dashboards.missing_dashboard | databricks.yml | file_path: ./src/nope.lvdash.json | File not found",
    ]);
  });

  test("near miss (missing_file): present files, a folder for an app, a variable and a workspace path get no finding", async () => {
    const ids = (await findings()).map((line) => line.split(" | ")[0]);
    for (const id of ["present_dashboard", "variable_dashboard", "included_present", "present_app", "workspace_app"]) {
      expect(ids.some((found) => found?.endsWith(`.${id}`))).toBe(false);
    }
  });
});

// An alert step's workspace_path (#573): `bundle validate` with a target stops with "file
// src/no_step.dbalert.json not found" (live, CLI v1.33.0, 2026-12-24, 2 runs).
describe("missing_file for an alert step's file", () => {
  const stepFindings = async () => (await check()).issues.filter((issue) => issue.kind === "missing_file" && issue.taskId);

  test("names each missing file at its own line, in a for_each task too", async () => {
    const shown = (await stepFindings()).map((issue) => {
      const at = readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!.trim();
      return `${issue.taskName} | ${issue.severity} | ${issue.title}: ${issue.detail} | ${at}`;
    });
    expect(shown).toEqual([
      "missing_step | error | File not found: ../src/no_step.dbalert.json | workspace_path: ../src/no_step.dbalert.json",
      'moved_step | error | File not found: ./stock.dbalert.json. Did you mean "../src/stock.dbalert.json"? | workspace_path: ./stock.dbalert.json',
      "loop | error | File not found: ../src/no_loop.dbalert.json | workspace_path: ../src/no_loop.dbalert.json",
    ]);
  });

  test("near miss (missing_file): a file that is there, an ID, a workspace path, a variable and a git_source job get no finding", async () => {
    const tasks = (await stepFindings()).map((issue) => issue.taskName);
    for (const task of ["present_step", "id_step", "workspace_step", "variable_step", "uploaded_step", "git_step"]) {
      expect(tasks).not.toContain(task);
    }
  });

  test("the CLI's own message about the same file isn't listed too", async () => {
    const { issues } = await check(["file src/no_step.dbalert.json not found", "file src/other.sql not found"]);
    const fromCli = issues.filter((issue) => issue.id.startsWith("validation:")).map((issue) => `${issue.title} ${issue.detail ?? ""}`);
    expect(fromCli).toHaveLength(1);
    expect(fromCli[0]).toContain("src/other.sql");
  });

  test("the step is marked as missing a file, and isn't listed as code that wasn't read", async () => {
    const { graph } = await check();
    const task = (key: string) => graph.nodes.find((node) => node.taskKey === key);
    expect(task("missing_step")?.hasMissingFile).toBe(true);
    expect(task("present_step")?.hasMissingFile).toBeUndefined();
    expect(task("missing_step")?.taskData?.fileReferences).toEqual([]);
  });
});

test("creating a missing dashboard, alert, app or alert step's file checks the bundle again", async () => {
  const { bundle, graph } = await check();
  const spec = collectWatchSpec(graph, bundle, ROOT, ["resources/*.yml"]);
  for (const file of ["src/nope.lvdash.json", "src/inner.lvdash.json", "src/nope.dbalert.json", "src/no_app", "src/no_step.dbalert.json", "src/no_loop.dbalert.json"]) {
    expect(`${file}: ${classifyChange(spec, path.join(ROOT, file))}`).toBe(`${file}: source`);
  }
  expect(classifyChange(spec, path.join(ROOT, "src/unrelated.dbalert.json"))).toBeUndefined();
});

// With a target the CLI prints these paths counted from another folder than the YAML file they are
// written in (#1184). The fixture has its real output, and the other printed values below are what
// it gave for the same bundle after each change (CLI v1.33.0, 2026-12-24).
describe("with a target, a path is read as the YAML has it", () => {
  let parent: string;
  let root: string;
  beforeEach(async () => {
    parent = await mkdtemp(path.join(tmpdir(), "resource-paths-"));
    root = path.join(parent, "proj");
    await cp(path.resolve("src/test/fixtures/target-file-paths"), root, { recursive: true });
  });
  afterEach(() => rm(parent, { recursive: true, force: true }));

  type Printed = Partial<Record<"dashboard" | "alert" | "app" | "step", string>>;
  const missing = async (printed: Printed = {}) => {
    const bundle = JSON.parse(readFileSync(path.join(root, "validated-bundle.dev.json"), "utf8")) as ParsedBundleConfig;
    const { dashboards, alerts, apps, jobs } = bundle.resources as Record<string, Record<string, any>>;
    if (printed.dashboard) dashboards!.sales.file_path = printed.dashboard;
    if (printed.alert) alerts!.stock.file_path = printed.alert;
    if (printed.app) apps!.front.source_code_path = printed.app;
    if (printed.step) jobs!.nightly.tasks[0].alert_task.workspace_path = printed.step;
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, root, { target: "dev" }));
    return buildInspectorIssues(graph, bundle, [], root, "dev")
      .filter((issue) => issue.kind === "missing_file")
      .map((issue) => `${path.relative(root, issue.file!).replaceAll("\\", "/")}:${issue.line} ${issue.title}: ${issue.detail}`);
  };
  const FILES = "/Workspace/Users/me@example.com/.bundle/target_file_paths/dev/files";
  const edit = async (file: string, change: (text: string) => string) => {
    const full = path.join(root, file);
    await writeFile(full, change(readFileSync(full, "utf8")));
  };
  const setDashboardPath = (value: string) => edit("resources/all.yml", (text) => text.replace("../src/sales.lvdash.json", value));
  /** The dashboard's path as the target sets it. In databricks.yml it goes under `dev`. */
  const targetSection = (value: string) => `    resources:\n      dashboards:\n        sales:\n          file_path: ${value}\n`;

  test("near miss (missing_file): files that are there get no finding from a YAML file in a subfolder", async () => {
    expect(await missing()).toEqual([]);
  });

  test("near miss (missing_file): nor when sync.paths reaches outside the bundle", async () => {
    expect(await missing({ dashboard: "proj/src/sales.lvdash.json", app: `${FILES}/proj/src/app`, step: `${FILES}/proj/src/stock.dbalert.json` })).toEqual([]);
  });

  test("a file that is missing is reported alone, though the CLI then prints every path from the bundle folder", async () => {
    await rm(path.join(root, "src/sales.lvdash.json"));
    expect(await missing({ app: "src/app", step: "src/stock.dbalert.json" })).toEqual(["resources/all.yml:6 File not found: ../src/sales.lvdash.json"]);
  });

  test("a path the target sets is counted from the file the target is in", async () => {
    await writeFile(path.join(root, "src/dev.lvdash.json"), "{}");
    const before = readFileSync(path.join(root, "databricks.yml"), "utf8");
    await edit("databricks.yml", (text) => text + targetSection("./src/dev.lvdash.json"));
    expect(await missing({ dashboard: "src/dev.lvdash.json" })).toEqual([]);
    await edit("databricks.yml", () => before + targetSection("./src/gone.lvdash.json"));
    expect(await missing({ dashboard: "src/gone.lvdash.json" })).toEqual(["databricks.yml:16 File not found: ./src/gone.lvdash.json"]);
  });

  test("a variable is filled in, and a path that can't be known gets no finding", async () => {
    await rm(path.join(root, "src/sales.lvdash.json"));
    await setDashboardPath("../src/${var.name}.lvdash.json");
    expect(await missing()).toEqual(["resources/all.yml:6 File not found: ../src/sales.lvdash.json"]);
    await edit("resources/all.yml", (text) => text.replace("${var.name}", "${workspace.current_user.short_name}"));
    expect(await missing({ dashboard: "src/me.lvdash.json" })).toEqual([]);
  });

  test("two files that both set the path for the target: nothing is said", async () => {
    await edit("databricks.yml", (text) => text + targetSection("./src/a.lvdash.json"));
    await edit("resources/all.yml", (text) => `${text}targets:\n  dev:\n${targetSection("../src/b.lvdash.json")}`);
    expect(await missing({ dashboard: "src/b.lvdash.json" })).toEqual([]);
  });
});
