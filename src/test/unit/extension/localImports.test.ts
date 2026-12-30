import { afterEach, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { findLocalImports } from "../../../bundle/localImports.js";
import { isNotChecked } from "../../../bundle/notCheckedFindings.js";
import type { SyncExclusion } from "../../../bundle/syncRules.js";
import { notDeployedWords } from "../../../bundle/uploadChecks.js";
import { oncePerNotebookLine } from "../../../bundle/repeatedFindings.js";

// Imports of local modules that deploy leaves out (#480): live, serverless, CLI v1.33.0,
// 2026-12-24, two runs per case (src/test/liveRules/probes/import_not_uploaded).
const bundleRoot = path.resolve(__dirname, "../../fixtures/imports-not-uploaded");

type Task = Record<string, unknown>;
const jobOf = (bundle: ParsedBundleConfig) => bundle.resources!.jobs!.not_uploaded as unknown as { tasks: Task[]; environments: Array<{ spec: Task }> };

/** The findings on the test bundle, as it is or after `edit`. */
async function fixtureIssues(edit: (bundle: ParsedBundleConfig) => void = () => undefined) {
  const bundle = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  edit(bundle);
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, bundleRoot));
  return buildInspectorIssues(graph, bundle, [], bundleRoot).filter((issue) => issue.id.startsWith("import-not-uploaded:"));
}

const place = (issue: { file?: string; line?: number }) => `${path.relative(bundleRoot, issue.file!).split(path.sep).join("/")}:${issue.line}`;

describe("a task imports a local module that deploy leaves out", () => {
  const MAY_FAIL = "Unless something else brings it to the run, this import may fail.";

  test("is a note at the import, for each task that has it", async () => {
    const issues = (await fixtureIssues()).filter((issue) => issue.taskId);
    expect(issues.map((issue) => `${issue.taskName} ${place(issue)} ${issue.title}`)).toEqual([
      `wheel src/main.py:1 "src/helpers.py" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
      `notebook src/notebook.py:4 "src/helpers.py" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
      `notebook src/notebook.py:5 "src/ignored" isn't deployed: .gitignore leaves it out. ${MAY_FAIL}`,
      `notebook src/notebook.py:6 "src/lib/dates.py" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
      `python_file src/main.py:1 "src/helpers.py" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
      // In the module the notebook imports, which is uploaded.
      `through_a_module src/shared.py:1 "src/ignored" isn't deployed: .gitignore leaves it out. ${MAY_FAIL}`,
      `each src/in_a_loop.py:2 "src/helpers.py" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
    ]);
    expect(new Set(issues.map((issue) => `${issue.severity} ${issue.kind}`))).toEqual(new Set(["info excluded_from_sync"]));
    // The import was read, so this is a note like any other, not something left unchecked.
    expect(issues.some(isNotChecked)).toBe(false);
    expect(new Set(issues.map((issue) => issue.id)).size).toBe(issues.length);
    expect(issues[0]!.fixHint).toBe("Remove the pattern from sync.exclude in databricks.yml (line 7), or change it so it no longer matches this file. Nothing to do if the run gets it another way, such as from an installed package.");
  });

  test("is listed once per module, with every task that imports it", async () => {
    const listed = oncePerNotebookLine(await fixtureIssues());
    expect(listed.map((issue) => [place(issue), issue.tasks ?? issue.taskName])).toEqual([
      ["src/main.py:1", ["wheel", "notebook", "python_file", "each"]],
      ["src/notebook.py:5", ["notebook", "through_a_module"]],
      ["src/notebook.py:6", "notebook"],
      ["pipeline/orders.py:2", undefined],
      ["etl/transformations/daily.py:2", undefined],
    ]);
  });

  test("a pipeline gets one per module, found beside its source or in its root_path", async () => {
    const issues = (await fixtureIssues()).filter((issue) => issue.resourceId);
    expect(issues.map((issue) => `${issue.severity} ${issue.resourceId} ${place(issue)} ${issue.title}`)).toEqual([
      `info resources.pipelines.beside_the_source pipeline/orders.py:2 "pipeline/common.py" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
      `info resources.pipelines.own_cluster pipeline/orders.py:2 "pipeline/common.py" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
      `info resources.pipelines.root_path etl/transformations/daily.py:2 "etl/utilities" isn't deployed: sync.exclude leaves it out. ${MAY_FAIL}`,
    ]);
  });

  // What may bring a module has no end, so nothing about the task changes what is said (#1435).
  test("near miss (excluded_from_sync): the same note, never a warning, whatever else the task has", async () => {
    const withTask = async (change: (task: Task, job: ReturnType<typeof jobOf>) => void) => {
      const issues = await fixtureIssues((bundle) => change(jobOf(bundle).tasks.find((task) => task.task_key === "python_file")!, jobOf(bundle)));
      return issues.filter((issue) => issue.taskName === "python_file").map(({ severity, title, fixHint }) => ({ severity, title, fixHint }));
    };
    const plain = await withTask((_, job) => { job.environments[0]!.spec.dependencies = []; });
    expect(plain).toMatchObject([{ severity: "info" }]);
    expect(await withTask((_, job) => { job.environments[0]!.spec.dependencies = ["helpers==1.0", "${var.wheel}"]; })).toEqual(plain);
    expect(await withTask((task) => { delete task.environment_key; task.existing_cluster_id = "0101-000000-abc"; })).toEqual(plain);
  });

  test("each rule that leaves a file out is named", () => {
    const root = path.resolve("/b");
    const words = (exclusion: SyncExclusion) => notDeployedWords("src/a.py", exclusion, root);
    expect(words({ rule: "gitignore", gitignoreFile: path.join(root, ".gitignore") })).toBe('"src/a.py" isn\'t deployed: .gitignore leaves it out');
    // Not committed, so another computer may deploy the file.
    expect(words({ rule: "gitignore", gitignoreFile: path.join(root, ".git", "info", "exclude"), source: "info_exclude" })).toMatch(/^"src\/a\.py" isn't deployed: .* on this computer leaves it out$/);
    expect(words({ rule: "sync_exclude" })).toBe('"src/a.py" isn\'t deployed: sync.exclude leaves it out');
    expect(words({ rule: "sync_paths", paths: ["lib"] })).toBe('"src/a.py" isn\'t deployed: sync.paths leaves it out');
    expect(words({ rule: "symlink", link: path.join(root, "src/a.py"), folder: false })).toBe('"src/a.py" isn\'t deployed: it is a link');
    expect(words({ rule: "symlink", link: path.join(root, "src"), folder: true })).toBe('"src/a.py" isn\'t deployed: it is in a folder that is a link');
  });
});

describe("the local modules a task's file imports", () => {
  let folder: string | undefined;
  afterEach(() => { if (folder) rmSync(folder, { recursive: true, force: true }); folder = undefined; });

  /** What each import needs, for a `main.py` next to these files. */
  const needs = async (...from: Parameters<typeof importsOf>) => (await importsOf(...from))?.imports.flatMap((each) => each.needs.map((need) =>
    path.relative(folder!, "file" in need ? need.file : need.folder).split(path.sep).join("/")));

  async function importsOf(main: string, files: Record<string, string>) {
    folder = mkdtempSync(path.join(os.tmpdir(), "dbi-imports-"));
    for (const [name, text] of Object.entries({ "main.py": main, ...files })) {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      writeFileSync(path.join(folder, name), text);
    }
    const found = await findLocalImports(path.join(folder, "main.py"));
    rmSync(folder, { recursive: true, force: true });
    return found;
  }

  test.each<[string, string, Record<string, string>, string[]]>([
    ["a module", "import a", { "a.py": "" }, ["a.py"]],
    ["a package before a module of the same name", "import a", { "a.py": "", "a/__init__.py": "" }, ["a"]],
    ["a module in a package", "import a.b as c", { "a/__init__.py": "", "a/b.py": "" }, ["a", "a/b.py"]],
    ["a module named after import", "from a import b", { "a/__init__.py": "", "a/b.py": "" }, ["a", "a/b.py"]],
    ["a module in a folder without __init__.py", "from a import b", { "a/b.py": "" }, ["a/b.py"]],
    ["a relative import in a package", "import a", { "a/__init__.py": "from .b import x", "a/b.py": "x = 1" }, ["a", "a/b.py"]],
    ["a relative import one folder up", "import a.c.d", { "a/__init__.py": "", "a/b.py": "", "a/c/__init__.py": "", "a/c/d.py": "from ..b import x" }, ["a", "a/c", "a/c/d.py", "a/b.py"]],
    ["several on one line", "import a, b", { "a.py": "", "b.py": "" }, ["a.py", "b.py"]],
    ["modules that import each other", "import a", { "a.py": "import b", "b.py": "import a" }, ["a.py", "b.py", "a.py"]],
  ])("finds %s", async (_, main, files, expected) => {
    expect(await needs(main, files)).toEqual(expected);
  });

  test.each<[string, string, Record<string, string>]>([
    ["caught by try", "try:\n    import a\nexcept ImportError:\n    a = None", { "a.py": "" }],
    ["in a branch", "if DEBUG:\n    import a", { "a.py": "" }],
    ["in a function", "def load():\n    import a", { "a.py": "" }],
    ["in a comment or text", "# import a\ntext = 'import a'", { "a.py": "" }],
    ["Python's own module", "import secrets\nfrom types import X", { "secrets.py": "", "types.py": "" }],
    ["a folder that only shares an installed package's name", "import a\nfrom a import table", { "a/query.sql": "" }],
    ["a name the package itself has", "from a import b", { "a/readme.txt": "", "a/b/data.csv": "" }],
    ["a notebook, which can't be imported", "import a", { "a.py": "# Databricks notebook source\nx = 1" }],
    ["a module of a module", "import a.b", { "a.py": "", "b.py": "" }],
    ["a relative import in the task's own file", "from . import a", { "a.py": "" }],
    ["nothing local", "import pandas as pd", {}],
    ["code that doesn't parse", "import a b c", { "a.py": "" }],
  ])("leaves out %s", async (_, main, files) => {
    expect(await needs(main, files)).toBeUndefined();
  });

  test("keeps the package but not a name its __init__.py has", async () => {
    expect(await needs("from a import b", { "a/__init__.py": "from .c import b", "a/b.py": "", "a/c.py": "b = 1" })).toEqual(["a", "a/c.py"]);
  });

  test("in a pipeline's root_path too, but not when both folders have it", async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), "dbi-imports-"));
    const write = (name: string, text = "") => { mkdirSync(path.dirname(path.join(folder!, name)), { recursive: true }); writeFileSync(path.join(folder!, name), text); };
    write("etl/steps/a.py", "import helpers\nfrom shared.b import c");
    write("etl/helpers.py");
    write("etl/shared/b.py");
    const found = async (root?: string) => (await findLocalImports(path.join(folder!, "etl/steps/a.py"), root && path.join(folder!, root)))?.imports.length;
    expect(await found()).toBeUndefined();
    expect(await found("etl")).toBe(2);
    write("etl/steps/helpers.py");
    expect(await found("etl")).toBe(1);
  });
});
