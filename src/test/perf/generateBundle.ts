/**
 * Writes the large bundle the speed measurement checks (#823). The same size always gives
 * the same files. It holds a few deliberate mistakes, one kind for each part of the checks,
 * and the run expects exactly those findings: so it can tell that each part really ran.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { BundleGraph } from "../../bundle/graph/bundleGraph.js";

export interface BundleSize {
  jobs: number;
  /** Tasks in each job: notebook, SQL file and Python script tasks in turn. */
  tasksPerJob: number;
}

export const DEFAULT_SIZE: BundleSize = { jobs: 20, tasksPerJob: 30 };

/** Task keys, files and findings repeat at these intervals. */
const MISTAKE_EVERY_NOTEBOOK = 10;
const MISTAKE_EVERY_FILE = 10;
const MISTAKE_EVERY_JOB = 5;
const JOBS_PER_PIPELINE = 4;
const TABLES_PER_PIPELINE = 6;

const every = (count: number, interval: number) => Math.ceil(count / interval);

export function expectedCounts({ jobs, tasksPerJob }: BundleSize): { tasks: number; datasets: number; pythonSecrets: number; findings: Record<string, number> } {
  const notebooks = jobs * every(tasksPerJob, 3);
  const pipelines = every(jobs, JOBS_PER_PIPELINE);
  const sqlFiles = jobs * Math.floor((tasksPerJob + 1) / 3);
  const scripts = jobs * Math.floor(tasksPerJob / 3);
  // The last job runs no other job.
  const runJobs = jobs - 1;
  const findings: Record<string, number> = {
    widget_not_set: every(notebooks, MISTAKE_EVERY_NOTEBOOK),
    task_value_key_not_set: every(notebooks - jobs, MISTAKE_EVERY_NOTEBOOK),
    run_target_not_found: every(notebooks - jobs - 1, MISTAKE_EVERY_NOTEBOOK),
    sql_parameter_not_set: every(sqlFiles, MISTAKE_EVERY_FILE),
    task_value_unknown_task: every(scripts, MISTAKE_EVERY_FILE),
    invalid_outcome: every(jobs, MISTAKE_EVERY_JOB),
    run_job_parameter_not_declared: every(runJobs, MISTAKE_EVERY_JOB),
    pipeline_selection_not_found: 1,
    schema_renamed_in_target: every(jobs, MISTAKE_EVERY_JOB),
  };
  return {
    // Each job also has a condition, the task behind it and a for-each; each pipeline is run by one task.
    tasks: jobs * (tasksPerJob + 3) + runJobs + pipelines,
    // Each pipeline file creates one table, in SQL or Python. No finding comes from those, so the run counts them.
    datasets: pipelines * TABLES_PER_PIPELINE,
    pythonSecrets: (pipelines - 1) * Math.floor(TABLES_PER_PIPELINE / 3),
    findings: Object.fromEntries(Object.entries(findings).filter(([, count]) => count > 0)),
  };
}

/** The tables and views the pipelines' files create, as the data flow page counts them. */
export const datasetsIn = ({ nodes }: BundleGraph): number =>
  nodes.reduce((sum, { pipelineDataFlow }) => sum + (pipelineDataFlow?.nodes.filter(({ kind }) => kind !== "outside" && kind !== "files").length ?? 0), 0);

export function generateBundle(root: string, size: BundleSize): void {
  const write = (file: string, lines: string[]) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), `${lines.join("\n")}\n`);
  };
  write("databricks.yml", [
    "bundle:",
    "  name: speed_measurement",
    "include:",
    "  - resources/*.yml",
    "variables:",
    "  catalog:",
    "    default: main",
    "  prefix:",
    "    default: ${var.catalog}_sales",
    "  warehouse:",
    "    default: abc123",
    "targets:",
    "  dev:",
    "    default: true",
    "    mode: development",
    "  staging:",
    "    variables:",
    "      catalog: staging",
    "  prod:",
    "    variables:",
    "      catalog: prod",
    "    resources:",
    "      jobs:",
    "        job_0:",
    "          tags:",
    "            tier: production",
    "          parameters:",
    "            - name: run_date",
    "              default: \"2026-02-01\"",
  ]);
  write("resources/schemas.yml", [
    "resources:",
    "  schemas:",
    "    bronze:",
    "      name: bronze_raw",
    "      catalog_name: ${var.catalog}",
  ]);
  // Run with %run by every notebook after a job's first.
  write("src/shared/helpers.py", ["# Databricks notebook source", "def publish():", "    pass"]);
  write("src/shared/item.py", ["# Databricks notebook source", "item = dbutils.widgets.get(\"item\")", "print(item)"]);

  const pipelines = every(size.jobs, JOBS_PER_PIPELINE);
  for (let p = 0; p < pipelines; p++) {
    write(`resources/pipeline_${p}.yml`, [
      "resources:",
      "  pipelines:",
      `    pipeline_${p}:`,
      `      name: pipeline_${p}`,
      "      serverless: true",
      "      catalog: ${var.catalog}",
      "      schema: default",
      "      libraries:",
      "        - glob:",
      `            include: ../src/pipelines/p_${p}/**`,
    ]);
    for (let t = 0; t < TABLES_PER_PIPELINE; t++) {
      const from = t === 0 ? "samples.nyctaxi.trips" : `p${p}_table_${t - 1}`;
      // The first pipeline is SQL only: with Python the checks can't know every table, so
      // they stay quiet about a selection.
      if (p > 0 && t % 3 === 2) {
        write(`src/pipelines/p_${p}/table_${t}.py`, [
          "from pyspark import pipelines as dp",
          "",
          "@dp.materialized_view",
          `def p${p}_table_${t}():`,
          // Only the secret scan reads a pipeline's Python, so the run counts these reads.
          `    token = dbutils.secrets.get(scope="perf", key="p${p}_${t}")`,
          `    return spark.read.table("${from}")`,
        ]);
      } else {
        write(`src/pipelines/p_${p}/table_${t}.sql`, [
          `CREATE OR REFRESH MATERIALIZED VIEW p${p}_table_${t} AS`,
          `WITH base AS (SELECT * FROM ${from})`,
          "SELECT * FROM base WHERE 1 = 1;",
        ]);
      }
    }
  }

  let notebooks = 0;
  let readers = 0;
  let sqlFiles = 0;
  let scripts = 0;
  for (let j = 0; j < size.jobs; j++) {
    const yaml = [
      "resources:",
      "  jobs:",
      `    job_${j}:`,
      `      name: job_${j}`,
      "      parameters:",
      "        - name: catalog",
      "          default: ${var.catalog}",
      "        - name: run_date",
      "          default: \"2026-01-01\"",
      // Names a table in the bundle's own schema as written, which development mode renames.
      // Dotted: a plain name counts only where SQL uses it as a schema (#1000).
      ...(j % MISTAKE_EVERY_JOB === 0 ? ["        - name: source_table", "          default: bronze_raw.orders"] : []),
      "      tasks:",
    ];
    const task = (key: string, dependsOn: string | undefined, lines: string[], outcome?: string) => {
      yaml.push(`        - task_key: ${key}`);
      if (dependsOn) yaml.push("          depends_on:", `            - task_key: ${dependsOn}`, ...(outcome ? [`              outcome: "${outcome}"`] : []));
      yaml.push(...lines.map((line) => `          ${line}`));
    };
    for (let t = 0; t < size.tasksPerJob; t++) {
      const id = `${j}_${t}`;
      // A tree below task_0, so tasks branch and every one of them is downstream of it.
      const parent = t === 0 ? undefined : `task_${Math.floor((t - 1) / 2)}`;
      if (t % 3 === 0) {
        const unpassed = notebooks++ % MISTAKE_EVERY_NOTEBOOK === 0;
        const reader = t > 0 ? readers++ : -1;
        const missingValue = reader >= 0 && reader % MISTAKE_EVERY_NOTEBOOK === 0;
        const missingRun = reader >= 0 && reader % MISTAKE_EVERY_NOTEBOOK === 1;
        task(`task_${t}`, parent, [
          "notebook_task:",
          `  notebook_path: ../src/notebooks/n_${id}.py`,
          "  base_parameters:",
          `    table: \${var.prefix}_orders_${t}`,
          "    run_id: \"{{job.run_id}}\"",
        ]);
        write(`src/notebooks/n_${id}.py`, [
          "# Databricks notebook source",
          ...(t > 0 ? [`# MAGIC %run ../shared/${missingRun ? "no_such_helpers" : "helpers"}`, "", "# COMMAND ----------", ""] : []),
          // Every file differs: Python code is read once per distinct text.
          `notebook = "n_${id}"`,
          "",
          "# COMMAND ----------",
          "",
          "name = dbutils.widgets.get(\"table\")",
          "catalog = dbutils.widgets.get(\"catalog\")",
          ...(unpassed ? ["region = dbutils.widgets.get(\"region\")"] : []),
          "run = dbutils.widgets.get(\"run_id\")",
          ...(t > 0 ? ["rows = dbutils.jobs.taskValues.get(taskKey=\"task_0\", key=\"rows\")"] : []),
          ...(missingValue ? ["gone = dbutils.jobs.taskValues.get(taskKey=\"task_0\", key=\"never_set\")"] : []),
          "",
          "# COMMAND ----------",
          "",
          "# MAGIC %sql",
          "# MAGIC SELECT * FROM samples.nyctaxi.trips LIMIT 10",
          "",
          "# COMMAND ----------",
          "",
          ...Array.from({ length: 40 }, (_, i) => `df_${i} = spark.table(name).where("id_${id} > ${i}")`),
          "dbutils.jobs.taskValues.set(key=\"rows\", value=df_0.count())",
        ]);
      } else if (t % 3 === 1) {
        task(`task_${t}`, parent, [
          "sql_task:",
          "  warehouse_id: ${var.warehouse}",
          "  file:",
          `    path: ../src/sql/q_${id}.sql`,
          "  parameters:",
          `    table: orders_${t}`,
        ]);
        const unset = sqlFiles++ % MISTAKE_EVERY_FILE === 0;
        write(`src/sql/q_${id}.sql`, [
          ...Array.from({ length: 20 }, (_, i) =>
            `SELECT * FROM IDENTIFIER({{catalog}} || '.default.' || {{table}}) WHERE id_${id} > ${i} AND day = {{run_date}};`),
          ...(unset ? ["SELECT {{never_passed}};"] : []),
        ]);
      } else {
        task(`task_${t}`, parent, ["spark_python_task:", `  python_file: ../src/scripts/s_${id}.py`, "environment_key: default"]);
        const unknownTask = scripts++ % MISTAKE_EVERY_FILE === 0;
        write(`src/scripts/s_${id}.py`, [
          "import sys",
          "from databricks.sdk.runtime import dbutils",
          ...Array.from({ length: 40 }, (_, i) => `value_${id}_${i} = len(sys.argv) + ${i}`),
          ...(unknownTask ? ["gone = dbutils.jobs.taskValues.get(taskKey=\"no_such_task\", key=\"rows\")"] : []),
        ]);
      }
    }
    task("gate", "task_0", ["condition_task:", "  op: EQUAL_TO", "  left: \"{{job.parameters.catalog}}\"", "  right: main"]);
    task("after_gate", "gate", ["notebook_task:", "  notebook_path: ../src/shared/item.py", "  base_parameters:", "    item: gated"],
      j % MISTAKE_EVERY_JOB === 0 ? "yes" : "true");
    task("each", "task_0", [
      "for_each_task:",
      "  inputs: '[\"a\", \"b\", \"c\"]'",
      "  task:",
      "    task_key: each_item",
      "    notebook_task:",
      "      notebook_path: ../src/shared/item.py",
      "      base_parameters:",
      "        item: \"{{input}}\"",
    ]);
    if (j < size.jobs - 1) {
      task("next_job", "each", [
        "run_job_task:",
        `  job_id: \${resources.jobs.job_${j + 1}.id}`,
        "  job_parameters:",
        `    run_date: "{{job.parameters.${j % MISTAKE_EVERY_JOB === 0 ? "run_dat" : "run_date"}}}"`,
      ]);
    }
    if (j % JOBS_PER_PIPELINE === 0) {
      const p = j / JOBS_PER_PIPELINE;
      task("refresh", "task_0", [
        "pipeline_task:",
        `  pipeline_id: \${resources.pipelines.pipeline_${p}.id}`,
        "  refresh_selection:",
        `    - ${p === 0 ? "p0_no_such_table" : `p${p}_table_1`}`,
      ]);
    }
    yaml.push("      environments:", "        - environment_key: default", "          spec:", "            environment_version: \"4\"");
    write(`resources/job_${j}.yml`, yaml);
  }
}
