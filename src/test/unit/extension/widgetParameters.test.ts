import { describe, test, expect, beforeAll } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import {
  extractBundleGraph,
  type ParsedBundleConfig,
} from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";
import { notebookViews } from "../../../bundle/code/notebookViews.js";

const bundleRoot = path.resolve(__dirname, "../../fixtures/widget-parameters");

const RESOURCE_FILES = ["resources/widget_parameters.job.yml", "resources/git_sourced.job.yml"];

// Without a target, `databricks bundle validate -o json` returns these values unchanged
// (checked on CLI v1.17.0), so the fixture YAML stands in for the CLI output.
function fixtureConfig(): ParsedBundleConfig {
  const jobs: Record<string, unknown> = {};
  for (const file of RESOURCE_FILES) {
    const parsed = parse(readFileSync(path.join(bundleRoot, file), "utf8")) as {
      resources: { jobs: Record<string, unknown> };
    };
    Object.assign(jobs, parsed.resources.jobs);
  }
  return {
    bundle: { name: "widget_parameters" },
    include: RESOURCE_FILES,
    resources: { jobs },
  } as ParsedBundleConfig;
}

describe("widget and parameter mismatches", () => {
  let issues: InspectorIssue[];

  beforeAll(async () => {
    const config = fixtureConfig();
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
    issues = buildInspectorIssues(graph, config, [], bundleRoot).filter(
      (issue) =>
        issue.kind === "widget_not_set" ||
        issue.kind === "unused_parameter" ||
        issue.kind === "parameters_not_checked",
    );
  });

  function summary(issue: InspectorIssue): string {
    const file = path.relative(bundleRoot, issue.file ?? "").split(path.sep).join("/");
    return `${issue.severity} ${issue.taskName}: ${issue.title} @ ${file}:${issue.line}`;
  }

  // See the fixture README for why each case is or isn't reported.
  test("reports widgets no one passes, task parameters the notebook never reads, and what it couldn't check", () => {
    expect(issues.map(summary).sort()).toEqual([
      'info dynamic_reads: Not checked whether the notebook uses "a", "c": it reads widgets by names only known at runtime. @ src/dynamic_reads.py:3',
      'info python_notebook: Parameter "schema_name" may not be used: the notebook doesn\'t read a widget with that name. @ resources/widget_parameters.job.yml:13',
      'info python_notebook: Parameter "unused_flag" may not be used: the notebook doesn\'t read a widget with that name. @ resources/widget_parameters.job.yml:14',
      'info widgets_object: Not checked whether the notebook uses "warehouse_id": it reads widgets by names only known at runtime. @ src/widgets_object.py:6',
      'warning for_each_item: Notebook reads widget "missing_inner", which this task may not pass. @ src/item_notebook.py:3',
      'warning python_notebook: Notebook reads widget "run_date", which this task may not pass. @ src/py_notebook.py:9',
      'warning python_notebook: Notebook reads widget "schema", which this task may not pass. @ src/py_notebook.py:7',
      'warning runs_child: Notebook "./child_setup", run with %run, reads widget "batch_id", which may not be set. @ src/child_setup.py:5',
      'warning sql_notebook: Notebook reads widget "region", which this task may not pass. @ src/sql_notebook.sql:10',
    ]);
    expect(issues.filter((issue) => issue.kind === "parameters_not_checked").map((issue) => `${issue.taskName}:${issue.line}`).sort()).toEqual([
      "dynamic_reads:3",
      "widgets_object:6",
    ]);
    expect(issues.filter((issue) => issue.taskName === "mixed_languages")).toEqual([]);
  });

  test("reports the unused parameter when an added word rules out a suggestion (#948)", () => {
    expect(issues.some((issue) => issue.title.startsWith('Parameter "schema_name"'))).toBe(true);
  });
});

// Git on Windows checks files out with CRLF line endings by default.
describe("%run in a notebook with CRLF line endings", () => {
  test("is read with its target and widget values", () => {
    const content = '# Databricks notebook source\r\n# MAGIC %run ./child_setup $region="eu"\r\n';
    expect(notebookViews(content, { jupyter: false, fileLanguage: "python" }).runs).toEqual([
      { target: "./child_setup", args: { region: "eu" }, line: 2 },
    ]);
  });
});

describe("guarded widget reads, dead code, cross-language defaults, and parameters_not_checked", () => {
  async function inspectTempNotebook(
    code: string,
    baseParameters?: Record<string, string>,
  ): Promise<InspectorIssue[]> {
    const dir = mkdtempSync(path.join(tmpdir(), "widget-guards-"));
    try {
      writeFileSync(path.join(dir, "nb.py"), `# Databricks notebook source\n${code}\n`);
      const config = fixtureConfig();
      config.bundle = { name: "widget_guards" };
      config.include = [];
      config.resources = {
        jobs: {
          j: {
            name: "j",
            tasks: [
              {
                task_key: "t",
                notebook_task: {
                  notebook_path: "./nb.py",
                  ...(baseParameters ? { base_parameters: baseParameters } : {}),
                },
              },
            ],
          },
        },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, dir));
      return buildInspectorIssues(graph, config, [], dir).filter(
        (issue) =>
          issue.kind === "widget_not_set" ||
          issue.kind === "unused_parameter" ||
          issue.kind === "parameters_not_checked",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("near miss (widget_not_set): Item 3: a try with an except, and getAll() membership guards", async () => {
    // Whatever the except catches, does or has for a comment (#1454).
    for (const handler of ['except Exception:\n    env = "dev"', 'except Exception:  # not passed in dev\n    env = "dev"', "except KeyError:\n    raise"]) {
      expect([handler, await inspectTempNotebook(`try:\n    env = dbutils.widgets.get("env")\n${handler}`)]).toEqual([handler, []]);
    }

    expect(
      await inspectTempNotebook(
        [
          'if "env" in dbutils.widgets.getAll():',
          '    env = dbutils.widgets.get("env")',
        ].join("\n"),
      ),
    ).toEqual([]);

    expect(
      await inspectTempNotebook(
        [
          "widgets = dbutils.widgets.getAll()",
          'if "env" in widgets:',
          '    env = dbutils.widgets.get("env")',
          'mode = dbutils.widgets.get("mode") if "mode" in dbutils.widgets.getAll() else "fast"',
        ].join("\n"),
      ),
    ).toEqual([]);

    // Passing a parameter used inside a guard must not emit unused_parameter or parameters_not_checked.
    expect(
      await inspectTempNotebook(
        [
          'if "env" in dbutils.widgets.getAll():',
          '    env = dbutils.widgets.get("env")',
        ].join("\n"),
        { env: "prod" },
      ),
    ).toEqual([]);
  });

  test("Item 3: still warns when a try has only a finally or getAll() checks another name", async () => {
    const onlyFinally = await inspectTempNotebook(
      [
        "try:",
        '    env = dbutils.widgets.get("env")',
        "finally:",
        "    print(1)",
      ].join("\n"),
    );
    expect(onlyFinally.map((i) => `${i.kind}:${i.line}`)).toEqual(["widget_not_set:3"]);

    const wrongGuard = await inspectTempNotebook(
      [
        'if "other" in dbutils.widgets.getAll():',
        '    env = dbutils.widgets.get("env")',
      ].join("\n"),
    );
    expect(wrongGuard.map((i) => `${i.kind}:${i.line}`)).toEqual(["widget_not_set:3"]);
  });

  test("Item 4: ignores widget reads and creates inside if False:", async () => {
    expect(
      await inspectTempNotebook(
        [
          "if False:",
          '    env = dbutils.widgets.get("env")',
        ].join("\n"),
      ),
    ).toEqual([]);

    const deadCreateBeforeLiveRead = await inspectTempNotebook(
      [
        "if False:",
        '    dbutils.widgets.text("env", "dev")',
        'env = dbutils.widgets.get("env")',
      ].join("\n"),
    );
    expect(deadCreateBeforeLiveRead.map((i) => `${i.kind}:${i.line}`)).toEqual(["widget_not_set:4"]);
  });

  test("Item 9: allows SQL-created widgets read in Python and still flags uncreated reads", async () => {
    expect(
      await inspectTempNotebook(
        [
          "# MAGIC %sql",
          "# MAGIC CREATE WIDGET TEXT sql_w DEFAULT 'from_sql'",
          "",
          "# COMMAND ----------",
          "",
          'val = dbutils.widgets.get("sql_w")',
        ].join("\n"),
      ),
    ).toEqual([]);

    const uncreated = await inspectTempNotebook(
      [
        "# MAGIC %sql",
        "# MAGIC SELECT :never_created",
        "",
        "# COMMAND ----------",
        "",
        'val = dbutils.widgets.get("also_never_created")',
      ].join("\n"),
    );
    expect(uncreated.map((i) => i.kind)).toEqual(["widget_not_set", "widget_not_set"]);
  });

  // Live, serverless, CLI v1.31.0, 2026-12-11, 2 runs each (#1003): getCurrentBindings()
  // returned the task's base_parameters and the job's parameters, as getAll() did.
  test("getCurrentBindings() reads every parameter, as getAll() does", async () => {
    // The note points at the line of the call: line 2 is the first after the header.
    for (const [code, line] of [
      ["params = dict(dbutils.notebook.entry_point.getCurrentBindings())\nenv = params[\"env\"]", 2],
      ["entry = dbutils.notebook.entry_point\nparams = entry.getCurrentBindings()", 3],
      ["params = dbutils.widgets.getAll()", 2],
    ] as const) {
      const issues = await inspectTempNotebook(code, { env: "prod" });
      expect([code, issues.map((issue) => `${issue.kind} @${issue.line}`)]).toEqual([code, [`parameters_not_checked @${line}`]]);
    }
  });

  // Live, same runs: with "env" not passed, both forms were False, and the read under them
  // was skipped; with it passed, both were True and the read returned it.
  test("a membership test on getCurrentBindings() guards a read, as on getAll()", async () => {
    for (const test of ['"env" in dbutils.notebook.entry_point.getCurrentBindings()', '"env" in dbutils.notebook.entry_point.getCurrentBindings().keys()']) {
      const issues = await inspectTempNotebook(`if ${test}:\n    env = dbutils.widgets.get("env")\nelse:\n    env = "fallback"`);
      expect([test, issues.map((issue) => issue.kind)]).toEqual([test, []]);
    }
  });

  test("near miss (widget_not_set): a membership test on getCurrentBindings() for another name guards nothing", async () => {
    const issues = await inspectTempNotebook('if "other" in dbutils.notebook.entry_point.getCurrentBindings():\n    env = dbutils.widgets.get("env")');
    expect(issues.map((issue) => issue.kind)).toEqual(["widget_not_set"]);
  });

  test("near miss (unused_parameter): another entry_point method still leaves the parameter unread", async () => {
    const issues = await inspectTempNotebook("ctx = dbutils.notebook.entry_point.getDbutils()", { env: "prod" });
    expect(issues.map((issue) => issue.kind)).toEqual(["unused_parameter"]);
  });

  test("near miss (parameters_not_checked): stays quiet when every task parameter is read by name", async () => {
    const issues = await inspectTempNotebook(
      [
        'env = dbutils.widgets.get("env")',
        "all_widgets = dbutils.widgets.getAll()",
      ].join("\n"),
      { env: "prod" },
    );
    expect(issues).toEqual([]);
  });
});
