/**
 * Writes the large bundle the speed measurement checks (#823). The same size always gives
 * the same files. Some notebooks read a widget nothing passes, so the run can tell that the
 * notebooks were really read.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface BundleSize {
  jobs: number;
  /** Tasks in each job: notebook, SQL file and Python script tasks in turn. */
  tasksPerJob: number;
}

export const DEFAULT_SIZE: BundleSize = { jobs: 20, tasksPerJob: 30 };

/** One notebook in this many reads a widget that nothing passes. */
const UNPASSED_EVERY = 10;

export function expectedCounts({ jobs, tasksPerJob }: BundleSize): { tasks: number; unpassedWidgets: number } {
  const tasks = jobs * tasksPerJob;
  const notebooks = Math.ceil(tasks / 3);
  return { tasks, unpassedWidgets: Math.ceil(notebooks / UNPASSED_EVERY) };
}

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
    "targets:",
    "  dev:",
    "    default: true",
  ]);
  write("src/lib/common.py", ["def table(name):", "    return f\"main.default.{name}\""]);

  let notebooks = 0;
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
      "      tasks:",
    ];
    for (let t = 0; t < size.tasksPerJob; t++) {
      const index = j * size.tasksPerJob + t;
      const key = `task_${t}`;
      yaml.push(`        - task_key: ${key}`);
      if (t > 0) yaml.push("          depends_on:", `            - task_key: task_${t - 1}`);
      if (index % 3 === 0) {
        const unpassed = notebooks++ % UNPASSED_EVERY === 0;
        yaml.push(
          "          notebook_task:",
          `            notebook_path: ../src/notebooks/n_${index}.py`,
          "            base_parameters:",
          `              table: orders_${index}`,
        );
        write(`src/notebooks/n_${index}.py`, [
          "# Databricks notebook source",
          "import sys",
          "sys.path.append(\"../lib\")",
          "from common import table",
          "",
          "# COMMAND ----------",
          "",
          "name = dbutils.widgets.get(\"table\")",
          "catalog = dbutils.widgets.get(\"catalog\")",
          ...(unpassed ? ["region = dbutils.widgets.get(\"region\")"] : []),
          "",
          "# COMMAND ----------",
          "",
          ...Array.from({ length: 40 }, (_, i) => `df_${i} = spark.table(table(name)).where("id > ${i}")`),
          `dbutils.jobs.taskValues.set(key="rows", value=df_0.count())`,
        ]);
      } else if (index % 3 === 1) {
        yaml.push(
          "          sql_task:",
          "            warehouse_id: abc123",
          "            file:",
          `              path: ../src/sql/q_${index}.sql`,
          "            parameters:",
          `              table: orders_${index}`,
        );
        write(`src/sql/q_${index}.sql`, Array.from({ length: 20 }, (_, i) =>
          `SELECT * FROM IDENTIFIER({{catalog}} || '.default.' || {{table}}) WHERE id > ${i} AND day = {{run_date}};`));
      } else {
        yaml.push(
          "          spark_python_task:",
          `            python_file: ../src/scripts/s_${index}.py`,
          "          environment_key: default",
        );
        write(`src/scripts/s_${index}.py`, [
          "import sys",
          ...Array.from({ length: 40 }, (_, i) => `value_${i} = len(sys.argv) + ${i}`),
        ]);
      }
    }
    yaml.push("      environments:", "        - environment_key: default", "          spec:", "            environment_version: \"4\"");
    write(`resources/job_${j}.yml`, yaml);
  }
}
