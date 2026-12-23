/** The settings of a task the CLI reads as a path to a local file or folder. */
const TASK_PATHS = [
  "notebook_task.notebook_path",
  "spark_python_task.python_file",
  "dbt_task.project_directory",
  "sql_task.file.path",
  "alert_task.workspace_path",
  "ai_runtime_task.deployments.[].command_path",
  "libraries.[].whl",
  "libraries.[].jar",
  "libraries.[].requirements",
];

/**
 * The settings whose value the CLI reads as a path, counted from the file it is written in. In any
 * other setting `./x` is only text, so `./x` and `x` stay different there. An integration test
 * asks the CLI about every text setting in its schema, so a new one can't be missed.
 */
const PATH_SETTINGS: Readonly<Record<string, ReadonlySet<string>>> = {
  jobs: new Set([
    ...TASK_PATHS.map((path) => `tasks.[].${path}`),
    ...TASK_PATHS.map((path) => `tasks.[].for_each_task.task.${path}`),
    "environments.[].spec.project_environment",
    "environment_variables.[].spec.files.[]",
    "schedule.sql_condition.file.path",
    "trigger.sql_condition.file.path",
    "triggers.[].sql_condition.file.path",
  ]),
  pipelines: new Set([
    "root_path",
    "libraries.[].notebook.path",
    "libraries.[].file.path",
    "libraries.[].glob.include",
    "testing.sources.[].glob.include",
  ]),
  apps: new Set(["source_code_path", "thumbnail_path"]),
  alerts: new Set(["file_path"]),
  dashboards: new Set(["file_path"]),
  genie_spaces: new Set(["file_path"]),
  zero_ops_agents: new Set(["custom_instructions_path"]),
  job_runs: new Set(["lifecycle.triggers.[].on_file_change"]),
};

/** Python packages to install: a path only when it starts with `./` or `../`, on its own or after a pip option. */
const DEPENDENCY_SETTINGS: Readonly<Record<string, ReadonlySet<string>>> = {
  jobs: new Set(["environments.[].spec.dependencies.[]"]),
  pipelines: new Set(["environment.dependencies.[]", "testing.environment.dependencies.[]"]),
};

export type PathKind = "path" | "dependency";

/** Whether a setting holds a path. `setting` has `[]` for a list item, as `tasks.[].notebook_task.notebook_path`. */
export function pathKind(type: string, setting: string): PathKind | undefined {
  if (Object.hasOwn(PATH_SETTINGS, type) && PATH_SETTINGS[type]!.has(setting)) return "path";
  if (Object.hasOwn(DEPENDENCY_SETTINGS, type) && DEPENDENCY_SETTINGS[type]!.has(setting)) return "dependency";
  return undefined;
}
