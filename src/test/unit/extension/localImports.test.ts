import { afterEach, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { mayInstall, pipelineMayInstall } from "../../../bundle/importUploadChecks.js";
import { findLocalImports } from "../../../bundle/localImports.js";
import { isNotChecked } from "../../../bundle/notCheckedFindings.js";
import { oncePerNotebookLine } from "../../../bundle/repeatedFindings.js";

// Imports of local modules that deploy leaves out (#480): live, serverless, CLI v1.33.0,
// 2026-12-24, two runs per case (src/test/liveRules/probes/import_not_uploaded).
const bundleRoot = path.resolve(__dirname, "../../fixtures/imports-not-uploaded");

type Task = Record<string, unknown>;
const jobOf = (bundle: ParsedBundleConfig) => bundle.resources!.jobs!.not_uploaded as unknown as { tasks: Task[]; environments: Array<{ spec: Task }> };

/** The findings on the test bundle, whose own tasks install nothing unless `edit` says so. */
async function fixtureIssues(edit: (bundle: ParsedBundleConfig) => void = () => undefined) {
  const bundle = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  jobOf(bundle).environments[0]!.spec.dependencies = [];
  edit(bundle);
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, bundleRoot));
  return buildInspectorIssues(graph, bundle, [], bundleRoot).filter((issue) => issue.id.startsWith("import-not-uploaded:"));
}

const place = (issue: { file?: string; line?: number }) => `${path.relative(bundleRoot, issue.file!).split(path.sep).join("/")}:${issue.line}`;

describe("a task imports a local module that deploy leaves out", () => {
  test("is a warning at the import, for each task that would fail", async () => {
    const issues = (await fixtureIssues()).filter((issue) => issue.taskId && issue.severity === "warning");
    expect(issues.map((issue) => `${issue.taskName} ${place(issue)} ${issue.title}`)).toEqual([
      'notebook src/notebook.py:4 Change the sync.exclude pattern "src/helpers.py" in databricks.yml: it stops "src/helpers.py" from being deployed, so it may be missing at run time.',
      'notebook src/notebook.py:5 Add "src/ignored/**" to sync.include: .gitignore stops it from being deployed, so it may be missing at run time.',
      'notebook src/notebook.py:6 Change the sync.exclude pattern "src/lib/dates.py" in databricks.yml: it stops "src/lib/dates.py" from being deployed, so it may be missing at run time.',
      'python_file src/main.py:1 Change the sync.exclude pattern "src/helpers.py" in databricks.yml: it stops "src/helpers.py" from being deployed, so it may be missing at run time.',
      // In the module the notebook imports, which is uploaded.
      'through_a_module src/shared.py:1 Add "src/ignored/**" to sync.include: .gitignore stops it from being deployed, so it may be missing at run time.',
      'each src/in_a_loop.py:2 Change the sync.exclude pattern "src/helpers.py" in databricks.yml: it stops "src/helpers.py" from being deployed, so it may be missing at run time.',
    ]);
    expect(new Set(issues.map((issue) => `${issue.severity} ${issue.kind}`))).toEqual(new Set(["warning excluded_from_sync"]));
    expect(new Set(issues.map((issue) => issue.id)).size).toBe(issues.length);
  });

  test("is listed once per module, with every task it stops", async () => {
    const listed = oncePerNotebookLine(await fixtureIssues()).filter((issue) => issue.severity === "warning");
    expect(listed.map((issue) => [place(issue), issue.tasks ?? issue.taskName])).toEqual([
      ["src/notebook.py:4", ["notebook", "python_file", "each"]],
      ["src/notebook.py:5", ["notebook", "through_a_module"]],
      ["src/notebook.py:6", "notebook"],
      ["pipeline/orders.py:2", undefined],
      ["etl/transformations/daily.py:2", undefined],
    ]);
  });

  test("a pipeline gets one per module, found beside its source or in its root_path", async () => {
    const issues = (await fixtureIssues()).filter((issue) => issue.resourceId && issue.severity === "warning");
    expect(issues.map((issue) => `${issue.resourceId} ${place(issue)} ${issue.title}`)).toEqual([
      'resources.pipelines.beside_the_source pipeline/orders.py:2 Change the sync.exclude pattern "pipeline/common.py" in databricks.yml: it stops "pipeline/common.py" from being deployed, so it may be missing at run time.',
      'resources.pipelines.root_path etl/transformations/daily.py:2 Change the sync.exclude pattern "etl/utilities/**" in databricks.yml: it stops "etl/utilities" from being deployed, so it may be missing at run time.',
    ]);
  });

  test("near miss (excluded_from_sync): a note, and no warning, when the run may get the module another way", async () => {
    const withTask = async (change: (task: Task, job: ReturnType<typeof jobOf>) => void) => {
      const issues = await fixtureIssues((bundle) => change(jobOf(bundle).tasks.find((task) => task.task_key === "python_file")!, jobOf(bundle)));
      return issues.filter((issue) => issue.taskName === "python_file").map(({ severity, kind }) => `${severity} ${kind}`);
    };
    const [warning, note] = [["warning excluded_from_sync"], ["info check_incomplete"]];
    expect(await withTask(() => undefined)).toEqual(warning);
    expect(await withTask((task) => { delete task.environment_key; task.existing_cluster_id = "0101-000000-abc"; })).toEqual(note);
    // Whatever the package is called: its name doesn't say what is in it.
    for (const dependency of ["helpers==1.0", "acme-helpers", "pandas", "${var.wheel}"]) {
      expect(await withTask((_, job) => { job.environments[0]!.spec.dependencies = [dependency]; })).toEqual(note);
    }
  });

  test("the note says what is known and what isn't, once for the tasks that share it, and isn't a problem", async () => {
    const notes = (await fixtureIssues()).filter((issue) => issue.severity === "info");
    expect(notes.every(isNotChecked)).toBe(true);
    expect(oncePerNotebookLine(notes).map((issue) => [issue.taskName ?? issue.resourceId, place(issue), issue.title])).toEqual([
      ["wheel", "src/main.py:1", 'Not checked: "src/helpers.py" isn\'t deployed, and the run may get it another way, such as from a package.'],
      ["resources.pipelines.own_cluster", "pipeline/orders.py:2", 'Not checked: "pipeline/common.py" isn\'t deployed, and the run may get it another way, such as from a package.'],
    ]);
    expect(notes[0]!.fixHint).toBe("If nothing else brings it, the run may fail. Remove the pattern from sync.exclude in databricks.yml (line 7), or change it so it no longer matches this file.");
  });
});

describe("the local modules a task's file imports", () => {
  let folder: string | undefined;
  afterEach(() => { if (folder) rmSync(folder, { recursive: true, force: true }); folder = undefined; });

  const elsewhere = async (...from: Parameters<typeof importsOf>) => (await importsOf(...from))?.mayComeFromElsewhere;

  /** What each import needs, for a `main.py` next to these files. */
  const needs = async (...from: Parameters<typeof importsOf>) => (await importsOf(...from))?.imports.flatMap((each) => each.needs.map((need) =>
    path.relative(folder!, "file" in need ? need.file : need.folder).split(path.sep).join("/")));

  async function importsOf(main: string, files: Record<string, string>, alsoRuns: string[] = []) {
    folder = mkdtempSync(path.join(os.tmpdir(), "dbi-imports-"));
    for (const [name, text] of Object.entries({ "main.py": main, ...files })) {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      writeFileSync(path.join(folder, name), text);
    }
    const found = await findLocalImports(path.join(folder, "main.py"), alsoRuns.map((file) => path.join(folder!, file)));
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

  test.each<[string, string, Record<string, string>]>([
    ["code that changes where Python looks", "import sys\nsys.path.append('../lib')\nimport a", { "a.py": "" }],
    ["a module that changes where Python looks", "import a", { "a.py": "import sys\nsys.path.insert(0, 'x')" }],
    ["a notebook that moves to another folder", "# MAGIC %cd ../lib\nimport a", { "a.py": "" }],
    ["a file handed to Spark", "sc.addPyFile('a.zip')\nimport a", { "a.py": "" }],
    ["a pip install of a local wheel", "# MAGIC %pip install ../dist/a-1.0-py3-none-any.whl\nimport a", { "a.py": "" }],
    ["pip started as a program", 'import subprocess, sys\nsubprocess.check_call([\n    sys.executable, "-m", "pip",\n    "install", name])\nimport a', { "a.py": "" }],
    ["pip called from code", "import pip\npip.main(['install', name])\nimport a", { "a.py": "" }],
    ["a pip install in a notebook", "# MAGIC %pip install -q other==1.0\nimport a", { "a.py": "" }],
  ])("may come from elsewhere: %s", async (_, main, files) => {
    expect(await elsewhere(main, files)).toBe(true);
  });

  test("not because of the word install, or a pip that installs nothing", async () => {
    expect(await elsewhere("import a\nprint('pip', a)\n# then\nsteps = ['install']\n# MAGIC %pip list", { "a.py": "" })).toBe(false);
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
    const found = async (root?: string) => (await findLocalImports(path.join(folder!, "etl/steps/a.py"), [], root && path.join(folder!, root)))?.imports.length;
    expect(await found()).toBeUndefined();
    expect(await found("etl")).toBe(2);
    write("etl/steps/helpers.py");
    expect(await found("etl")).toBe(1);
  });

  test("a notebook it loads with %run may change where Python looks", async () => {
    expect(await elsewhere("import a", { "a.py": "", "setup.py": "x = 1" }, ["setup.py"])).toBe(false);
    expect(await elsewhere("import a", { "a.py": "", "setup.py": "import sys\nsys.path.append('x')" }, ["setup.py"])).toBe(true);
  });
});

describe("what a task's compute may install", () => {
  test.each<[string, Record<string, unknown>, boolean]>([
    ["nothing of its own", {}, false],
    ["an empty cluster list", { clusters: [] }, false],
    ["its own clusters", { clusters: [{ label: "default" }] }, true],
    ["a package", { environment: { dependencies: ["pandas"] } }, true],
    ["a wheel", { environment: { dependencies: ["./dist/a.whl"] } }, true],
    ["a wheel library", { libraries: [{ whl: "./dist/a.whl" }] }, true],
  ])("a pipeline with %s", (_, pipeline, expected) => {
    expect(pipelineMayInstall(pipeline)).toBe(expected);
  });

  const job = {
    job_clusters: [
      { job_cluster_key: "plain", new_cluster: { spark_version: "17.3.x-scala2.13" } },
      { job_cluster_key: "scripted", new_cluster: { init_scripts: [{}] } },
    ],
    environments: [
      { environment_key: "plain", spec: { environment_version: "4", dependencies: ["pandas"] } },
      { environment_key: "bare", spec: { environment_version: "4", dependencies: [] } },
      { environment_key: "unknown", spec: { environment_version: "4", dependencies: "${var.packages}" } },
      { environment_key: "project", spec: { project_environment: "." } },
    ],
  };
  test.each<[string, Record<string, unknown>, boolean]>([
    ["serverless notebook", {}, false],
    ["an environment", { environment_key: "plain" }, true],
    ["an environment that installs nothing", { environment_key: "bare" }, false],
    ["dependencies from a variable", { environment_key: "unknown" }, true],
    ["a JAR", { libraries: [{ jar: "/Volumes/a.jar" }] }, false],
    ["the project's own environment", { environment_key: "project" }, true],
    ["an environment that isn't there", { environment_key: "other" }, true],
    ["a job cluster", { job_cluster_key: "plain" }, false],
    ["a job cluster with an init script", { job_cluster_key: "scripted" }, true],
    ["a job cluster that isn't there", { job_cluster_key: "other" }, true],
    ["its own cluster with a policy", { new_cluster: { policy_id: "x" } }, true],
    ["an existing cluster", { existing_cluster_id: "x" }, true],
    ["a package from PyPI", { libraries: [{ pypi: { package: "my-lib==1" } }, { jar: "/Volumes/a.jar" }] }, true],
    ["a wheel", { libraries: [{ whl: "./dist/*.whl" }] }, true],
    ["a requirements file", { libraries: [{ requirements: "/Workspace/r.txt" }] }, true],
  ])("with %s", (_, task, expected) => {
    expect(mayInstall(task, job)).toBe(expected);
  });
});
