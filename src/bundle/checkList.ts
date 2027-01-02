/**
 * The list of checks (#648): for each finding code, its family (its section in
 * docs/checks.md) and what it stops, taken from what that section says.
 *
 * `stops` is the first step that goes wrong when the mistake is left in, which is what the
 * inspector is for: a deploy or a job run that would fail or do the wrong thing.
 *
 * - `validate`: the Databricks CLI's own `bundle validate` stops, with a real target. The
 *   inspector says so in the structural preview, before one is picked.
 * - `deploy`: `bundle validate` passes and `bundle deploy` fails.
 * - `run`: deploy passes, and the job, task or pipeline update fails.
 * - `silent`: it deploys and runs, but does something other than what is written.
 * - `advice`: nothing fails; worth a look.
 * - `coverage`: not a mistake in the bundle, but something the inspector couldn't check.
 * - `cli`: passed through from the Databricks CLI as it reported it.
 *
 * Each of the first four was confirmed by deploying and running a bundle with the mistake in it
 * (src/test/liveRules/probes). A code whose cases stop at different steps has the first of them.
 *
 * A code not shipped yet must meet the bar in docs/adding-a-check.md: a live probe, a near-miss
 * test and a step here (checked by checkList.test.ts), and the real-bundles pull request check.
 *
 * Every code that has shipped is in shippedCodes.json, with the release it first shipped in
 * since 0.4.0, when codes stopped changing. A shipped code is never renamed or removed.
 */

import type { InspectorIssueKind } from "./issues.js";

export type CheckFamily = "files" | "include" | "jobs" | "compute" | "code" | "configuration";

export type CheckStops = "validate" | "deploy" | "run" | "silent" | "advice" | "coverage" | "cli";

export interface CheckInfo {
  family: CheckFamily;
  stops: CheckStops;
}

export const CHECKS = {
  // Files and paths
  missing_file: { family: "files", stops: "validate" },
  notebook_missing_extension: { family: "files", stops: "validate" },
  missing_pipeline_source: { family: "files", stops: "validate" },
  unsupported_pipeline_file: { family: "files", stops: "run" },
  missing_library: { family: "files", stops: "deploy" },
  not_a_notebook: { family: "files", stops: "validate" },
  file_is_a_notebook: { family: "files", stops: "validate" },
  notebook_byte_order_mark: { family: "files", stops: "run" },
  path_is_a_folder: { family: "files", stops: "validate" },
  excluded_from_sync: { family: "files", stops: "run" },
  path_not_checked: { family: "files", stops: "coverage" },
  same_workspace_path: { family: "files", stops: "deploy" },
  file_scan_failed: { family: "files", stops: "coverage" },
  check_incomplete: { family: "files", stops: "coverage" },
  // include
  include_matches_nothing: { family: "include", stops: "silent" },
  resource_not_included: { family: "include", stops: "silent" },
  // Jobs
  unknown_task_dependency: { family: "jobs", stops: "deploy" },
  task_dependency_loop: { family: "jobs", stops: "deploy" },
  duplicate_task_key: { family: "jobs", stops: "silent" },
  task_key_case_mismatch: { family: "jobs", stops: "silent" },
  duplicate_job_parameter: { family: "jobs", stops: "silent" },
  environment_version_missing: { family: "jobs", stops: "deploy" },
  unknown_environment_key: { family: "jobs", stops: "deploy" },
  unknown_environment_variables_key: { family: "jobs", stops: "deploy" },
  duplicate_environment_key: { family: "jobs", stops: "deploy" },
  environments_not_checked: { family: "jobs", stops: "coverage" },
  project_environment_version_missing: { family: "jobs", stops: "run" },
  project_environment_version_unsupported: { family: "jobs", stops: "run" },
  project_environment_conflict: { family: "jobs", stops: "deploy" },
  multiple_job_triggers: { family: "jobs", stops: "deploy" },
  multiple_trigger_types: { family: "jobs", stops: "silent" },
  triggers_with_legacy_trigger: { family: "jobs", stops: "deploy" },
  continuous_trigger_combined: { family: "jobs", stops: "deploy" },
  too_many_triggers: { family: "jobs", stops: "deploy" },
  trigger_time_too_short: { family: "jobs", stops: "deploy" },
  unknown_task_reference: { family: "jobs", stops: "deploy" },
  task_reference_needs_quotes: { family: "jobs", stops: "deploy" },
  reference_needs_backticks: { family: "jobs", stops: "silent" },
  invalid_date_arithmetic: { family: "jobs", stops: "deploy" },
  date_arithmetic_passed_as_text: { family: "jobs", stops: "silent" },
  environment_on_legacy_compute: { family: "jobs", stops: "deploy" },
  environment_on_run_job_task: { family: "jobs", stops: "deploy" },
  multiple_task_types: { family: "jobs", stops: "silent" },
  serverless_task_libraries: { family: "jobs", stops: "deploy" },
  cluster_setting_dropped: { family: "jobs", stops: "silent" },
  invalid_job_parameter_name: { family: "jobs", stops: "deploy" },
  invalid_task_key: { family: "jobs", stops: "deploy" },
  task_without_type: { family: "jobs", stops: "deploy" },
  task_reference_not_upstream: { family: "jobs", stops: "deploy" },
  input_outside_for_each: { family: "jobs", stops: "deploy" },
  input_key_not_in_loop_items: { family: "jobs", stops: "run" },
  condition_task_in_for_each: { family: "jobs", stops: "deploy" },
  for_each_task_in_for_each: { family: "jobs", stops: "deploy" },
  run_job_unknown_job: { family: "jobs", stops: "deploy" },
  condition_operand_not_number: { family: "jobs", stops: "deploy" },
  condition_default_not_number: { family: "jobs", stops: "run" },
  condition_op_invalid: { family: "jobs", stops: "deploy" },
  condition_operand_missing: { family: "jobs", stops: "silent" },
  outcome_without_condition: { family: "jobs", stops: "deploy" },
  invalid_outcome: { family: "jobs", stops: "deploy" },
  outcome_missing: { family: "jobs", stops: "deploy" },
  depends_on_both_outcomes: { family: "jobs", stops: "silent" },
  for_each_inputs_not_array: { family: "jobs", stops: "deploy" },
  for_each_inputs_too_long: { family: "jobs", stops: "deploy" },
  for_each_run_job_concurrency: { family: "jobs", stops: "run" },
  unknown_job_parameter: { family: "jobs", stops: "deploy" },
  run_job_parameter_not_declared: { family: "jobs", stops: "advice" },
  run_job_parameter_singular: { family: "jobs", stops: "run" },
  run_job_parameter_reference_with_dot: { family: "jobs", stops: "run" },
  run_job_reference_singular_plural: { family: "jobs", stops: "run" },
  reference_singular_plural: { family: "jobs", stops: "deploy" },
  run_job_notebook_params_reference: { family: "jobs", stops: "deploy" },
  run_job_notebook_params_rejected: { family: "jobs", stops: "run" },
  job_parameter_reference_with_dot: { family: "jobs", stops: "deploy" },
  job_parameter_in_default: { family: "jobs", stops: "deploy" },
  dollar_job_parameter_reference: { family: "jobs", stops: "deploy" },
  pipeline_selection_not_found: { family: "jobs", stops: "run" },
  continuous_pipeline_in_job: { family: "jobs", stops: "run" },
  job_only_in_target: { family: "jobs", stops: "coverage" },
  alert_column_not_found: { family: "jobs", stops: "run" },
  alert_file_in_job: { family: "jobs", stops: "run" },
  // Compute
  runtime_end_of_support: { family: "compute", stops: "advice" },
  // Code in notebooks and files
  widget_not_set: { family: "code", stops: "run" },
  unused_parameter: { family: "code", stops: "advice" },
  parameters_not_checked: { family: "code", stops: "coverage" },
  parameter_name_case: { family: "code", stops: "silent" },
  sql_parameter_not_set: { family: "code", stops: "run" },
  sql_parameter_quoted: { family: "code", stops: "run" },
  sql_parameter_as_name: { family: "code", stops: "run" },
  schema_renamed_in_target: { family: "code", stops: "run" },
  task_value_unknown_task: { family: "code", stops: "run" },
  task_value_not_upstream: { family: "code", stops: "run" },
  task_value_from_other_branch: { family: "code", stops: "run" },
  task_value_from_condition_task: { family: "code", stops: "run" },
  task_value_from_run_job_task: { family: "code", stops: "run" },
  task_value_from_disabled_task: { family: "code", stops: "run" },
  task_value_key_not_set: { family: "code", stops: "run" },
  task_value_not_primitive: { family: "code", stops: "run" },
  secret_scope_name_mismatch: { family: "code", stops: "run" },
  run_target_not_found: { family: "code", stops: "run" },
  run_shares_cell: { family: "code", stops: "run" },
  warehouse_notebook_not_sql: { family: "code", stops: "run" },
  pipeline_setting_not_set: { family: "code", stops: "run" },
  // Bundle configuration
  missing_bundle_name: { family: "configuration", stops: "validate" },
  empty_bundle_name_in_root_path: { family: "configuration", stops: "silent" },
  wheel_artifact_without_build: { family: "configuration", stops: "deploy" },
  unresolved_variable: { family: "configuration", stops: "validate" },
  variable_reference_loop: { family: "configuration", stops: "validate" },
  resource_key_has_dot: { family: "configuration", stops: "validate" },
  internal_resource_set: { family: "configuration", stops: "validate" },
  resource_not_defined: { family: "configuration", stops: "validate" },
  variable_in_auth_field: { family: "configuration", stops: "validate" },
  variable_in_bundle_name: { family: "configuration", stops: "silent" },
  bundle_reference_not_filled_in: { family: "configuration", stops: "silent" },
  resource_reference_not_found: { family: "configuration", stops: "deploy" },
  invalid_engine: { family: "configuration", stops: "validate" },
  terraform_engine_removed: { family: "configuration", stops: "validate" },
  terraform_setting_has_no_effect: { family: "configuration", stops: "advice" },
  script_no_content: { family: "configuration", stops: "validate" },
  variable_in_script_content: { family: "configuration", stops: "validate" },
  script_env_reference_not_resolved: { family: "configuration", stops: "validate" },
  invalid_app_name: { family: "configuration", stops: "deploy" },
  invalid_schema_name: { family: "configuration", stops: "deploy" },
  invalid_volume_name: { family: "configuration", stops: "deploy" },
  pipeline_schema_and_target: { family: "configuration", stops: "deploy" },
  serverless_pipeline_clusters: { family: "configuration", stops: "deploy" },
  serverless_pipeline_edition: { family: "configuration", stops: "deploy" },
  invalid_schedule: { family: "configuration", stops: "deploy" },
  read_write_endpoint_exists: { family: "configuration", stops: "deploy" },
  unknown_served_entity: { family: "configuration", stops: "deploy" },
  unknown_app_resource: { family: "configuration", stops: "silent" },
  alert_empty_result_unknown: { family: "configuration", stops: "deploy" },
  secret_value_not_variable: { family: "configuration", stops: "validate" },
  secret_variable_has_default: { family: "configuration", stops: "validate" },
  cli_diagnostic: { family: "configuration", stops: "cli" },
  unknown_or_deprecated_field: { family: "configuration", stops: "cli" },
  unknown_task_type: { family: "configuration", stops: "coverage" },
  git_source_not_recommended: { family: "configuration", stops: "deploy" },
  unused_ignore_comment: { family: "configuration", stops: "advice" },
  inspector_check_failed: { family: "configuration", stops: "coverage" },
} as const satisfies Record<InspectorIssueKind, CheckInfo>;

/** A check's details. */
export function checkInfo(kind: InspectorIssueKind): CheckInfo {
  return CHECKS[kind];
}
