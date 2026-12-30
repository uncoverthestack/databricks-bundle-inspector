import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { pipelineSettingUse } from "../../../bundle/pipelineSettings.js";
import { collectWatchSpec } from "../../../bundle/watchedFiles.js";

// Settings pipeline code reads that the bundle doesn't set (#1125): live, serverless, CLI v1.32.0
// and v1.33.0. The fixture's JSON is what the CLI prints for the structural preview.
const bundleRoot = path.resolve(__dirname, "../../fixtures/pipeline-settings");

type Settings = Record<string, unknown>;

async function inspect(edit: (pipelines: Record<string, Settings>, bundle: ParsedBundleConfig) => void = () => undefined, target?: string) {
  const bundle = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  edit(bundle.resources?.pipelines as Record<string, Settings>, bundle);
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, bundleRoot));
  const issues = buildInspectorIssues(graph, bundle, [], bundleRoot, target).filter((issue) => issue.kind === "pipeline_setting_not_set");
  return { bundle, graph, issues };
}

const key = (issue: { resourceId?: string }) => issue.resourceId!.replace("resources.pipelines.", "");
const keysOf = (issues: Array<{ resourceId?: string }>) => [...new Set(issues.map(key))].sort();

describe("a setting the pipeline's code reads and the bundle doesn't set", () => {
  test("is one warning per pipeline and name, on the line that reads it", async () => {
    const { issues } = await inspect();
    expect(issues.map((issue) => `${key(issue)} ${path.basename(issue.file!)}:${issue.line} ${issue.title}`).sort()).toEqual([
      'bundle_variable bundle_variable.sql:2 "var.catalog" may not be set. Pipeline "bundle_variable" doesn\'t have it under configuration, so ${var.catalog} may be read as empty text.',
      'jupyter reader.ipynb:18 "landing_path" may not be set. Pipeline "jupyter" doesn\'t have it under configuration, so the run may fail.',
      'letter_case region_only.sql:2 "region" may not be set. Pipeline "letter_case" has "Region" under configuration, and letter case counts, so ${region} may be read as empty text.',
      'orders orders.py:7 "source_table" may not be set. Pipeline "orders" doesn\'t have it under configuration, so the run may fail.',
      'orders regions.sql:3 "region" may not be set. Pipeline "orders" doesn\'t have it under configuration, so ${region} may be read as empty text.',
      'set_statement set_above.sql:4 "start_date" may not be set. SET in this file may not fill ${start_date} in a serverless pipeline, so it may be read as empty text.',
    ]);
    expect(new Set(issues.map((issue) => issue.severity))).toEqual(new Set(["warning"]));
  });

  test("names the other places that read it, and shows what to write", async () => {
    const { issues } = await inspect();
    const find = (pipeline: string, name: string) => issues.find((issue) => issue.id === `pipeline-setting:resources.pipelines.${pipeline}:${name}`)!;
    expect(find("orders", "source_table").detail).toBe("Also read at src/regions.sql:6");
    expect(find("orders", "region").detail).toBe("Also read at src/regions.sql:6");
    expect(find("orders", "source_table").fixHint).toContain('Add source_table under configuration in pipeline "orders", or give the read a default: spark.conf.get("source_table", "...").');
    expect(find("letter_case", "region").fixHint).toBe('Write the name the same way in both places: "region" here, "Region" in pipeline "letter_case".');
    expect(find("bundle_variable", "var.catalog").fixHint).toBe(
      'Add catalog: ${var.catalog} under configuration in pipeline "bundle_variable", then read ${catalog} here. Bundle variables are only filled in YAML files.');
  });

  test("near miss (pipeline_setting_not_set): a set name, a default, a handled read, a branch, a comment, a name Databricks sets and code that never runs get no warning", async () => {
    const warned = keysOf((await inspect()).issues);
    for (const quiet of ["all_set", "near_misses"]) expect(warned).not.toContain(quiet);
  });

  test("near miss: what the files don't settle is not judged", async () => {
    const warned = keysOf((await inspect()).issues);
    // A name only one target sets, the pipeline's own clusters, SET on classic compute, a name an
    // imported module sets, and a source in the workspace.
    for (const quiet of ["set_by_a_target", "own_clusters", "set_statement_classic", "set_by_a_module", "source_not_read"]) {
      expect(warned).not.toContain(quiet);
    }
  });

  test("with a target, only what the CLI resolved for it counts", async () => {
    const resolved = (configuration: Settings | undefined) => (pipelines: Record<string, Settings>, bundle: ParsedBundleConfig) => {
      delete bundle.targets;
      if (configuration) pipelines.set_by_a_target!.configuration = configuration;
    };
    expect(keysOf((await inspect(resolved(undefined), "dev")).issues)).toContain("set_by_a_target");
    expect(keysOf((await inspect(resolved({ region: "eu" }), "prod")).issues)).not.toContain("set_by_a_target");
  });

  test("near miss: a configuration or a target's settings that aren't fully written leave the pipeline unjudged", async () => {
    const edits: Array<(orders: Settings) => void> = [
      (orders) => { orders.configuration = "${var.settings}"; },
      (orders) => { orders.configuration = { "${var.name}": "x" }; },
      (orders) => { orders.clusters = "${var.clusters}"; },
      (orders) => { orders.libraries = [...(orders.libraries as unknown[]), "${var.library}"]; },
    ];
    for (const edit of edits) {
      expect(keysOf((await inspect((pipelines) => edit(pipelines.orders!))).issues)).not.toContain("orders");
    }
    for (const override of ["${var.pipeline}", { configuration: "${var.settings}" }, { clusters: [{ label: "default" }] }, { libraries: [{ file: { path: "src/more.py" } }] }]) {
      const { issues } = await inspect((_, bundle) => {
        bundle.targets = { prod: { resources: { pipelines: { orders: override } } } } as unknown as NonNullable<ParsedBundleConfig["targets"]>;
      });
      expect(keysOf(issues)).not.toContain("orders");
    }
  });

  test("an empty configuration or clusters list is the same as none", async () => {
    const { issues } = await inspect((pipelines) => { Object.assign(pipelines.orders!, { configuration: null, clusters: [] }); });
    expect(issues.filter((issue) => key(issue) === "orders").map((issue) => issue.id.split(":").at(-1)).sort()).toEqual(["region", "source_schema", "source_table"]);
  });

  test("a name one mistake away is offered in the fix, and one that isn't alike is not", async () => {
    const hint = async (given: string) => (await inspect((pipelines) => { pipelines.orders!.configuration = { [given]: "x" }; }))
      .issues.find((issue) => issue.id.endsWith("orders:source_table"))!.fixHint;
    expect(await hint("source_tabel")).toContain('It has "source_tabel": if you meant that one, use the same name here.');
    expect(await hint("source_schema")).not.toContain("It has");
  });

  test("a module that sets one is watched, so changing it checks again", async () => {
    const { graph, bundle } = await inspect();
    const spec = collectWatchSpec(graph, bundle, bundleRoot, []);
    expect(spec.files.has(path.join(bundleRoot, "src/uses_module.py"))).toBe(true);
    expect(spec.files.has(path.join(bundleRoot, "src/helpers/defaults.py"))).toBe(true);
  });
});

describe("the settings a pipeline's sources read and set", () => {
  let root: string;
  let count = 0;
  beforeAll(() => { root = mkdtempSync(path.join(tmpdir(), "dbi-settings-")); });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  /** The names left to judge, as `name` or `name (SET)`; `undefined` when nothing is. */
  async function left(sources: Record<string, string>, others: Record<string, string> = {}) {
    const folder = path.join(root, String(count++));
    for (const [name, text] of Object.entries({ ...sources, ...others })) {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      writeFileSync(path.join(folder, name), text);
    }
    const use = await pipelineSettingUse(Object.keys(sources).map((name) => path.join(folder, name)), [folder, path.join(folder, "src")]);
    return use?.reads.length ? use.reads.map((read) => (read.afterSqlSet ? `${read.name} (SET)` : read.name)) : undefined;
  }
  const READ = 'spark.conf.get("a")';
  const table = (body: string, decorator = "@dp.table", imports = "from pyspark import pipelines as dp") => `${imports}\n${decorator}\ndef t():\n    ${body}\n`;

  test.each([
    ["at the top", READ],
    ["as key=", 'spark.conf.get(key="a")'],
    ["in an f-string", `x = f"{${READ}}.t"`],
    ["with or, which doesn't handle a failure", `x = ${READ} or "b"`],
    ["as a condition", `if ${READ} == "x":\n    pass`],
    ["as what a loop goes over", `for x in ${READ}.split(","):\n    pass`],
    ["in a table function", table(`return spark.table(${READ})`)],
    ["in a view function with an alias", table(`return spark.table(${READ})`, "@pl.temporary_view()", "import pyspark.pipelines as pl")],
    ["in a table with expectations", table(`return spark.table(${READ})`, '@dlt.table(name="x")\n@dlt.expect("ok", "id > 0")', "import dlt")],
    ["in a decorator's argument", table("return spark.range(1)", `@dp.table(name=${READ})`)],
    ["in a function a table calls", `def f():\n    return ${READ}\n${table("return f()")}`],
    ["with an imported session", `from databricks.sdk.runtime import spark\n${READ}`],
    ["with its own session", `from pyspark.sql import SparkSession\nspark = SparkSession.builder.getOrCreate()\n${READ}`],
  ])("a Python read %s counts", async (_, code) => {
    expect(await left({ "a.py": code })).toEqual(["a"]);
  });

  test.each([
    ["with a default", 'spark.conf.get("a", "b")'],
    ["with arguments built at run time", "spark.conf.get(*args)"],
    ["of a name built at run time", 'spark.conf.get(f"{x}.a")'],
    ["in a try", `try:\n    ${READ}\nexcept KeyError:\n    pass`],
    ["in a branch", `if x:\n    ${READ}`],
    ["in the other half of a condition", `x = ${READ} if y else 1`],
    ["after or", `x = y or ${READ}`],
    ["in a loop", `for x in y:\n    ${READ}`],
    ["in a with", `with suppress(Exception):\n    ${READ}`],
    ["in a lambda", `f = lambda: ${READ}`],
    ["in a list comprehension", `x = [${READ} for y in z]`],
    ["in a class", `class A:\n    def f(self):\n        return ${READ}`],
    ["in a function nobody calls", `def f():\n    return ${READ}`],
    ["in a function called in a try", `def f():\n    return ${READ}\ntry:\n    f()\nexcept Exception:\n    pass`],
    ["in functions that only call each other", `def f():\n    g()\n    return ${READ}\ndef g():\n    f()`],
    ["in a function defined twice", `def f():\n    return 1\ndef f():\n    return ${READ}\nf()`],
    ["under another decorator", table(`return ${READ}`, "@dp.table\n@retry")],
    ["in an event hook", table(`return ${READ}`, "@dp.on_event_hook")],
    ["in a table decorator from elsewhere", table(`return ${READ}`, "@mylib.table", "import mylib")],
    ["on something else called spark", `spark = Fake()\n${READ}`],
    ["on another object", 'other.conf.get("a")'],
  ])("a Python read %s doesn't", async (_, code) => {
    expect(await left({ "a.py": code })).toBeUndefined();
  });

  test.each([
    ["spark.conf.set", 'spark.conf.set("a", 1)'],
    ["spark.conf.set in a branch", 'if x:\n    spark.conf.set(key="a", value=1)'],
    ["a name for spark.conf", 'c = spark.conf\nc.set("a", 1)'],
    ["a session builder", 'SparkSession.builder.config("a", 1).getOrCreate()'],
    ["SET in spark.sql", 'spark.sql("SET a = 1")'],
    ["a loop over names", "for k, v in d.items():\n    spark.conf.set(k, v)"],
    ["a name built at run time", 'c = spark.conf\nc.set(f"{x}", 1)'],
    ["a builder's map", "SparkSession.builder.config(map=d)"],
    ["other code given spark.conf", "init(spark.conf)"],
    ["other code given its set", "s = spark.conf.set"],
    ["a SET whose name isn't known", 'spark.sql(f"SET {k} = {v}")'],
    ["%run", "# Databricks notebook source\n# MAGIC %run ./other"],
  ])("a name another source may set is left out: %s", async (_, code) => {
    expect(await left({ "a.py": READ, "b.py": code })).toBeUndefined();
  });

  // A package the bundle doesn't have may set any name with the session it gets (#1395).
  test.each([
    ["a function", "from mylib import configure\nconfigure(spark)"],
    ["a function, by keyword", "import mylib\nmylib.setup(session=spark)"],
    ["a class", "import mylib as m\nm.Settings(spark).apply()"],
    ["a function in a package of Databricks Labs", "from databricks.labs.dqx.engine import DQEngine\nDQEngine(spark)"],
    ["its own session", "from pyspark.sql import SparkSession\nimport mylib\nmylib.setup(SparkSession.getActiveSession())"],
    ["another name for the session", "import mylib\ns = session = spark\nmylib.setup(s)"],
    ["an attribute with the session", "import mylib\nclass A:\n    def __init__(self):\n        self.session = spark\n    def go(self):\n        mylib.setup(self.session)"],
    ["the session in a list", "import mylib\nmylib.setup([spark])"],
    ["a function that returns the session", "import mylib\ndef get():\n    return spark\nmylib.setup(get())"],
    ["the session as an attribute", "import mylib\nmylib.session = spark"],
    ["an object it made", "import mylib\nloader = mylib.Loader()\nloader.run(spark)"],
    ["a class in the file that builds on one of its own", "from mylib import Base\nclass A(Base):\n    pass\nA(spark)"],
    ["a module loaded by name", 'import importlib\nimportlib.import_module("mylib").setup(spark)'],
  ])("near miss (pipeline_setting_not_set): %s from outside the bundle gets the session", async (_, code) => {
    expect(await left({ "a.py": `${code}\n${READ}` })).toBeUndefined();
    expect(await left({ "a.py": READ, "b.py": code })).toBeUndefined();
    expect(await left({ "a.sql": "SELECT '${a}'", "b.py": code })).toBeUndefined();
  });

  test("near miss (pipeline_setting_not_set): a module of the bundle gets the session, and imports a package from outside", async () => {
    const helpers = (text: string) => ({ "helpers.py": `${text}\ndef go(s):\n    mylib.setup(s)` });
    const code = `from helpers import go\ngo(spark)\n${READ}`;
    expect(await left({ "a.py": code }, helpers("import mylib"))).toBeUndefined();
    // The same names, all in the bundle: nothing else can set one.
    expect(await left({ "a.py": code }, { ...helpers("import mylib"), "mylib.py": "def setup(s):\n    print(s)" })).toEqual(["a"]);
  });

  test.each([
    ["the package doesn't get the session", "import mylib\nmylib.setup()\nx = spark.table('t')"],
    ["PySpark and Delta get it", "import mylib\nfrom delta.tables import DeltaTable\nDeltaTable.forName(spark, 'x')"],
    ["it is only looked at", "import mylib\nprint(spark)\nif spark is None:\n    pass\nassert isinstance(spark, object)"],
    ["it is a parameter's name", "import mylib\ndef f(spark, x: int = 1):\n    return spark.table('t')\nf(spark=1)"],
    ["it only gets another name", "import mylib\nfrom pyspark.sql import SparkSession\ns = SparkSession.builder.getOrCreate()\ns.table('t')"],
    ["only code in the bundle gets it", "def f(s):\n    return s.table('t')\nf(spark)"],
    ["only packages Databricks compute has are there", "import dlt, json, pandas as pd\nfrom databricks.sdk import WorkspaceClient\ndef f(s):\n    return s.table('t')\nf(spark)"],
  ])("a name is still judged when %s", async (_, code) => {
    expect(await left({ "a.py": `${code}\n${READ}` })).toEqual(["a"]);
  });

  test("a name set in a module is left out, at any depth, also through a relative import", async () => {
    const modules = { "src/lib/__init__.py": "from .one import go", "src/lib/one.py": "from . import two", "src/lib/two.py": 'def go(spark):\n    spark.conf.set("a", 1)' };
    expect(await left({ "p/a.py": `import lib\n${READ}` }, modules)).toBeUndefined();
    expect(await left({ "p/a.py": `import lib\n${READ}` }, { ...modules, "src/lib/two.py": 'def go(spark):\n    spark.conf.set("b", 1)' })).toEqual(["a"]);
  });

  test("SQL reads count in names, text and backticks, and not in comments, function bodies or other forms", async () => {
    expect(await left({ "a.sql": "SELECT ${one}, '${two}', `${three}` FROM x" })).toEqual(["one", "two", "three"]);
    expect(await left({ "a.sql": "-- ${a}\n/* ${b} */ SELECT '${1}', '${env:HOME}', '\\${c}', ${ e }, ${} AS $$ ${d} $$" })).toBeUndefined();
  });

  test("SET above a SQL read in its file was tested; anywhere else it wasn't, so the name is left out", async () => {
    const read = "SELECT '${a}'";
    expect(await left({ "a.sql": `SET a = 1;\n${read}` })).toEqual(["a (SET)"]);
    expect(await left({ "a.sql": `SET \`a\`='x';\n${read}` })).toEqual(["a (SET)"]);
    expect(await left({ "a.sql": `${read};\nSET a = 1` })).toBeUndefined();
    expect(await left({ "a.sql": read, "b.sql": "SET a = 1" })).toBeUndefined();
    expect(await left({ "a.py": READ, "b.sql": "SET a = 1" })).toBeUndefined();
    expect(await left({ "a.sql": `-- SET a = 1\n${read}` })).toEqual(["a"]);
    expect(await left({ "a.sql": `SET \${k} = 1;\n${read}` })).toBeUndefined();
    expect(await left({ "a.sql": `SET a;\n${read}` })).toEqual(["a"]);
  });

  test("a source or module that can't be read is named, and leaves the pipeline unjudged", async () => {
    const folder = path.join(root, "unreadable");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "a.py"), READ);
    writeFileSync(path.join(folder, "b.ipynb"), "not a notebook");
    const failed: string[] = [];
    expect(await pipelineSettingUse([path.join(folder, "a.py"), path.join(folder, "b.ipynb")], [], (file) => failed.push(file))).toBeUndefined();
    expect(failed).toEqual([path.join(folder, "b.ipynb")]);
  });

  test("a notebook's cells in another language aren't read for settings", async () => {
    expect(await left({ "a.py": "# Databricks notebook source\n# MAGIC %sql\n# MAGIC SELECT '${a}'" })).toBeUndefined();
    expect(await left({ "a.sql": "-- Databricks notebook source\nSELECT '${a}'\n-- COMMAND ----------\n-- MAGIC %python\n-- MAGIC spark.conf.get(\"b\")" })).toEqual(["a"]);
  });
});
