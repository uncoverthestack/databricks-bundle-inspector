import { describe, test, expect } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";

const bundleRoot = path.resolve(__dirname, "../../fixtures/schema-renamed-in-target");
const RESOURCE_FILES = ["resources/schemas.yml"];

// The structural preview keeps names as written and lists every target with its mode and
// presets (checked with `bundle validate -o json`, CLI v1.25.0), so the fixture YAML stands
// in for the CLI output. Both targets pass validate.
function fixtureConfig(targets: Record<string, unknown>, extra: Record<string, unknown> = {}): ParsedBundleConfig {
  const parsed = parse(readFileSync(path.join(bundleRoot, RESOURCE_FILES[0]!), "utf8")) as { resources: Record<string, unknown> };
  return {
    bundle: { name: "schema_renamed_in_target" },
    include: RESOURCE_FILES,
    resources: parsed.resources,
    targets,
    ...extra,
  } as unknown as ParsedBundleConfig;
}

async function findings(config: ParsedBundleConfig, targetName?: string): Promise<InspectorIssue[]> {
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
  return buildInspectorIssues(graph, config, [], bundleRoot, targetName).filter((issue) => issue.kind === "schema_renamed_in_target");
}

function summary(issue: InspectorIssue): string {
  const file = path.relative(bundleRoot, issue.file ?? "").split(path.sep).join("/");
  return `${issue.taskName ?? issue.resourceId}: ${issue.title} @ ${file}:${issue.line}`;
}

const FIXTURE_TARGETS = { dev: { mode: "development", default: true }, staging: {} };
const IN_DEV = 'reads "dbi_sales", but in dev, the bundle\'s "dbi_sales" schema is created as "dev_<you>_dbi_sales".';

describe("schema names a target renames (issue 235)", () => {
  // See the fixture README for why each case is or isn't reported.
  test("reports written names in code and parameters, once per file or parameter", async () => {
    // The bare `schema: dbi_sales` and job parameter `target_schema: dbi_sales` are read only in
    // Python, so they may be labels and are not reported (#1000).
    expect((await findings(fixtureConfig(FIXTURE_TARGETS))).map(summary).sort()).toEqual([
      `literal_parameter: Parameter "table" ${IN_DEV} @ resources/schemas.yml:31`,
      `sql_code: This code ${IN_DEV} @ src/reads_table.sql:2`,
    ]);
  });

  test("says how to fix it with the schema's own reference", async () => {
    const issues = await findings(fixtureConfig(FIXTURE_TARGETS));
    expect(issues.find((issue) => issue.taskName === "sql_code")?.fixHint).toBe(
      "Pass ${resources.schemas.sales.name} to the task and read it in the code, if you meant the bundle's schema.",
    );
    expect(issues.find((issue) => issue.taskName === "literal_parameter")?.fixHint).toBe(
      "Use ${resources.schemas.sales.name} if you meant the bundle's schema.",
    );
  });

  test("says nothing when no target renames schemas", async () => {
    expect(await findings(fixtureConfig({ staging: {}, prod: { mode: "production" } }))).toEqual([]);
    // A target's empty prefix wins over the bundle's (CLI v1.25.0).
    expect(await findings(fixtureConfig({ qa: { presets: { name_prefix: "" } } }, { presets: { name_prefix: "root_" } }))).toEqual([]);
    expect(await findings(fixtureConfig(FIXTURE_TARGETS, { experimental: { skip_name_prefix_for_schema: true } }))).toEqual([]);
    expect(await findings(fixtureConfig({ odd: { presets: { name_prefix: "[ ] " } } }))).toEqual([]);
  });

  test("names the targets that rename, and doesn't guess a custom prefix's result", async () => {
    const qa = (await findings(fixtureConfig({ qa: { presets: { name_prefix: "qa_" } } }))).find((issue) => issue.taskName === "sql_code");
    expect(qa?.title).toBe('This code reads "dbi_sales", but the bundle\'s "dbi_sales" schema gets a name prefix.');
    // Development mode with the bundle's prefix uses that prefix, not dev_<you>_ (CLI v1.25.0).
    const [devRoot] = await findings(fixtureConfig({ dev: { mode: "development" } }, { presets: { name_prefix: "root_" } }));
    expect(devRoot?.title).toContain('but the bundle\'s "dbi_sales" schema gets a name prefix.');
    // An empty prefix in development mode still gives dev_<you>_ (CLI v1.24.0, issue 235).
    const [devEmpty] = await findings(fixtureConfig({ dev: { mode: "development", presets: { name_prefix: "" } } }));
    expect(devEmpty?.title).toContain('"dev_<you>_dbi_sales"');
    const [both] = await findings(fixtureConfig({ dev: { mode: "development" }, qa: { presets: { name_prefix: "qa_" } } }));
    expect(both?.title).toContain('in dev and qa, the bundle\'s "dbi_sales" schema gets a name prefix.');
  });

  test("a target that gives the parameter the schema's own reference isn't named", async () => {
    const withTable = (table: unknown, taskKey = "literal_parameter") =>
      ({ jobs: { uses_schema: { tasks: [{ task_key: taskKey, notebook_task: { base_parameters: { table } } }] } } });
    const parameter = async (targets: Record<string, unknown>, extra = {}) =>
      (await findings(fixtureConfig(targets, extra))).filter((issue) => issue.taskName === "literal_parameter").map((issue) => issue.title);
    const fixed = "workspace.${resources.schemas.sales.name}.orders";
    const dev = { mode: "development" };
    expect(await parameter({ dev: { ...dev, resources: withTable(fixed) }, prod: {} })).toEqual([]);
    // Only the target that still has the written name is named, and with what it creates.
    expect(await parameter({ dev, qa: { presets: { name_prefix: "qa_" }, resources: withTable(fixed) } })).toEqual([`Parameter "table" ${IN_DEV}`]);
    // Controls: another task, another wrong value, or nothing where the target has a setting of its own.
    expect(await parameter({ dev: { ...dev, resources: withTable(fixed, "sql_code") } })).toHaveLength(1);
    expect(await parameter({ dev: { ...dev, resources: withTable("dbi_sales.customers") } })).toHaveLength(1);
    expect(await parameter({ dev: { ...dev, resources: withTable(null) } })).toHaveLength(1);
    // Names and values with variables are filled in first, as the CLI does.
    const variables = { which: { default: "literal" }, good: { default: "other.orders" }, bad: { default: "dbi_sales.orders" } };
    expect(await parameter({ dev: { ...dev, resources: withTable("${var.good}", "${var.which}_parameter") } }, { variables })).toEqual([]);
    expect(await parameter({ dev: { ...dev, resources: withTable("${var.bad}") } }, { variables })).toHaveLength(1);
  });

  test("the same for a job parameter, and for the task of a for_each_task", async () => {
    const config = (targets: Record<string, unknown>, jobValue: string, taskValue: string) => {
      const inner = (table: string) => ({ task_key: "inner", notebook_task: { notebook_path: "../src/reads_widget.py", base_parameters: { table } } });
      return fixtureConfig(targets, { resources: {
        schemas: schemasOf(fixtureConfig({})),
        jobs: { j: { name: "j", parameters: [{ name: "t", default: jobValue }], tasks: [{ task_key: "each", for_each_task: { inputs: "[1]", task: inner(taskValue) } }] } },
      } });
    };
    const wrong = "dbi_sales.orders";
    const fixed = "${resources.schemas.sales.name}.orders";
    const job = { parameters: [{ name: "t", default: fixed }], tasks: [{ task_key: "each", for_each_task: { task: { notebook_task: { base_parameters: { table: fixed } } } } }] };
    expect(await findings(config({ dev: { mode: "development" } }, wrong, wrong))).toHaveLength(2);
    expect(await findings(config({ dev: { mode: "development", resources: { jobs: { j: job } } } }, wrong, wrong))).toEqual([]);
  });

  test("a target that gives the schema another name doesn't rename the written one", async () => {
    const named = (name: string) => ({ dev: { mode: "development", resources: { schemas: { sales: { name } } } } });
    expect(await findings(fixtureConfig(named("dev_sales")))).toEqual([]);
    expect(await findings(fixtureConfig(named("dbi_sales")))).toHaveLength(2);
  });

  // Live on CLI 0.299.0 and 1.34.0, 2027-01-01 (#1506).
  test("a prefix from a variable counts only in the targets where it adds something", async () => {
    const titled = async (targets: Record<string, unknown>, prefix: string) =>
      (await findings(fixtureConfig(targets, { presets: { name_prefix: prefix }, variables: { prefix: { default: "" }, unset: { description: "d" } } })))
        .filter((issue) => issue.taskName === "sql_code").map((issue) => issue.title.replace(/^.* but in /, ""));
    const set = { variables: { prefix: "test_" } };
    expect(await titled({ prod: {} }, "${var.prefix}")).toEqual([]);
    expect(await titled({ test: set, prod: {} }, "${var.prefix}")).toEqual(['test, the bundle\'s "dbi_sales" schema gets a name prefix.']);
    // An empty one in development mode gives dev_<you>_.
    expect(await titled({ dev: { mode: "development" } }, "${var.prefix}")).toEqual(['This code reads "dbi_sales", but the bundle\'s "dbi_sales" schema is created as "dev_<you>_dbi_sales".']);
    expect(await titled({ prod: {} }, "${workspace.current_user.short_name}")).toHaveLength(1);
    expect(await titled({ prod: {} }, "${bundle.target}_")).toHaveLength(1);
    expect(await titled({ prod: {} }, "x_${var.unset}")).toHaveLength(1);
    // Not known from the files: nothing is said without the target.
    expect(await titled({ prod: {}, dev: { mode: "development" } }, "${var.unset}")).toEqual([]);
  });

  test("a schema named by a variable is skipped", async () => {
    const config = fixtureConfig(FIXTURE_TARGETS);
    (config.resources!.schemas as Record<string, { name: string }>).sales!.name = "${var.schema}";
    expect(await findings(config)).toEqual([]);
  });
});

// Recorded from this fixture on CLI v1.30.0 (user name replaced): with a target, `bundle validate`
// renames the schemas, keeps parameters and `${resources...}` references as written, and lists
// no targets (issue 603).
const recordedPreview = () => JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
const recordedDev = () => JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.dev.json"), "utf8")) as ParsedBundleConfig;
type Schemas = { schemas?: Record<string, { name: string }> };
const schemasOf = (config: ParsedBundleConfig) => (config.resources as Schemas).schemas!;
const targetsOf = (config: ParsedBundleConfig) => (config as { targets: Record<string, { resources?: Schemas }> }).targets;

describe("with a target picked (issue 603)", () => {
  const atTarget = async (target: string, preview: ParsedBundleConfig | undefined, deployedName?: string) => {
    const config = recordedDev();
    if (deployedName) schemasOf(config).sales!.name = deployedName;
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
    return buildInspectorIssues(graph, config, [], bundleRoot, target, preview).filter((issue) => issue.kind === "schema_renamed_in_target");
  };

  test("reports the same places as the preview, with the name the target creates", async () => {
    const issues = await atTarget("dev", recordedPreview());
    expect(issues.map(summary).map((line) => line.split(": ")[0]).sort()).toEqual(
      ["literal_parameter", "sql_code"],
    );
    expect(issues.find((issue) => issue.taskName === "sql_code")?.title).toBe(
      'This code reads "dbi_sales", but in dev, the bundle\'s "dbi_sales" schema is created as "dev_me_dbi_sales".',
    );
    // The CLI drops the "_" of a "qa_" prefix (v1.30.0); its own result is shown.
    expect((await atTarget("qa", recordedPreview(), "qadbi_sales"))[0]?.title).toContain('is created as "qadbi_sales".');
  });

  test("says nothing when the target keeps the name or sets another one", async () => {
    expect(await atTarget("staging", recordedPreview(), "dbi_sales")).toEqual([]);
    const preview = recordedPreview();
    targetsOf(preview).over = { resources: { schemas: { sales: { name: "other_sales" } } } };
    expect(await atTarget("over", preview, "other_sales")).toEqual([]);
  });

  test("reads the written name from the target's own schema settings", async () => {
    const preview = recordedPreview();
    targetsOf(preview).dev!.resources = { schemas: { sales: { name: "dbi_sales" } } };
    delete (preview.resources as Schemas).schemas;
    expect(await atTarget("dev", preview)).toHaveLength(2);
  });

  test("says nothing without a preview, as the written names are unknown", async () => {
    expect(await atTarget("dev", undefined)).toEqual([]);
  });
});

describe("only the schema's place in a name counts (issue 603)", () => {
  const lines = async (code: string, catalog = "main") => {
    const root = mkdtempSync(path.join(tmpdir(), "schema-place-"));
    try {
      writeFileSync(path.join(root, "nb.sql"), `-- Databricks notebook source\n${code}\n`);
      const config = recordedPreview();
      config.resources = {
        schemas: { s: { name: "old_schema", catalog_name: catalog } },
        jobs: { j: { name: "j", tasks: [{ task_key: "t", notebook_task: { notebook_path: "./nb.sql" } }] } },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
      return buildInspectorIssues(graph, config, [], root).filter((issue) => issue.kind === "schema_renamed_in_target").map((issue) => issue.line);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test.each([
    "SELECT * FROM main.old_schema.orders",
    "SELECT * FROM old_schema.orders",
    "SELECT * FROM `main`.`old_schema`.orders",
  ])("reports SQL reference %s", async (code) => {
    expect(await lines(code)).toEqual([2]);
  });

  test.each([
    "SELECT * FROM main.unrelated.old_schema",
    "SELECT * FROM unrelated.old_schema",
    "SELECT * FROM archive.old_schema.orders",
  ])("says nothing about %s", async (code) => {
    expect(await lines(code)).toEqual([]);
  });

  test("a job parameter that uses the reference is not reported", async () => {
    const config = recordedPreview();
    config.resources = {
      schemas: { dbi_sales: { name: "dbi_sales", catalog_name: "workspace" } },
      jobs: { j: { name: "j", parameters: [{ name: "schema", default: "${resources.schemas.dbi_sales.name}" }], tasks: [{ task_key: "t", notebook_task: { notebook_path: "../src/comments_only.py" } }] } },
    };
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
    expect(buildInspectorIssues(graph, config, [], bundleRoot).filter((issue) => issue.kind === "schema_renamed_in_target")).toEqual([]);
  });

  test("a schema whose catalog is a variable can't rule out catalog.schema", async () => {
    expect(await lines('SELECT * FROM other.old_schema', "${var.catalog}")).toEqual([2]);
  });

  test("a SQL name stays on its written line", async () => {
    expect(await lines("SELECT 1;\n\nSELECT * FROM main.old_schema.orders")).toEqual([4]);
  });
});

describe("different catalog and non-schema dotted strings (Items 1 and 2)", () => {
  const inspectNotebook = async (
    fileName: string,
    content: string,
    opts: {
      catalog?: string | undefined;
      taskParameters?: Record<string, string>;
      jobParameters?: Array<{ name: string; default: string }>;
    } = {},
  ): Promise<InspectorIssue[]> => {
    const root = mkdtempSync(path.join(tmpdir(), "schema-fp-"));
    try {
      writeFileSync(path.join(root, fileName), content);
      const schemaDef: Record<string, unknown> = { name: "old_schema" };
      if ("catalog" in opts) {
        if (opts.catalog !== undefined) schemaDef.catalog_name = opts.catalog;
      } else {
        schemaDef.catalog_name = "main";
      }
      const taskKey = fileName.endsWith(".sql") ? "sql_task" : "notebook_task";
      const taskPayload = fileName.endsWith(".sql")
        ? { file: { path: `./${fileName}` }, warehouse_id: "wh", ...(opts.taskParameters ? { parameters: opts.taskParameters } : {}) }
        : { notebook_path: `./${fileName}`, ...(opts.taskParameters ? { base_parameters: opts.taskParameters } : {}) };
      const config = recordedPreview();
      config.resources = {
        schemas: { s: schemaDef },
        jobs: {
          j: {
            name: "j",
            ...(opts.jobParameters ? { parameters: opts.jobParameters } : {}),
            tasks: [{ task_key: "t", [taskKey]: taskPayload }],
          },
        },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
      return buildInspectorIssues(graph, config, [], root).filter((issue) => issue.kind === "schema_renamed_in_target");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test.each(["nb.py", "nb.ipynb"])("checks SQL cells but excludes Python strings in %s", async (fileName) => {
    const python = 'spark.table("main.old_schema.orders")\nspark.sql("SELECT * FROM main.old_schema.orders")';
    const sql = "SELECT * FROM main.old_schema.orders";
    const content = fileName.endsWith(".ipynb")
      ? JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: { language_info: { name: "python" } }, cells: [
        { cell_type: "code", metadata: {}, source: python.split(/(?<=\n)/), outputs: [], execution_count: null },
        { cell_type: "code", metadata: {}, source: [`%sql\n${sql}`], outputs: [], execution_count: null },
      ] }, null, 2)
      : `# Databricks notebook source\n${python}\n# COMMAND ----------\n# MAGIC %sql\n# MAGIC ${sql}\n`;
    const issues = await inspectNotebook(fileName, content);
    expect(issues).toHaveLength(1);
    const expectedLine = content.split("\n").findIndex((line) => fileName.endsWith(".ipynb") ? line.includes("%sql") : line.includes("# MAGIC SELECT")) + 1;
    expect(issues[0]?.line).toBe(expectedLine);
  });

  test("Item 1: ignores 3-part names in a different catalog when schema catalog is known", async () => {
    expect(
      await inspectNotebook("nb.py", '# Databricks notebook source\n# MAGIC %sql\n# MAGIC SELECT * FROM archive.old_schema.orders\n', { catalog: "main" }),
    ).toEqual([]);
    const sameCatalog = await inspectNotebook(
      "nb.py",
      '# Databricks notebook source\n# MAGIC %sql\n# MAGIC SELECT * FROM main.old_schema.orders\n',
      { catalog: "main" },
    );
    expect(sameCatalog.map((i) => i.line)).toEqual([3]);
  });

  test("Item 1: still warns on 3-part names when schema catalog is a variable or omitted", async () => {
    const varCatalog = await inspectNotebook(
      "nb.py",
      '# Databricks notebook source\n# MAGIC %sql\n# MAGIC SELECT * FROM archive.old_schema.orders\n',
      { catalog: "${var.catalog}" },
    );
    expect(varCatalog.map((i) => i.line)).toEqual([3]);

    const omittedCatalog = await inspectNotebook(
      "nb.py",
      '# Databricks notebook source\n# MAGIC %sql\n# MAGIC SELECT * FROM archive.old_schema.orders\n',
      { catalog: undefined },
    );
    expect(omittedCatalog.map((i) => i.line)).toEqual([3]);
  });

  test("a bare parameter value counts only when the SQL uses it as a schema (#1000)", async () => {
    const notebook = (sql: string) => `-- Databricks notebook source\n${sql}\n`;
    const named = async (sql: string, opts: Parameters<typeof inspectNotebook>[2]) =>
      (await inspectNotebook("nb.sql", notebook(sql), opts)).map((issue) => issue.title.split(" reads ")[0]);
    // The issue's case: a label that only matches the schema's name.
    expect(await named("SELECT * FROM main.landing.files WHERE layer = :layer", { taskParameters: { layer: "old_schema" } })).toEqual([]);
    // Used in a schema's place: reported, for a task parameter and a job parameter default.
    expect(await named("SELECT * FROM IDENTIFIER(:schema || '.orders')", { taskParameters: { schema: "old_schema" } }))
      .toEqual(['Parameter "schema"']);
    expect(await named("USE SCHEMA IDENTIFIER(:schema)", { jobParameters: [{ name: "schema", default: "old_schema" }] }))
      .toEqual(['Job parameter "schema"']);
    // A job parameter passed under another name.
    expect(await named("SELECT * FROM IDENTIFIER('main.' || :s || '.orders')", {
      taskParameters: { s: "{{job.parameters.src}}" },
      jobParameters: [{ name: "src", default: "old_schema" }],
    })).toEqual(['Job parameter "src"']);
    // A dotted value is still reported however it is used.
    expect(await named("SELECT 1", { taskParameters: { t: "old_schema.orders" } })).toEqual(['Parameter "t"']);
  });

  test("Item 1: checks catalog on YAML task and job parameters", async () => {
    expect(
      await inspectNotebook("nb.py", "# Databricks notebook source\nprint(1)\n", {
        catalog: "main",
        taskParameters: { tbl: "archive.old_schema.orders" },
        jobParameters: [{ name: "jt", default: "archive.old_schema.orders" }],
      }),
    ).toEqual([]);

    const same = await inspectNotebook("nb.py", "# Databricks notebook source\nprint(1)\n", {
      catalog: "main",
      taskParameters: { tbl: "main.old_schema.orders", dyn: "${var.catalog}.old_schema.orders" },
    });
    expect(same).toHaveLength(2);
  });

  test.each([
    'path = "old_schema.csv"',
    'path = "old_schema.parquet"',
    'path = "/data/old_schema.csv"',
    'path = "my.old_schema.json"',
    'url = "https://docs.old_schema.com/v1"',
    'url = "www.old_schema.com"',
    'host = "old_schema.com:8080"',
    'email = "user@old_schema.com"',
    'mod = importlib.import_module("company.old_schema.utils")',
    'log = logging.getLogger("company.old_schema.utils")',
    'mock.patch("company.old_schema.utils.fn")',
    'spark.conf.set("spark.old_schema.enabled", "true")',
    'msg = "Loaded spark.old_schema.enabled from config"',
    'msg = "Set spark.old_schema.enabled with default"',
    'cfg = "databricks.old_schema.mode"',
    'uri = "mlflow.old_schema.tracking"',
  ])("Item 2: ignores non-schema string %s even when catalog is unknown", async (code) => {
    expect(
      await inspectNotebook("nb.py", `# Databricks notebook source\n${code}\n`, { catalog: undefined }),
    ).toEqual([]);
  });

  test("Item 2: ignores filenames, URLs, and SDK config keys in YAML parameters", async () => {
    expect(
      await inspectNotebook("nb.py", "# Databricks notebook source\nprint(1)\n", {
        catalog: undefined,
        taskParameters: {
          file: "old_schema.csv",
          parquet: "/data/old_schema.parquet",
          url: "https://docs.old_schema.com/v1",
          www_host: "www.old_schema.org",
          port_host: "old_schema.net:8443",
          email: "user@old_schema.com",
          sdk_conf: "spark.old_schema.enabled",
        },
      }),
    ).toEqual([]);
  });

  test("keeps SQL identifiers while excluding Python table API strings", async () => {
    const spaced = await inspectNotebook(
      "nb.py",
      '# Databricks notebook source\nspark.table("`old_schema`.`my table`")\n',
      { catalog: "main" },
    );
    expect(spaced).toEqual([]);

    const orgTable = await inspectNotebook(
      "q.sql",
      "SELECT * FROM main.old_schema.org;\n",
      { catalog: "main" },
    );
    expect(orgTable.map((i) => i.line)).toEqual([1]);

    const quotedCsvInSql = await inspectNotebook(
      "q.sql",
      "SELECT * FROM `old_schema`.`csv`;\n",
      { catalog: "main" },
    );
    expect(quotedCsvInSql.map((i) => i.line)).toEqual([1]);

    const sparkCatalog = await inspectNotebook(
      "nb.py",
      '# Databricks notebook source\nspark.table("spark.old_schema.orders")\n',
      { catalog: "spark" },
    );
    expect(sparkCatalog).toEqual([]);

    const sparkSqlTable = await inspectNotebook(
      "nb.py",
      '# Databricks notebook source\nspark.sql("SELECT * FROM spark.old_schema.orders")\n',
      { catalog: undefined },
    );
    expect(sparkSqlTable).toEqual([]);
  });

  test("Item 2: ignores SQL table aliases and CTEs while keeping real table references", async () => {
    expect(
      await inspectNotebook("q.sql", "SELECT old_schema.amount FROM main.other.orders AS old_schema;\n", { catalog: "main" }),
    ).toEqual([]);
    expect(
      await inspectNotebook("q.sql", "SELECT old_schema.amount FROM main.other.orders old_schema;\n", { catalog: "main" }),
    ).toEqual([]);
    expect(
      await inspectNotebook(
        "q.sql",
        "WITH old_schema AS (SELECT 1 AS amount)\nSELECT old_schema.amount FROM old_schema;\n",
        { catalog: "main" },
      ),
    ).toEqual([]);
    expect(
      await inspectNotebook(
        "nb.py",
        '# Databricks notebook source\nspark.sql("""\nSELECT old_schema.amount\nFROM main.other.orders AS old_schema\n""")\n',
        { catalog: "main" },
      ),
    ).toEqual([]);

    const realTableWithAlias = await inspectNotebook(
      "q.sql",
      "SELECT old_schema.amount\nFROM main.old_schema.orders AS old_schema;\n",
      { catalog: "main" },
    );
    expect(realTableWithAlias.map((i) => i.line)).toEqual([2]);

    const commaJoined = await inspectNotebook(
      "q.sql",
      "SELECT * FROM main.other.a AS t,\nold_schema.orders;\n",
      { catalog: "main" },
    );
    expect(commaJoined.map((i) => i.line)).toEqual([2]);
  });
});
