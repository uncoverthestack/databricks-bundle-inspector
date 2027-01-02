/** Shared finding contract and stable codes. No graph or consumer dependencies. */
export type InspectorIssueSeverity = "error" | "warning" | "info";

/**
 * The code each finding shows in the Problems panel, and its section in docs/checks.md,
 * in the order the page lists them. A code that has shipped is never renamed or removed:
 * users write them down, and quick fixes, telemetry and the docs rely on them. Each code
 * means one fix.
 */
export const INSPECTOR_ISSUE_KINDS = [
  "missing_file",
  "notebook_missing_extension",
  "missing_pipeline_source",
  "unsupported_pipeline_file",
  "missing_library",
  "not_a_notebook",
  "file_is_a_notebook",
  "notebook_byte_order_mark",
  "path_is_a_folder",
  "excluded_from_sync",
  "path_not_checked",
  "same_workspace_path",
  "file_scan_failed",
  "check_incomplete",
  "include_matches_nothing",
  "resource_not_included",
  "unknown_task_dependency",
  "task_dependency_loop",
  "duplicate_task_key",
  "task_key_case_mismatch",
  "duplicate_job_parameter",
  "environment_version_missing",
  "unknown_environment_key",
  "unknown_environment_variables_key",
  "duplicate_environment_key",
  "environments_not_checked",
  "project_environment_version_missing",
  "project_environment_version_unsupported",
  "project_environment_conflict",
  "multiple_job_triggers",
  "multiple_trigger_types",
  "triggers_with_legacy_trigger",
  "continuous_trigger_combined",
  "too_many_triggers",
  "trigger_time_too_short",
  "unknown_task_reference",
  "task_reference_needs_quotes",
  "reference_needs_backticks",
  "invalid_date_arithmetic",
  "date_arithmetic_passed_as_text",
  "environment_on_legacy_compute",
  "environment_on_run_job_task",
  "multiple_task_types",
  "serverless_task_libraries",
  "cluster_setting_dropped",
  "invalid_job_parameter_name",
  "invalid_task_key",
  "task_without_type",
  "task_reference_not_upstream",
  "input_outside_for_each",
  "input_key_not_in_loop_items",
  "condition_task_in_for_each",
  "for_each_task_in_for_each",
  "run_job_unknown_job",
  "condition_operand_not_number",
  "condition_default_not_number",
  "condition_op_invalid",
  "condition_operand_missing",
  "outcome_without_condition",
  "invalid_outcome",
  "outcome_missing",
  "depends_on_both_outcomes",
  "for_each_inputs_not_array",
  "for_each_inputs_too_long",
  "for_each_run_job_concurrency",
  "unknown_job_parameter",
  "run_job_parameter_not_declared",
  "run_job_parameter_singular",
  "run_job_parameter_reference_with_dot",
  "run_job_reference_singular_plural",
  "reference_singular_plural",
  "run_job_notebook_params_reference",
  "run_job_notebook_params_rejected",
  "job_parameter_reference_with_dot",
  "job_parameter_in_default",
  "dollar_job_parameter_reference",
  "pipeline_selection_not_found",
  "continuous_pipeline_in_job",
  "job_only_in_target",
  "alert_column_not_found",
  "alert_file_in_job",
  "runtime_end_of_support",
  "widget_not_set",
  "unused_parameter",
  "parameters_not_checked",
  "parameter_name_case",
  "sql_parameter_not_set",
  "sql_parameter_quoted",
  "sql_parameter_as_name",
  "schema_renamed_in_target",
  "task_value_unknown_task",
  "task_value_not_upstream",
  "task_value_from_other_branch",
  "task_value_from_condition_task",
  "task_value_from_run_job_task",
  "task_value_from_disabled_task",
  "task_value_key_not_set",
  "task_value_not_primitive",
  "secret_scope_name_mismatch",
  "run_target_not_found",
  "run_shares_cell",
  "warehouse_notebook_not_sql",
  "pipeline_setting_not_set",
  "missing_bundle_name",
  "empty_bundle_name_in_root_path",
  "wheel_artifact_without_build",
  "unresolved_variable",
  "variable_reference_loop",
  "resource_key_has_dot",
  "internal_resource_set",
  "resource_not_defined",
  "variable_in_auth_field",
  "variable_in_bundle_name",
  "bundle_reference_not_filled_in",
  "resource_reference_not_found",
  "invalid_engine",
  "terraform_engine_removed",
  "terraform_setting_has_no_effect",
  "script_no_content",
  "variable_in_script_content",
  "script_env_reference_not_resolved",
  "invalid_app_name",
  "invalid_schema_name",
  "invalid_volume_name",
  "pipeline_schema_and_target",
  "serverless_pipeline_clusters",
  "serverless_pipeline_edition",
  "invalid_schedule",
  "read_write_endpoint_exists",
  "unknown_served_entity",
  "unknown_app_resource",
  "alert_empty_result_unknown",
  "secret_value_not_variable",
  "secret_variable_has_default",
  "cli_diagnostic",
  "unknown_or_deprecated_field",
  "unknown_task_type",
  "git_source_not_recommended",
  "unused_ignore_comment",
  "inspector_check_failed",
] as const;

export type InspectorIssueKind = (typeof INSPECTOR_ISSUE_KINDS)[number];

/**
 * A fix that is one exact replacement in the issue's file, on the issue's line: the
 * value written as `oldText` becomes `newText`. Only offered while the file still says
 * `oldText` there, so it never edits a value that came from somewhere else.
 */
export interface IssueFix {
  oldText: string;
  newText: string;
  /** What the Quick Fix menu says, e.g. `Change to "src/etl.py"`. */
  title: string;
  /** A file the fix points to, offered as "Open … to the side" next to the change. */
  opens?: string;
}

export interface InspectorIssue {
  id: string;
  severity: InspectorIssueSeverity;
  kind: InspectorIssueKind;
  title: string;
  detail?: string;
  taskId?: string;
  taskName?: string;
  /**
   * The job or other resource an issue belongs to, when it is not tied to a task
   * (e.g. `resources.pipelines.bronze`). Issues with neither this nor a taskId are bundle-wide.
   */
  resourceId?: string;
  file?: string;
  line?: number;
  column?: number;
  /** 1-based column the highlight ends before, when it is not the rest of the line. */
  endColumn?: number;
  yamlPath?: string;
  fixHint?: string;
  fix?: IssueFix;
  /** For a rejected `depends_on` entry: the task it names and the outcome written. */
  dependency?: { taskKey: string; outcome?: string };
  /**
   * The Databricks CLI's own error for the same mistake, left out because this finding says it.
   * `applyIgnoreComments` lists it after all when a comment hides this finding, and takes the field off.
   */
  cliError?: InspectorIssue;
}
