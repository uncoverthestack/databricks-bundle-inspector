// Reproduce the nine remaining audit leads. Discovery results are not assertions:
// inspect their errors and controls before promoting a probe into liveRules/probes.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { stringify } from "yaml";
const { values } = parseArgs({ options: { out: { type: "string", default: ".test-artifacts/live-audit-leads/probes" } } });
const root = path.resolve(values.out);
const header = "# Databricks notebook source\n";
const cell = "\n# COMMAND ----------\n";
const nb = (code) => header + code + "\n";
const notebook = (file = "./main.py", params) => ({ task_key: "check", timeout_seconds: 300, notebook_task: { notebook_path: file, ...(params ? { base_parameters: params } : {}) } });
const probes = [];
function probe(id, check, variants, tables) {
  probes.push(id);
  for (const [variant, spec] of Object.entries(variants)) {
    const dir = path.join(root, id, variant); mkdirSync(dir, { recursive: true });
    const settings = { name: "__NAME__", timeout_seconds: 600, performance_target: "PERFORMANCE_OPTIMIZED", tags: { aidevkit_project: "ai-dev-kit" }, tasks: spec.tasks ?? [{ ...notebook(spec.file, spec.params), ...(spec.taskTimeout ? { timeout_seconds: spec.taskTimeout } : {}) }], ...spec.job };
    writeFileSync(path.join(dir, "databricks.yml"), stringify({ bundle: { name: "__NAME__" }, targets: { probe: { mode: "development", default: true } }, resources: { jobs: { probe: settings } } }));
    for (const [file, text] of Object.entries(spec.files ?? { "main.py": nb('print("control")') })) { const dest = path.join(dir, file); mkdirSync(path.dirname(dest), { recursive: true }); writeFileSync(dest, text); }
  }
  writeFileSync(path.join(root, id, "rule.json"), JSON.stringify({ check, issue: 871, note: "Discovery of the remaining audit leads; do not treat unknown outcomes as confirmed behavior.", ...(tables ? { tables } : {}), variants: Object.fromEntries(Object.entries(variants).map(([name, spec]) => [name, { validate: "unknown", deploy: "unknown", ...(spec.deployOnly ? {} : { run: "unknown" }) }])) }, null, 2));
}
const child = nb('assert dbutils.widgets.get("env") == "dev"');
probe("run_widget_inheritance", "widget_not_set", {
  caller_created: { files: { "main.py": nb('dbutils.widgets.text("env", "dev")' + cell + '# MAGIC %run ./child'), "child.py": child } },
  broken: { files: { "main.py": nb('# MAGIC %run ./child'), "child.py": child } },
  task_parameter: { params: { env: "dev" }, files: { "main.py": nb('# MAGIC %run ./child'), "child.py": child } },
  working: { files: { "main.py": nb('# MAGIC %run ./child $env="dev"'), "child.py": child } },
});
function conditionTasks(reference, right, producer = "ingest") {
  return [
    { task_key: producer, notebook_task: { notebook_path: "./producer.py" }, timeout_seconds: 300 },
    { task_key: "condition", depends_on: [{ task_key: producer }], condition_task: { op: "EQUAL_TO", left: reference, right } },
    { task_key: "true_branch", depends_on: [{ task_key: "condition", outcome: "true" }], notebook_task: { notebook_path: "./pass.py" }, timeout_seconds: 300 },
    { task_key: "false_branch", depends_on: [{ task_key: "condition", outcome: "false" }], notebook_task: { notebook_path: "./fail.py" }, timeout_seconds: 300 },
  ];
}
const conditionFiles = { "producer.py": nb('dbutils.jobs.taskValues.set(key="x", value=1)'), "pass.py": nb('print("CONDITION_WAS_TRUE")'), "fail.py": nb('raise RuntimeError("CONDITION_WAS_FALSE")') };
for (const [field, right] of [["result_state", "success"], ["error_code", ""]]) {
  probe("unknown_task_" + field, "unknown_task_reference", Object.fromEntries(["broken", "working"].map((variant) => [variant, { tasks: conditionTasks(`{{tasks.${variant === "broken" ? "injest" : "ingest"}.${field}}}`, right), files: conditionFiles }])));
}
probe("hyphenated_task_reference", "task_reference_needs_quotes", {
  working: { tasks: conditionTasks('{{tasks.`my-task`.values.x}}', "1", "my-task"), files: conditionFiles },
  broken: { tasks: conditionTasks('{{tasks.my-task.values.x}}', "1", "my-task"), files: conditionFiles },
});
probe("quoted_task_value_key", "task_value_key_not_set", {
  broken: { tasks: conditionTasks('{{tasks.`my-task`.values.missing}}', "1", "my-task"), files: conditionFiles },
  working: { tasks: conditionTasks('{{tasks.`my-task`.values.x}}', "1", "my-task"), files: conditionFiles },
});
const setup = 'spark.sql("CREATE TABLE IF NOT EXISTS workspace.default.`__NAME__` USING DELTA AS SELECT 1 AS id")';
const versionRead = '# MAGIC %sql\n# MAGIC SELECT * FROM workspace.default.`__NAME__` VERSION AS OF :v';
probe("sql_version_parameter", "widget_not_set", {
  broken: { params: { probe_sentinel: "present" }, taskTimeout: 120, files: { "main.py": nb(setup + cell + versionRead) } },
  bound: { params: { probe_sentinel: "present", v: "0" }, taskTimeout: 120, files: { "main.py": nb(setup + cell + versionRead) } },
  working: { params: { probe_sentinel: "present" }, taskTimeout: 120, files: { "main.py": nb(setup + cell + versionRead.replace(":v", "0")) } },
}, ["workspace.default.__NAME__"]);
const elseif = '# MAGIC %sql\n# MAGIC BEGIN\n# MAGIC   IF 1 = 2 THEN SELECT 1;\n# MAGIC   ELSEIF :flag = \'yes\' THEN SELECT 2;\n# MAGIC   ELSE SELECT 3;\n# MAGIC   END IF;\n# MAGIC END;';
probe("sql_elseif_parameter", "widget_not_set", {
  broken: { files: { "main.py": nb(elseif) } },
  working: { params: { flag: "yes" }, files: { "main.py": nb(elseif) } },
});
probe("gitignore_directory_negation", "excluded_from_sync", {
  broken: { file: "./src/nb.py", files: { ".gitignore": "src/*\n!src/nb.py\n", "src/nb.py": nb('print("uploaded")') } },
  working: { file: "./src/nb.py", files: { ".gitignore": "src/*.tmp\n!src/nb.py\n", "src/nb.py": nb('print("uploaded")') } },
});
probe("gitignore_middle_slash", "excluded_from_sync", {
  broken: { file: "./jobs/config/local/nb.py", files: { ".gitignore": "config/local\n", "jobs/config/local/nb.py": nb('print("uploaded")') } },
  working: { file: "./jobs/config/local/nb.py", files: { ".gitignore": "config/local-only\n", "jobs/config/local/nb.py": nb('print("uploaded")') } },
});
const scriptTasks = [{ task_key: "check", timeout_seconds: 300, environment_key: "default", spark_python_task: { python_file: "./main.py" } }];
const env = (dependencies = []) => [{ environment_key: "default", spec: { environment_version: "5", dependencies } }];
probe("gitignored_requirements", "excluded_from_sync", {
  broken: { tasks: scriptTasks, job: { environments: env(["-r ./requirements.txt"]) }, files: { "main.py": 'print("requirements control")\n', "requirements.txt": "# Deliberately empty requirements file\n", ".gitignore": "requirements.txt\n" } },
  working: { tasks: scriptTasks, job: { environments: env(["-r ./requirements.txt"]) }, files: { "main.py": 'print("requirements control")\n', "requirements.txt": "# Deliberately empty requirements file\n", ".gitignore": "# requirements.txt is uploaded\n" } },
});
probe("environment_with_cluster", "environments_not_checked", {
  // This is a deployment-validation probe: never launch a classic cluster.
  broken: { deployOnly: true, tasks: [{ ...scriptTasks[0], existing_cluster_id: "0000-000000-auditfake" }], job: { environments: env() }, files: { "main.py": 'print("environment probe")\n' } },
  working: { tasks: scriptTasks, job: { environments: env() }, files: { "main.py": 'print("environment probe")\n' } },
});
probe("environment_new_cluster", "environment_on_legacy_compute", {
  broken: { deployOnly: true, tasks: [{ ...scriptTasks[0], new_cluster: { spark_version: "15.4.x-scala2.12", node_type_id: "i3.xlarge", num_workers: 1 } }], job: { environments: env() }, files: { "main.py": 'print("environment probe")\n' } },
  classic_control: { deployOnly: true, tasks: [{ task_key: "check", timeout_seconds: 300, spark_python_task: { python_file: "./main.py" }, new_cluster: { spark_version: "15.4.x-scala2.12", node_type_id: "i3.xlarge", num_workers: 1 } }], files: { "main.py": 'print("environment probe")\n' } },
  working: { tasks: scriptTasks, job: { environments: env() }, files: { "main.py": 'print("environment probe")\n' } },
});
const periodic = { pause_status: "PAUSED", periodic: { interval: 1, unit: "DAYS" } };
probe("multiple_trigger_types", "multiple_trigger_types", {
  broken: { job: { trigger: { ...periodic, file_arrival: { url: "/Volumes/workspace/default/audit_probe/" } } } },
  working: { job: { trigger: periodic } },
});
console.log(root); console.log(probes.join("\n"));
