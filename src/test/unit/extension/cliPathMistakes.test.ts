import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { signedOutConfig } from "../../signedOutCli.js";

/**
 * With a target the CLI stops at the first wrong path, in words of its own and with no line. Each
 * message is what CLI v1.34.0 printed for that mistake, 2026-12-30; `<root>` is the bundle folder (#1420).
 */
describe("a path mistake the CLI stops at is listed once (#1420)", () => {
  let root: string;
  let linked: string;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "dbi-cli-path-")));
    mkdirSync(path.join(root, "bundle", "src"), { recursive: true });
    linked = path.join(root, "link");
    symlinkSync(path.join(root, "bundle"), linked, "junction");
    root = path.join(root, "bundle");
    writeFileSync(path.join(root, "src", "nb.py"), "# Databricks notebook source\nprint(1)\n");
    writeFileSync(path.join(root, "src", "plain.py"), "print(1)\n");
  });
  afterAll(() => rmSync(path.dirname(root), { recursive: true, force: true }));

  const inJob = (task: unknown) => `resources:\n  jobs:\n    j:\n      tasks:\n        - ${JSON.stringify({ task_key: "t", ...(task as object) })}\n`;
  const notebook = (file: string) => inJob({ notebook_task: { notebook_path: file } });
  const own = (group: string, field: string, file: string) => `resources:\n  ${group}:\n    r:\n      ${field}: ${file}\n`;

  const kinds = async (resources: string, message: string, folder = root) => (await errors(resources, message, folder)).map((issue) => issue.kind);

  async function errors(resources: string, message: string, folder = root) {
    writeFileSync(path.join(root, "databricks.yml"), `bundle:\n  name: shop\ntargets:\n  dev: {}\n${resources}`);
    const bundle = signedOutConfig([`bundle:\n  name: shop\n  target: dev\n${resources}`]);
    const shown = message.replaceAll("<root>", root.split(path.sep).join("/"));
    const validation = [{ message: shown, diagnostics: [{ severity: "error", message: shown }] }] as unknown as Parameters<typeof buildInspectorIssues>[2];
    return buildInspectorIssues(await extractBundleGraph(bundle, folder, { target: "dev" }), bundle, validation, folder, "dev")
      .filter((issue) => issue.severity === "error");
  }

  const CASES: Array<[string, () => string, string]> = [
    ["missing_file", () => notebook("./src/gone.py"), "notebook src/gone.py not found"],
    ["missing_file", () => notebook("./src/gone"), 'notebook "src/gone" not found. Local notebook references are expected'],
    ["notebook_missing_extension", () => notebook("./src/nb"), 'notebook "src/nb" not found. Did you mean "src/nb.py"?'],
    ["notebook_missing_extension", () => "resources:\n  pipelines:\n    p:\n      libraries:\n        - notebook: { path: ./src/nb }\n", 'notebook "src/nb" not found. Did you mean "src/nb.py"?'],
    ["missing_file", () => inJob({ dbt_task: { project_directory: "./gone", commands: ["dbt run"] } }), "stat gone: no such file or directory"],
    ["missing_file", () => own("apps", "source_code_path", "./gone"), "stat gone: no such file or directory"],
    ["missing_file", () => own("dashboards", "file_path", "./src/gone.lvdash.json"), "failed to read serialized dashboard from file_path src/gone.lvdash.json: open src/gone.lvdash.json: no such file or directory"],
    ["missing_file", () => own("alerts", "file_path", "./src/gone.dbalert.json"), "failed to read .dbalert.json file src/gone.dbalert.json: open <root>/src/gone.dbalert.json: no such file or directory"],
    ["not_a_notebook", () => notebook("./src/plain.py"), 'expected a notebook for "resources.jobs.j.tasks[0].notebook_task.notebook_path" but got a file: file at <root>/src/plain.py is not a notebook'],
    ["file_is_a_notebook", () => inJob({ spark_python_task: { python_file: "./src/nb.py" } }), 'expected a file for "resources.jobs.j.tasks[0].spark_python_task.python_file" but got a notebook: file at <root>/src/nb.py is a notebook'],
    ["path_is_a_folder", () => notebook("./src"), "unable to determine if <root>/src is a notebook: read <root>/src: is a directory"],
    ["missing_file", () => notebook("../up/nb.py"), "path <root>/../up/nb.py is not contained in sync root path"],
  ];

  test.each(CASES)("%s", async (kind, resources, message) => {
    expect(await kinds(resources(), message)).toEqual([kind]);
  });

  test.each(CASES)("%s keeps the CLI's error, for when a comment hides the finding (#1499)", async (_kind, resources, message) => {
    const [found] = await errors(resources(), message);
    expect(found!.cliError).toMatchObject({ kind: "cli_diagnostic", severity: "error", title: message.replaceAll("<root>", root.split(path.sep).join("/")) });
  });

  test("also when the bundle is opened through a link, as the CLI prints the folder it leads to", async () => {
    const [kind, resources, message] = CASES.find(([name]) => name === "not_a_notebook")!;
    expect(await kinds(resources(), message, linked)).toEqual([kind]);
  });

  test("near miss (cli_diagnostic): the CLI's message stays when it is about another path, or nothing else says it", async () => {
    expect(await kinds(notebook("./src/gone"), 'notebook "src/other" not found. Local notebook references are expected')).toEqual(["missing_file", "cli_diagnostic"]);
    expect(await kinds(notebook("./src/nb.py"), "path <root>/../outside.py is not contained in sync root path")).toEqual(["cli_diagnostic"]);
    expect(await kinds(notebook("./src/gone"), "<root>/src/gone is not a directory")).toEqual(["missing_file", "cli_diagnostic"]);
  });
});
