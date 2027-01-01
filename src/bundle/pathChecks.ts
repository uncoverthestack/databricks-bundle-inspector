/**
 * Every setting that holds a path to a local file or folder, and what is checked about it (#1524).
 * The list is the Databricks CLI's own (v1.34.0, bundle/config/mutator/paths and the library fields
 * in bundle/libraries). Each entry is looked for, or is said to be "Not checked" when its path can't
 * be known: a unit test goes through them all. Bundle Changes reads the same list (pathSettings.ts).
 *
 * With a target, `bundle validate` stops at a missing file itself, except for a library, which
 * only deploy looks for. The structural preview stops before it looks for any.
 */

/** What has to be there: a file, a folder, or the files a library path or wildcard matches. */
export type PathTarget = "file" | "folder" | "library";

export interface PathSetting {
  /** As in the configuration, with `[]` for a list item: `environments.[].spec.project_environment`. */
  setting: string;
  /** What is looked for here. `elsewhere`: another check looks for it. */
  missing: PathTarget | "elsewhere" | { notChecked: string };
  /** Who says "Not checked" when the path uses a variable that has no value. */
  unknown: "here" | "elsewhere";
  /** A package name or an install option fits here too. A file in `-r ./file` is always looked for here. */
  dependency?: true;
  /** Counted from the bundle's folder, as the CLI doesn't count this one from the YAML file's. */
  fromBundleRoot?: true;
}

const TASK: PathSetting[] = [
  { setting: "notebook_task.notebook_path", missing: "elsewhere", unknown: "elsewhere" },
  { setting: "spark_python_task.python_file", missing: "elsewhere", unknown: "elsewhere" },
  { setting: "dbt_task.project_directory", missing: "elsewhere", unknown: "elsewhere" },
  { setting: "sql_task.file.path", missing: "elsewhere", unknown: "elsewhere" },
  { setting: "alert_task.workspace_path", missing: "elsewhere", unknown: "here" },
  { setting: "ai_runtime_task.deployments.[].command_path", missing: "file", unknown: "here" },
  { setting: "ai_runtime_task.code_source_path", missing: "library", unknown: "here", fromBundleRoot: true },
  { setting: "libraries.[].whl", missing: "elsewhere", unknown: "here" },
  { setting: "libraries.[].jar", missing: "elsewhere", unknown: "here" },
  { setting: "libraries.[].requirements", missing: "file", unknown: "here" },
];

export const PATH_CHECKS: Readonly<Record<string, readonly PathSetting[]>> = {
  jobs: [
    ...TASK.map((entry) => ({ ...entry, setting: `tasks.[].${entry.setting}` })),
    ...TASK.map((entry) => ({ ...entry, setting: `tasks.[].for_each_task.task.${entry.setting}` })),
    { setting: "environments.[].spec.project_environment", missing: "file", unknown: "here" },
    { setting: "environments.[].spec.dependencies.[]", missing: "elsewhere", unknown: "here", dependency: true },
    { setting: "environment_variables.[].spec.files.[]", missing: "file", unknown: "here" },
    { setting: "schedule.sql_condition.file.path", missing: "file", unknown: "here" },
    { setting: "trigger.sql_condition.file.path", missing: "file", unknown: "here" },
    { setting: "triggers.[].sql_condition.file.path", missing: "file", unknown: "here" },
  ],
  pipelines: [
    { setting: "root_path", missing: "folder", unknown: "here" },
    { setting: "libraries.[].notebook.path", missing: "elsewhere", unknown: "elsewhere" },
    { setting: "libraries.[].file.path", missing: "elsewhere", unknown: "elsewhere" },
    { setting: "libraries.[].glob.include", missing: "elsewhere", unknown: "elsewhere" },
    { setting: "testing.sources.[].glob.include", missing: { notChecked: "Deploy accepts a wildcard that matches nothing" }, unknown: "here" },
    { setting: "environment.dependencies.[]", missing: "library", unknown: "here", dependency: true },
    { setting: "testing.environment.dependencies.[]", missing: "library", unknown: "here", dependency: true },
  ],
  clusters: [
    { setting: "libraries.[].whl", missing: "library", unknown: "here", fromBundleRoot: true },
    { setting: "libraries.[].jar", missing: "library", unknown: "here", fromBundleRoot: true },
  ],
  apps: [
    { setting: "source_code_path", missing: "elsewhere", unknown: "here" },
    { setting: "thumbnail_path", missing: "file", unknown: "here" },
  ],
  alerts: [{ setting: "file_path", missing: "elsewhere", unknown: "here" }],
  dashboards: [{ setting: "file_path", missing: "elsewhere", unknown: "here" }],
  genie_spaces: [{ setting: "file_path", missing: "file", unknown: "here" }],
  zero_ops_agents: [{ setting: "custom_instructions_path", missing: "file", unknown: "here" }],
  job_runs: [
    { setting: "lifecycle.triggers.[].on_file_change", missing: { notChecked: "The CLI warns about a pattern that matches nothing" }, unknown: "here" },
  ],
};
