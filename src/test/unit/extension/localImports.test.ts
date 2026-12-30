import { afterEach, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { otherSources, pipelineOtherSources } from "../../../bundle/importUploadChecks.js";
import { findLocalImports, installedName } from "../../../bundle/localImports.js";
import { isNotChecked } from "../../../bundle/notCheckedFindings.js";
import type { SyncExclusion } from "../../../bundle/syncRules.js";
import { leftOutWords } from "../../../bundle/uploadChecks.js";
import { buildNotCheckedItems, taskNotChecked } from "../../../webview/lib/notCheckedItems.js";
import type { TaskIssue } from "../../../webview/lib/taskIssues.js";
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

  test("the note says which rule leaves the file out, once for the tasks that share it, and isn't a problem", async () => {
    const installing = await fixtureIssues((bundle) => { jobOf(bundle).environments[0]!.spec.dependencies = ["pandas==2.2.3", "acme-mylib"]; });
    const notes = installing.filter((issue) => issue.severity === "info");
    expect(notes.every(isNotChecked)).toBe(true);
    expect(notes.map((issue) => [issue.taskName ?? issue.resourceId, issue.taskHint])).toEqual([
      ["wheel", "It may come from helpers-1.0-py3-none-any.whl. To deploy the file:"],
      ["python_file", "It may come from pandas or acme-mylib. To deploy the file:"],
      ["resources.pipelines.own_cluster", "It may come from the cluster. To deploy the file:"],
    ]);
    expect(oncePerNotebookLine(notes).map((issue) => [issue.tasks, issue.taskHint, place(issue), issue.title])).toEqual([
      [["wheel", "python_file"], undefined, "src/main.py:1", 'Not checked: sync.exclude leaves "src/helpers.py" out of the deploy. Unless the run gets it another way, it may fail.'],
      [undefined, "It may come from the cluster. To deploy the file:", "pipeline/orders.py:2", 'Not checked: sync.exclude leaves "pipeline/common.py" out of the deploy. Unless the run gets it another way, it may fail.'],
    ]);
    expect(notes[0]!.fixHint).toBe("Remove the pattern from sync.exclude in databricks.yml (line 7), or change it so it no longer matches this file.");
  });

  test("the graph's list has one line for the file, and a task's details say where it may come from", async () => {
    const notes = (await fixtureIssues((bundle) => { jobOf(bundle).environments[0]!.spec.dependencies = ["pandas"]; })).filter(isNotChecked) as TaskIssue[];
    const lines = buildNotCheckedItems({ nodes: [], edges: [] }, null, notes, false);
    expect(lines.map(({ subtitle, taskId, line }) => [subtitle, taskId, line])).toEqual([["2 tasks", undefined, 1], [undefined, undefined, 2]]);
    const task = notes.find((note) => note.taskName === "python_file")!;
    expect(taskNotChecked(task.taskId!, notes, false)[0]!.fixHint).toMatch(/^It may come from pandas\. To deploy the file: Remove the pattern /);
    // One task alone is still named, and opens.
    expect(buildNotCheckedItems({ nodes: [], edges: [] }, null, [task], false)).toMatchObject([{ subtitle: "python_file", taskId: task.taskId }]);
  });

  test("each rule that leaves a file out is named", () => {
    const root = path.resolve("/b");
    const words = (exclusion: SyncExclusion) => leftOutWords("src/a.py", exclusion, root);
    expect(words({ rule: "gitignore", gitignoreFile: path.join(root, ".gitignore") })).toBe('.gitignore leaves "src/a.py" out of the deploy');
    // Not committed, so another computer may deploy the file.
    expect(words({ rule: "gitignore", gitignoreFile: path.join(root, ".git", "info", "exclude"), source: "info_exclude" })).toMatch(/ on this computer leaves "src\/a\.py" out of the deploy$/);
    expect(words({ rule: "sync_exclude" })).toBe('sync.exclude leaves "src/a.py" out of the deploy');
    expect(words({ rule: "sync_paths", paths: ["lib"] })).toBe('sync.paths leaves "src/a.py" out of the deploy');
    expect(words({ rule: "symlink", link: path.join(root, "src/a.py"), folder: false })).toBe('the deploy leaves out "src/a.py", as it is a link');
    expect(words({ rule: "symlink", link: path.join(root, "src"), folder: true })).toBe('the deploy leaves out "src/a.py", as it is in a folder that is a link');
  });
});

describe("the local modules a task's file imports", () => {
  let folder: string | undefined;
  afterEach(() => { if (folder) rmSync(folder, { recursive: true, force: true }); folder = undefined; });

  const elsewhere = async (...from: Parameters<typeof importsOf>) => (await importsOf(...from))?.otherSources;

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

  const [INSTALLED, PLACE] = ["something the run installs", "another folder or file"];
  test.each<[string, string, Record<string, string>, string[]]>([
    ["code that changes where Python looks", "import sys\nsys.path.append('../lib')\nimport a", { "a.py": "" }, [PLACE]],
    ["a module that changes where Python looks", "import a", { "a.py": "import sys\nsys.path.insert(0, 'x')" }, [PLACE]],
    ["a notebook that moves to another folder", "# MAGIC %cd ../lib\nimport a", { "a.py": "" }, [PLACE]],
    ["a file handed to Spark", "sc.addPyFile('a.zip')\nimport a", { "a.py": "" }, [PLACE]],
    ["a pip install", "# MAGIC %pip install -q other==1.0 'acme-mylib[x]>=2'  # both\nimport a", { "a.py": "" }, ["other", "acme-mylib"]],
    ["a pip install of a local wheel", "# MAGIC %pip install ../dist/a-1.0-py3-none-any.whl\nimport a", { "a.py": "" }, ["a-1.0-py3-none-any.whl"]],
    ["a pip install with an address", "# MAGIC %pip install --index-url https://me:secret@example.com/simple a\nimport a", { "a.py": "" }, [INSTALLED]],
    ["pip started as a program", 'import subprocess, sys\nsubprocess.check_call([\n    sys.executable, "-m", "pip",\n    "install", name])\nimport a', { "a.py": "" }, [INSTALLED]],
    ["pip called from code", "import pip\npip.main(['install', name])\nimport a", { "a.py": "" }, [INSTALLED]],
  ])("may come from elsewhere: %s", async (_, main, files, expected) => {
    expect(await elsewhere(main, files)).toEqual(expected);
  });

  /** Which imports come after code that may have brought the module, by file and line. */
  const after = async (...from: Parameters<typeof importsOf>) => (await importsOf(...from))?.imports.map((each) => `${path.basename(each.file)}:${each.line}${each.afterOtherCode ? " after" : ""}`);

  // There are more ways to bring a module than can be listed, so any code that isn't known to be harmless counts (#1397).
  test.each([
    ["writes the file", "open('a.py', 'w').write('X = 1')"],
    ["runs a program", "import subprocess\nsubprocess.run(['uv', 'pip', 'sync', 'r.txt'])"],
    ["copies files", "dbutils.fs.cp('/Volumes/m/a.py', 'file:/tmp/a.py')"],
    ["runs a notebook", "dbutils.notebook.run('./setup', 60)"],
    ["calls a package", "from acme import setup\nsetup()"],
    ["calls its own function", "def go():\n    pass\ngo()"],
    ["makes an object of its own class", "class A:\n    pass\nA()"],
    ["calls something it was given", "import json\njson = other\njson.load(1)"],
    ["uses a decorator of its own", "def d(f):\n    return f\n@d\ndef g():\n    pass"],
    ["changes something outside the file", "import acme\nacme.path[:0] = ['x']"],
    ["has a call in a branch", "if x:\n    go()"],
    ["has a call as a default", "def f(x=go()):\n    pass"],
    ["has a call in text", 'x = f"{go()}"'],
    ["does something with a new session", "from pyspark.sql import SparkSession\nSparkSession.builder.appName('x').getOrCreate().addFile('a.py')"],
    ["loads a module of the bundle in a try", "try:\n    import setup\nexcept ImportError:\n    pass"],
    ["doesn't parse", "x = = 1"],
    ["has a %sh cell", "# MAGIC %sh cp /Volumes/m/a.py ."],
    ["has a %%writefile cell", "# MAGIC %%writefile a.py\n# MAGIC X = 1"],
    ["has a %conda cell", "# MAGIC %conda install a"],
    ["has a line for the shell", "!cp /Volumes/m/a.py ."],
  ])("near miss (excluded_from_sync): code before the import %s", async (_, code) => {
    const files = { "a.py": "", "setup.py": "" };
    expect((await after(`${code}\nimport a`, files))?.at(-1)).toMatch(/^main\.py:\d+ after$/);
    // The same code below the import comes too late.
    if (!code.includes("= =")) expect((await after(`import a\n${code}`, files))?.[0]).toBe("main.py:1");
  });

  test.each([
    ["imports", "from __future__ import annotations\nimport os, sys\nimport pandas as pd\nfrom acme import x"],
    ["values and text", '"Text."\nX = 1\nY: int = [X, {"a": -X}]\nZ, W = str(X), f"{X}"\nX += 1'],
    ["functions and classes", "import acme\ndef f(x=1):\n    acme.go()\nclass A(acme.B):\n    y = 1\n    @property\n    def z(self):\n        return open('a')\ng = lambda: acme.go()"],
    ["the usual set-up", "import logging, os, warnings\nfrom dataclasses import dataclass\nlogging.basicConfig(level=logging.INFO)\nlogger = logging.getLogger(__name__)\nwarnings.filterwarnings('ignore')\nenv = os.environ.get('ENV', 'dev')\n@dataclass\nclass A:\n    x: int"],
    ["widgets and Spark settings", "dbutils.widgets.text('a', 'b')\na = dbutils.widgets.get('a')\nspark.conf.set('spark.sql.shuffle.partitions', 8)"],
    ["a session", "from pyspark.sql import SparkSession, functions as F\nspark = SparkSession.builder.appName('x').config('a', 'b').getOrCreate()\nc = F.col('a')"],
    ["a pipeline's table", "from pyspark import pipelines as dp\n@dp.table(name='x')\ndef t():\n    return spark.range(1)"],
    ["text cells and display magics", "# Databricks notebook source\n# MAGIC %md\n# MAGIC Text\n# COMMAND ----------\n# MAGIC %load_ext autoreload\n# MAGIC %autoreload 2\n# COMMAND ----------"],
  ])("code before the import that brings nothing: %s", async (_, code) => {
    expect((await after(`${code}\nimport a`, { "a.py": "" }))?.at(-1)).toMatch(/^main\.py:\d+$/);
  });

  test("code runs in the order Python loads the files", async () => {
    // b.py runs all of its code before main.py goes on, and its own import comes after the call above it.
    expect(await after("import a\nimport b\nimport c", { "a.py": "", "b.py": "go()\nimport d", "c.py": "", "d.py": "" }))
      .toEqual(["main.py:1", "main.py:2", "b.py:2 after", "main.py:3 after"]);
    expect(await after("import a\ngo()\nimport b", { "a.py": "import c", "b.py": "import d", "c.py": "", "d.py": "" }))
      .toEqual(["main.py:1", "a.py:1", "main.py:3 after", "b.py:1 after"]);
  });

  test("a notebook it loads with %run counts as code before the import when it does more than set values", async () => {
    expect(await after("# MAGIC %run ./setup\nimport a", { "a.py": "", "setup.py": "x = 1" }, ["setup.py"])).toEqual(["main.py:2"]);
    expect(await after("# MAGIC %run ./setup\nimport a", { "a.py": "", "setup.py": "go()" }, ["setup.py"])).toEqual(["main.py:2 after"]);
    expect(await after("# MAGIC %run ./setup\nimport a", { "a.py": "", "b.py": "", "setup.py": "import b" }, ["setup.py"])).toEqual(["main.py:2 after"]);
  });

  test("a long chain on a session builder is read quickly", async () => {
    const chain = `SparkSession.builder${".config('a', 'b')".repeat(200)}`;
    expect(await after(`${chain}.getOrCreate()\nimport a`, { "a.py": "" })).toEqual(["main.py:2"]);
    expect(await after(`${chain}.other()\nimport a`, { "a.py": "" })).toEqual(["main.py:2 after"]);
  });

  test("not because of the word install, or a pip that installs nothing", async () => {
    expect(await elsewhere("import a\nprint('pip', a)\n# then\nsteps = ['install']\n# MAGIC %pip list", { "a.py": "" })).toEqual([]);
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
    expect(await elsewhere("import a", { "a.py": "", "setup.py": "x = 1" }, ["setup.py"])).toEqual([]);
    expect(await elsewhere("import a", { "a.py": "", "setup.py": "import sys\nsys.path.append('x')" }, ["setup.py"])).toEqual(["another folder or file"]);
  });
});

describe("what a task's compute may have a module from", () => {
  const [CLUSTER, INSTALLED] = ["the cluster", "something the run installs"];
  test.each<[string, string]>([
    ["pandas==2.2.3", "pandas"],
    ["acme-mylib[extra] >= 1.0, <2", "acme-mylib"],
    ["ruamel.yaml", "ruamel.yaml"],
    ["./dist/a-1.0-py3-none-any.whl", "a-1.0-py3-none-any.whl"],
    ["/Volumes/main/default/libs/a.whl", "a.whl"],
    ["-r ../requirements.txt", "requirements.txt"],
    ["acme @ https://me:secret@example.com/a.zip", "acme"],
    // Never repeated: a password, or a value that isn't filled in.
    ["https://me:secret@example.com/a.whl", INSTALLED],
    ["--extra-index-url https://me:secret@example.com/simple", INSTALLED],
    ["git+https://me:secret@example.com/a.git", INSTALLED],
    ["${var.wheel}", INSTALLED],
    ["-e .", INSTALLED],
  ])("%s is named %s", (dependency, expected) => {
    expect(installedName(dependency)).toBe(expected);
  });

  test.each<[string, Record<string, unknown>, string[]]>([
    ["nothing of its own", {}, []],
    ["an empty cluster list", { clusters: [] }, []],
    ["its own clusters", { clusters: [{ label: "default" }] }, [CLUSTER]],
    ["a package", { environment: { dependencies: ["pandas"] } }, ["pandas"]],
    ["a wheel", { environment: { dependencies: ["./dist/a.whl"] } }, ["a.whl"]],
    ["a wheel library", { libraries: [{ whl: "./dist/a.whl" }] }, ["a.whl"]],
    ["an environment that installs nothing", { environment: { environment_version: "4", dependencies: [] } }, []],
    ["an environment with a setting that isn't known", { environment: { something_new: "x" } }, [INSTALLED]],
    ["an environment from a variable", { environment: "${var.environment}" }, [INSTALLED]],
    ["its own names and query settings", { configuration: { region: "eu", "spark.sql.ansi.enabled": "true" } }, []],
    ["Spark settings that may add files", { configuration: { "spark.submit.pyFiles": "/Volumes/a.zip" } }, [INSTALLED]],
  ])("a pipeline with %s", (_, pipeline, expected) => {
    expect(pipelineOtherSources(pipeline)).toEqual(expected);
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
  test.each<[string, Record<string, unknown>, string[]]>([
    ["serverless notebook", {}, []],
    ["an environment", { environment_key: "plain" }, ["pandas"]],
    ["an environment that installs nothing", { environment_key: "bare" }, []],
    ["dependencies from a variable", { environment_key: "unknown" }, [INSTALLED]],
    ["a JAR", { libraries: [{ jar: "/Volumes/a.jar" }] }, []],
    ["the project's own environment", { environment_key: "project" }, [INSTALLED]],
    ["an environment that isn't there", { environment_key: "other" }, [INSTALLED]],
    ["a job cluster", { job_cluster_key: "plain" }, []],
    ["a job cluster with an init script", { job_cluster_key: "scripted" }, [CLUSTER]],
    ["a job cluster that isn't there", { job_cluster_key: "other" }, [CLUSTER]],
    ["its own cluster with a policy", { new_cluster: { policy_id: "x" } }, [CLUSTER]],
    ["an existing cluster", { existing_cluster_id: "x" }, [CLUSTER]],
    ["a cluster with the usual settings", { new_cluster: { spark_version: "x", num_workers: 0, custom_tags: { a: "b" }, spark_env_vars: {}, policy_id: null, spark_conf: { "spark.master": "local[*]", "spark.databricks.cluster.profile": "singleNode", "spark.databricks.delta.preview.enabled": "true", "spark.sql.ansi.enabled": "true" } } }, []],
    ["a cluster with environment variables", { new_cluster: { spark_env_vars: { PYTHONPATH: "/Volumes/a" } } }, [CLUSTER]],
    ["a cluster whose Spark settings may add files", { new_cluster: { spark_conf: { "spark.submit.pyFiles": "/Volumes/a.zip" } } }, [CLUSTER]],
    ["a cluster with a setting that isn't known", { new_cluster: { something_new: "x" } }, [CLUSTER]],
    ["a cluster from a variable", { new_cluster: "${var.cluster}" }, [CLUSTER]],
    ["a package from PyPI", { libraries: [{ pypi: { package: "my-lib==1" } }, { jar: "/Volumes/a.jar" }] }, ["my-lib"]],
    ["a wheel", { libraries: [{ whl: "./dist/*.whl" }] }, [INSTALLED]],
    ["a requirements file", { libraries: [{ requirements: "/Workspace/r.txt" }] }, ["r.txt"]],
  ])("with %s", (_, task, expected) => {
    expect(otherSources(task, job)).toEqual(expected);
  });
});
