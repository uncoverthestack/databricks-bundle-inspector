/**
 * The mistake a check finds, and the closest thing that is right (#648). For every check that has
 * no bundle in src/test/liveRules/probes, and a second case for many that do.
 * nearMisses.integration.test.ts runs them, and checkList.test.ts fails when a check has neither.
 */
import type { InspectorIssueKind } from "../bundle/issues.js";

type Files = Record<string, string>;
interface Pair {
  mistake: Files;
  nearMiss: Files;
}

const NOTEBOOK = "# Databricks notebook source\nprint(1)\n";
const SQL_NOTEBOOK = "-- Databricks notebook source\nSELECT 1\n";
const NAME = "bundle: { name: near_miss }\n";
const DEV = "targets: { dev: { default: true } }\n";
const only = (text: string, files: Files = {}): Files => ({ "databricks.yml": text, ...files });
/** A bundle with one job, `nightly`. */
const job = (body: string, { files = { "load.py": NOTEBOOK }, more = "", targets = DEV }: { files?: Files; more?: string; targets?: string } = {}): Files => only(`${NAME}${more}${targets}resources: { jobs: { nightly: { name: nightly, ${body} } } }\n`, files);
const task = (key: string, more = ""): string => `{ task_key: ${key}, ${more ? `${more}, ` : ""}notebook_task: { notebook_path: ./load.py } }`;
const after = (...keys: string[]): string => `depends_on: [${keys.map((key) => `{ task_key: ${key} }`).join(", ")}]`;
const environment = (spec: string, files: Files = {}): Files =>
  job(`tasks: [{ task_key: load, environment_key: e, spark_python_task: { python_file: ./main.py } }], environments: [{ environment_key: e, spec: ${spec} }]`, { files: { "main.py": "print(1)\n", ...files } });
const secret = (value: string, variable: string): Files => only(`${NAME}${DEV}variables: { api_key: ${variable} }\nresources: { secrets: { key: { catalog_name: main, schema_name: s, name: key${value} } } }\n`);
const script = (body: string): Files => only(`${NAME}${DEV}scripts: { hello: ${body} }\nresources: { jobs: { nightly: { name: nightly } } }\n`);
const readsValue = `dbutils.jobs.taskValues.get("first", "x")`;

export const PAIRS: Partial<Record<InspectorIssueKind, Pair>> = {
  path_is_a_folder: {
    mistake: job("tasks: [{ task_key: load, notebook_task: { notebook_path: ./etl.py } }]", { files: { "etl.py/load.py": NOTEBOOK } }),
    // A pipeline loads a whole folder this way.
    nearMiss: only(`${NAME}${DEV}resources: { pipelines: { p: { name: p, catalog: main, schema: s, serverless: true, libraries: [{ glob: { include: ./etl/** } }] } } }\n`, { "etl/load.sql": "CREATE OR REFRESH MATERIALIZED VIEW a AS SELECT 1\n" }),
  },
  path_not_checked: {
    // A lookup is only known once signed in; a default is filled in.
    mistake: job("tasks: [{ task_key: load, notebook_task: { notebook_path: '${var.dir}/load.py' } }]", { more: "variables: { dir: { lookup: { cluster: shared } } }\n" }),
    nearMiss: job("tasks: [{ task_key: load, notebook_task: { notebook_path: '${var.dir}/load.py' } }]", { more: "variables: { dir: { default: . } }\n" }),
  },
  same_workspace_path: {
    mistake: job(`tasks: [${task("load")}]`, { files: { "load.py": NOTEBOOK, "src/dup.py": NOTEBOOK, "src/dup.sql": SQL_NOTEBOOK } }),
    // Without the notebook header a .py file keeps its extension.
    nearMiss: job(`tasks: [${task("load")}]`, { files: { "load.py": NOTEBOOK, "src/dup.py": "print(1)\n", "src/dup.sql": SQL_NOTEBOOK } }),
  },
  unknown_task_dependency: {
    mistake: job(`tasks: [${task("load")}, ${task("report", after("laod"))}]`),
    nearMiss: job(`tasks: [${task('"${var.first}"')}, ${task("report", after("load"))}]`, { more: "variables: { first: { default: load } }\n" }),
  },
  task_dependency_loop: {
    mistake: job(`tasks: [${task("x", after("y"))}, ${task("y", after("x"))}]`),
    nearMiss: job(`tasks: [${task("a")}, ${task("x", after("a"))}, ${task("y", after("a"))}, ${task("z", after("x", "y", "a"))}]`),
  },
  duplicate_task_key: {
    mistake: job(`tasks: [${task("load", "timeout_seconds: 111")}, ${task("load")}]`),
    nearMiss: job(`tasks: [${task("load")}, ${task("load_2")}]`, { targets: "targets: { dev: { default: true, resources: { jobs: { nightly: { tasks: [{ task_key: load, timeout_seconds: 111 }] } } } } }\n" }),
  },
  duplicate_job_parameter: {
    mistake: job('parameters: [{ name: env, default: "1" }, { name: env, default: "2" }]'),
    nearMiss: job('parameters: [{ name: env, default: "1" }]', { targets: 'targets: { dev: { default: true, resources: { jobs: { nightly: { parameters: [{ name: env, default: "2" }] } } } } }\n' }),
  },
  environment_version_missing: {
    mistake: environment("{ dependencies: [simplejson] }"),
    nearMiss: environment('{ client: "2", dependencies: [simplejson] }'),
  },
  project_environment_version_missing: {
    mistake: environment("{ project_environment: ./pyproject.toml }", { "pyproject.toml": '[project]\nname = "x"\nversion = "1"\n# environment_version = "5"\n' }),
    nearMiss: environment("{ project_environment: ./pyproject.toml }", { "pyproject.toml": '[project]\nname = "x"\nversion = "1"\n[tool.databricks]\nenvironment.environment_version = "5"\n' }),
  },
  condition_operand_missing: {
    mistake: job("tasks: [{ task_key: check, condition_task: { op: EQUAL_TO, left: a } }]"),
    nearMiss: job('tasks: [{ task_key: check, condition_task: { op: EQUAL_TO, left: a, right: "" } }]'),
  },
  schema_renamed_in_target: {
    mistake: only(`${NAME}targets: { dev: { default: true, mode: development } }\nresources: { schemas: { sales: { name: sales, catalog_name: main } }, jobs: { nightly: { name: nightly, tasks: [{ task_key: load, notebook_task: { notebook_path: ./load.py, base_parameters: { schema: main.sales } } }] } } }\n`, { "load.py": `${NOTEBOOK}dbutils.widgets.get("schema")\nspark.sql("SELECT * FROM main.sales.orders")\n` }),
    nearMiss: only(`${NAME}targets: { dev: { default: true, mode: development } }\nresources: { schemas: { sales: { name: sales, catalog_name: main } }, jobs: { nightly: { name: nightly, tasks: [{ task_key: load, notebook_task: { notebook_path: ./load.py, base_parameters: { schema: "\${resources.schemas.sales.name}" } } }] } } }\n`, { "load.py": `${NOTEBOOK}dbutils.widgets.get("schema")\nspark.sql("SELECT * FROM main.sales_history.orders")\n` }),
  },
  task_value_not_upstream: {
    mistake: job("tasks: [{ task_key: first, notebook_task: { notebook_path: ./set.py } }, { task_key: report, notebook_task: { notebook_path: ./read.py } }]", { files: { "set.py": `${NOTEBOOK}dbutils.jobs.taskValues.set("x", 1)\n`, "read.py": `${NOTEBOOK}${readsValue}\n` } }),
    // Upstream through another task.
    nearMiss: job(`tasks: [{ task_key: first, notebook_task: { notebook_path: ./set.py } }, ${task("middle", after("first"))}, { task_key: report, ${after("middle")}, notebook_task: { notebook_path: ./read.py } }]`, { files: { "load.py": NOTEBOOK, "set.py": `${NOTEBOOK}dbutils.jobs.taskValues.set("x", 1)\n`, "read.py": `${NOTEBOOK}${readsValue}\n` } }),
  },
  missing_bundle_name: {
    mistake: only(`${DEV}resources: { jobs: { nightly: { name: nightly } } }\n`),
    nearMiss: only("targets: { dev: { default: true, bundle: { name: near_miss } } }\nresources: { jobs: { nightly: { name: nightly } } }\n"),
  },
  empty_bundle_name_in_root_path: {
    mistake: only(`bundle: { name: "" }\nworkspace: { root_path: "/Workspace/Shared/\${bundle.name}/\${bundle.target}" }\n${DEV}`),
    nearMiss: only(`${NAME}workspace: { root_path: "/Workspace/Shared/\${bundle.name}/\${bundle.target}" }\n${DEV}`),
  },
  variable_reference_loop: {
    mistake: only(`${NAME}${DEV}variables: { catalog: { default: "\${var.env_catalog}" }, env_catalog: { default: "\${var.catalog}" } }\n`),
    nearMiss: only(`${NAME}${DEV}variables: { a: { type: complex, default: { x: plain, y: "\${var.b}" } }, b: { default: "\${var.a.x}" } }\n`),
  },
  internal_resource_set: {
    mistake: only(`${NAME}${DEV}resources: { internal_immutable_snapshots: { immutable: { bundle_id: 123 } } }\n`),
    nearMiss: only(`${NAME}${DEV}resources: { schemas: { internal_immutable_snapshots: { name: internal_immutable_snapshots, catalog_name: main } } }\n`),
  },
  resource_not_defined: {
    mistake: only(`${NAME}${DEV}resources:\n  jobs:\n    nightly:\n`),
    nearMiss: only(`${NAME}${DEV}resources:\n  jobs:\n    nightly:\n      name: nightly\n`),
  },
  variable_in_auth_field: {
    mistake: only(`${NAME}variables: { host: { default: https://example.com } }\nworkspace: { host: "\${var.host}" }\n${DEV}`),
    nearMiss: only(`${NAME}variables: { folder: { default: team } }\nworkspace: { root_path: "/Workspace/Shared/\${var.folder}/\${bundle.name}" }\n${DEV}`),
  },
  variable_in_bundle_name: {
    mistake: only(`bundle: { name: "\${var.name}" }\nvariables: { name: { default: near_miss } }\n${DEV}`),
    nearMiss: only(`${NAME}variables: { name: { default: near_miss } }\n${DEV}resources: { jobs: { nightly: { name: "\${bundle.name} \${var.name}" } } }\n`),
  },
  bundle_reference_not_filled_in: {
    mistake: job("tags: { region: '{{var.region}}' }", { more: "variables: { region: { default: eu } }\n" }),
    // A template of someone's own, with a name the bundle doesn't have.
    nearMiss: job("tags: { region: '{{var.area}}', team: '${var.region}' }", { more: "variables: { region: { default: eu } }\n" }),
  },
  invalid_engine: {
    mistake: only(`bundle: { name: near_miss, engine: drect }\n${DEV}`),
    nearMiss: only(`bundle: { name: near_miss, engine: direct }\n${DEV}`),
  },
  terraform_engine_removed: {
    mistake: only(`bundle: { name: near_miss, engine: terraform }\n${DEV}`),
    nearMiss: only(`bundle: { name: terraform, engine: direct }\n${DEV}`),
  },
  terraform_setting_has_no_effect: {
    mistake: only(`bundle: { name: near_miss, terraform: { exec_path: /usr/local/bin/terraform } }\n${DEV}`),
    nearMiss: only(`${NAME}variables: { terraform: { default: /usr/local/bin/terraform } }\n${DEV}`),
  },
  script_no_content: {
    mistake: script('{ content: "" }'),
    nearMiss: script('{ content: "true" }'),
  },
  variable_in_script_content: {
    mistake: script('{ content: "echo ${bundle.name}" }'),
    nearMiss: script('{ content: "echo $${HOME} $NAME", env: { NAME: "${bundle.name}" } }'),
  },
  script_env_reference_not_resolved: {
    mistake: script('{ content: "echo $JOB_ID", env: { JOB_ID: "${resources.jobs.nightly.id}" } }'),
    nearMiss: script('{ content: "echo $PLACE", env: { PLACE: "${bundle.target} ${workspace.root_path}" } }'),
  },
  secret_value_not_variable: {
    mistake: secret(", value: my-api-key", "{ description: x }"),
    nearMiss: secret(', value: "${var.api_key}"', "{ description: passed when deploying }"),
  },
  secret_variable_has_default: {
    mistake: secret(', value: "${var.api_key}"', "{ default: my-api-key }"),
    nearMiss: secret(', value: "${var.api_key}"', "{ description: default }"),
  },
  cli_diagnostic: {
    mistake: only(`${NAME}${DEV}resources: [\n`),
    nearMiss: only(`${NAME}${DEV}resources: {\n}\n`),
  },
  unknown_or_deprecated_field: {
    mistake: job("tasks: [{ task_key: load, notebok_task: { notebook_path: ./load.py } }]"),
    nearMiss: job(`tasks: [${task("load", "disable_auto_optimization: true")}]`),
  },
  git_source_not_recommended: {
    mistake: job("tasks: [{ task_key: load, notebook_task: { notebook_path: ./load.py, source: GIT } }]"),
    nearMiss: job("git_source: { git_url: https://example.com/a.git, git_provider: gitHub, git_branch: main }, tasks: [{ task_key: load, notebook_task: { notebook_path: src/load, source: GIT } }]"),
  },
};
