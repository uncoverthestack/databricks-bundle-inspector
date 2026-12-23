import { own } from "../ownKeys.js";
import type { PathPart } from "./bundleDiff.js";
import { isRecord } from "./resolvedResources.js";

/**
 * What kind of change it is, so a view can show one kind at a time (#1142). Every change is in
 * exactly one layer. A layer never says how serious a change is, and never hides one.
 */
export const LAYERS = [
  /** A whole resource, or a whole task of a job. */
  "addedOrRemoved",
  /** What it is called and where it is kept. */
  "names",
  /** What it runs on, and the packages installed there. */
  "compute",
  /** Which task runs after which, and whether it runs at all. */
  "order",
  /** What runs, and what it is given to work with. */
  "code",
  /** When it runs. */
  "schedule",
  /** Who can use it, and as whom it runs. */
  "access",
  /** Everything else, such as alerts, tags, descriptions, retries and time limits. */
  "other",
] as const;

export type Layer = (typeof LAYERS)[number];

/** The settings of each layer, separated by spaces. A list's items and free names are left out of a path. */
type LayerList = Readonly<Partial<Record<Exclude<Layer, "addedOrRemoved">, string>>>;

/** The same settings inside a block, such as a cluster's in `job_clusters.new_cluster`. */
function inside(block: string, list: LayerList): LayerList {
  return Object.fromEntries(Object.entries(list).map(([layer, settings]) => [layer, settings.split(" ").map((setting) => `${block}.${setting}`).join(" ")]));
}

function together(...lists: LayerList[]): LayerList {
  const joined: Partial<Record<keyof LayerList, string>> = {};
  for (const list of lists) {
    for (const [layer, settings] of Object.entries(list) as [keyof LayerList, string][]) joined[layer] = joined[layer] ? `${joined[layer]} ${settings}` : settings;
  }
  return joined;
}

/** A cluster, wherever it is written: a resource, a job's shared or own cluster, a pipeline's. */
const CLUSTER: LayerList = {
  names: "cluster_name",
  compute:
    "apply_policy_default_values autoscale autotermination_minutes aws_attributes aws_attributes.availability aws_attributes.ebs_volume_count " +
    "aws_attributes.ebs_volume_iops aws_attributes.ebs_volume_size aws_attributes.ebs_volume_throughput aws_attributes.ebs_volume_type " +
    "aws_attributes.first_on_demand aws_attributes.spot_bid_price_percent aws_attributes.zone_id azure_attributes cluster_log_conf dependency_mode " +
    "docker_image driver_instance_pool_id driver_node_type_flexibility driver_node_type_id enable_elastic_disk enable_local_disk_encryption " +
    "gcp_attributes gcp_attributes.availability gcp_attributes.boot_disk_size gcp_attributes.confidential_compute_type gcp_attributes.first_on_demand " +
    "gcp_attributes.local_ssd_count gcp_attributes.use_preemptible_executors gcp_attributes.zone_id init_scripts instance_pool_id is_single_node " +
    "kind node_type_id num_workers policy_id remote_disk_throughput runtime_engine spark_conf spark_env_vars spark_version " +
    "total_initial_remote_disk_size use_ml_runtime worker_node_type_flexibility workload_type",
  // Databricks calls `data_security_mode` the cluster's access mode.
  access: "aws_attributes.instance_profile_arn data_security_mode gcp_attributes.google_service_account single_user_name ssh_public_keys",
  other: "custom_tags",
};

/** A model behind a serving endpoint, in the current and the older list. */
const SERVED_MODEL: LayerList = {
  names: "name",
  compute:
    "burst_scaling_enabled max_provisioned_concurrency max_provisioned_throughput min_provisioned_concurrency min_provisioned_throughput " +
    "provisioned_model_units scale_to_zero_enabled workload_size workload_type",
  code: "environment_vars",
  access: "instance_profile_arn",
};

/** Same meaning in every type that has it, unless the type's own list says otherwise. */
const EVERY_TYPE: LayerList = {
  names: "name parent parent_path",
  access: "grants permissions run_as",
  other: "budget_policy_id comment custom_tags description lifecycle tags usage_policy_id",
};

/** Checked against every setting in the CLI's schema: a new one without a decision fails a test. */
export const LAYER_LISTS: Readonly<Record<string, LayerList>> = {
  alerts: {
    names: "display_name",
    compute: "warehouse_id",
    code: "evaluation evaluation.comparison_operator evaluation.empty_result_state evaluation.source evaluation.threshold file_path parameters query_text",
    schedule: "schedule",
    access: "run_as_user_name",
    other: "custom_description custom_summary custom_template_format evaluation.notification",
  },
  apps: {
    names: "space",
    compute: "compute_max_instances compute_min_instances compute_size compute_type",
    code: "config git_repository git_source source_code_path",
    access: "forward_user_access_token resources user_api_scopes",
    other: "telemetry_export_destinations thumbnail_path",
  },
  catalogs: {
    names: "storage_root",
    code: "connection_name options provider_name share_name",
    access: "isolation_mode",
    other: "custom_max_retention_hours managed_encryption_settings properties",
  },
  cluster_policies: {
    compute: "definition libraries max_clusters_per_user policy_family_definition_overrides policy_family_id",
  },
  clusters: together(CLUSTER, { compute: "libraries" }),
  dashboards: {
    names: "display_name path",
    compute: "warehouse_id",
    code: "dataset_catalog dataset_schema file_path serialized_dashboard",
    access: "embed_credentials",
    other: "create_time dashboard_id etag lifecycle_state update_time",
  },
  data_quality_monitors: {
    names: "data_profiling_config.assets_dir data_profiling_config.output_schema_id",
    compute: "data_profiling_config.warehouse_id",
    code:
      "anomaly_detection_config anomaly_detection_config.excluded_table_full_names data_profiling_config data_profiling_config.baseline_table_name " +
      "data_profiling_config.custom_metrics data_profiling_config.inference_log data_profiling_config.slicing_exprs data_profiling_config.snapshot " +
      "data_profiling_config.time_series object_id object_type",
    schedule: "data_profiling_config.schedule",
    other:
      "anomaly_detection_config.notification_settings data_profiling_config.notification_settings data_profiling_config.skip_builtin_dashboard",
  },
  database_catalogs: {
    names: "database_instance_name database_name",
    other: "create_database_if_not_exists",
  },
  database_instances: {
    compute: "capacity enable_readable_secondaries node_count stopped",
    code: "parent_instance_ref",
    access: "enable_pg_native_login",
    other: "retention_window_in_days",
  },
  experiments: {
    names: "artifact_location trace_location",
  },
  external_locations: {
    names: "url",
    access: "credential_name fallback read_only",
    other: "enable_file_events encryption_details file_event_queue skip_validation",
  },
  feature_specs: {
    compute: "extra_pip_requirements",
    code: "exclude_columns features",
  },
  features: {
    names: "full_name",
    code: "entities filter_condition function inputs source time_window timeseries_column",
    other: "lineage_context",
  },
  genie_agents: {
    names: "display_name genie_agent_id",
    compute: "warehouse_id",
    code: "definition",
  },
  genie_spaces: {
    names: "title",
    compute: "warehouse_id",
    code: "file_path serialized_space",
    other: "etag",
  },
  instance_pools: {
    names: "instance_pool_name",
    compute:
      "aws_attributes aws_attributes.availability aws_attributes.spot_bid_price_percent aws_attributes.zone_id azure_attributes disk_spec " +
      "enable_elastic_disk gcp_attributes idle_instance_autotermination_minutes max_capacity min_idle_instances node_type_flexibility node_type_id " +
      "preloaded_docker_images preloaded_spark_versions remote_disk_throughput total_initial_remote_disk_size",
    access: "aws_attributes.instance_profile_arn",
  },
  job_runs: {
    compute: "duration_target performance_target",
    order: "only",
    code:
      "dbt_commands jar_params job_id job_parameters notebook_params pipeline_params python_named_params python_params spark_submit_params sql_params",
    schedule: "lifecycle.triggers queue",
    other: "lifecycle.depends_on lifecycle.prevent_destroy",
  },
  jobs: together(
    {
      compute: "duration_target environments job_clusters performance_target",
      code: "environment_variables git_source parameters",
      schedule: "continuous max_concurrent_runs queue schedule trigger triggers",
      other: "email_notifications health notification_settings timeout_seconds webhook_notifications",
    },
    inside("job_clusters", { compute: "job_cluster_key new_cluster serverless_compute serverless_compute_id" }),
    inside("job_clusters.new_cluster", CLUSTER),
    // A `for_each_task`'s own task is looked up as a task.
    inside("tasks", {
      names: "task_key",
      compute:
        "ai_runtime_task.deployments.compute ai_runtime_task.docker_image_url ai_runtime_task.priority_class ai_runtime_task.unity_catalog_image_path " +
        "alert_task.warehouse_id compute dashboard_task.warehouse_id dbt_task.warehouse_id disable_auto_optimization environment_key existing_cluster_id " +
        "gen_ai_compute_task.compute gen_ai_compute_task.dl_runtime_image job_cluster_key libraries new_cluster notebook_task.warehouse_id " +
        "power_bi_task.warehouse_id sql_task.warehouse_id",
      order: "condition_task depends_on disabled for_each_task.concurrency run_if",
      code:
        "ai_function_task ai_runtime_task ai_runtime_task.code_source_path ai_runtime_task.deployments ai_runtime_task.deployments.command_path " +
        "ai_runtime_task.deployments.name ai_runtime_task.experiment ai_runtime_task.mlflow_artifact_location ai_runtime_task.mlflow_experiment_directory " +
        "ai_runtime_task.mlflow_run alert_task alert_task.alert_id alert_task.parameters alert_task.workspace_path clean_rooms_notebook_task " +
        "dashboard_task dashboard_task.dashboard_id dashboard_task.filters dbt_cloud_task dbt_platform_task dbt_task dbt_task.catalog dbt_task.commands " +
        "dbt_task.profiles_directory dbt_task.project_directory dbt_task.schema dbt_task.source environment_variables_key for_each_task for_each_task.inputs " +
        "for_each_task.task gen_ai_compute_task gen_ai_compute_task.command gen_ai_compute_task.mlflow_experiment_name gen_ai_compute_task.source " +
        "gen_ai_compute_task.training_script_path gen_ai_compute_task.yaml_parameters gen_ai_compute_task.yaml_parameters_file_path notebook_task " +
        "notebook_task.base_parameters notebook_task.notebook_path notebook_task.source pipeline_task power_bi_task " +
        "power_bi_task.connection_resource_name power_bi_task.incremental_refresh_config power_bi_task.power_bi_model power_bi_task.refresh_after_update " +
        "power_bi_task.tables python_operator_task python_wheel_task run_job_task spark_jar_task spark_python_task spark_submit_task sql_task " +
        "sql_task.alert sql_task.alert.alert_id sql_task.dashboard sql_task.dashboard.dashboard_id sql_task.file sql_task.parameters sql_task.query",
      other:
        "alert_task.subscribers dashboard_task.subscription description email_notifications health max_retries min_retry_interval_millis " +
        "notification_settings retry_on_timeout sql_task.alert.pause_subscriptions sql_task.alert.subscriptions sql_task.dashboard.custom_subject " +
        "sql_task.dashboard.pause_subscriptions sql_task.dashboard.subscriptions timeout_seconds webhook_notifications",
    }),
    inside("tasks.new_cluster", CLUSTER),
  ),
  materialization_sets: together(
    // Up to CLI 1.26 the notifications were the set's own.
    { names: "materialization_set_id", code: "materialized_features", other: "notifications" },
    inside("materialized_features", {
      names: "materialized_feature_id offline_store_config online_store_config",
      code: "feature_name",
      schedule: "cron_schedule cron_schedule_trigger external_trigger pipeline_schedule_state streaming_mode table_trigger",
      other: "budget_policy_id notifications tags",
    }),
  ),
  mcp_services: {
    names: "mcp_service_id",
    code: "config config.include_tool_selectors config.source_connection",
    access: "config.rate_limits",
  },
  model_provider_services: {
    names: "model_provider_service_id",
    code:
      "config config.allow_all_targets config.amazon_bedrock config.anthropic config.azure_openai config.bedrock_mantle config.custom " +
      "config.forward_headers config.forward_query_parameters config.forward_unmanaged_paths config.gemini_enterprise config.microsoft_foundry " +
      "config.openai config.provider_type config.targets",
    access: "config.rate_limits",
    other: "config.inference_table config.pricing",
  },
  model_services: {
    names: "model_service_id",
    code: "config config.routing",
    access: "config.rate_limits",
    other: "config.inference_table",
  },
  model_serving_endpoints: together(
    {
      compute: "route_optimized",
      code: "ai_gateway ai_gateway.fallback_config ai_gateway.guardrails config config.served_entities config.served_models config.traffic_config",
      access: "ai_gateway.rate_limits rate_limits",
      other: "ai_gateway.inference_table_config ai_gateway.usage_tracking_config config.auto_capture_config email_notifications telemetry_config",
    },
    inside("config.served_entities", together(SERVED_MODEL, { compute: "max_replicas min_replicas", code: "entity_name entity_version external_model" })),
    inside("config.served_models", together(SERVED_MODEL, { code: "model_name model_version" })),
  ),
  models: {},
  pipelines: together(
    {
      names: "catalog event_log schema storage target",
      // A pipeline's `libraries` are its own code, and packages.
      compute: "channel clusters edition environment libraries.jar libraries.maven libraries.whl photon serverless serverless_compute_id testing.environment",
      code: "configuration filters gateway_definition ingestion_definition libraries libraries.file libraries.glob libraries.notebook parameters root_path testing testing.sources",
      schedule: "continuous ingestion_definition.full_refresh_window restart_window trigger",
      other: "allow_duplicate_names cascade_on_destroy development id notifications",
    },
    inside("clusters", together(CLUSTER, { compute: "label" })),
    inside("ingestion_definition", {
      code:
        "connection_name connector_type data_staging_options ingest_from_uc_foreign_catalog ingestion_gateway_id netsuite_jar_path objects " +
        "source_configurations table_configuration",
    }),
  ),
  postgres_branches: {
    names: "branch_id",
    code: "source_branch source_branch_lsn source_branch_time source_snapshot",
    other: "expire_time is_protected no_expiry purge_on_delete replace_existing ttl",
  },
  postgres_catalogs: {
    names: "branch catalog_id postgres_database",
    other: "create_database_if_missing",
  },
  postgres_data_apis: {
    code: "db_aggregates_enabled db_extra_search_path db_max_rows db_schemas openapi_mode",
    access: "jwt_cache_max_lifetime jwt_role_claim_key server_cors_allowed_origins",
    other: "server_timing_enabled",
  },
  postgres_databases: {
    names: "database_id postgres_database",
    access: "role",
    other: "replace_existing",
  },
  postgres_endpoints: {
    names: "endpoint_id",
    compute: "autoscaling_limit_max_cu autoscaling_limit_min_cu disabled endpoint_type group no_suspension settings suspend_timeout_duration",
    other: "replace_existing",
  },
  postgres_projects: {
    names: "default_branch display_name project_id",
    compute: "default_endpoint_settings pg_version",
    access: "enable_pg_native_login",
    other: "history_retention_duration purge_on_delete",
  },
  postgres_roles: {
    names: "postgres_role role_id",
    access: "attributes auth_method identity_type membership_roles",
    other: "replace_existing",
  },
  postgres_snapshot_schedules: {
    names: "branch",
    schedule: "schedule",
  },
  postgres_synced_tables: {
    names: "branch new_pipeline_spec.storage_catalog new_pipeline_spec.storage_schema postgres_database synced_table_id",
    compute: "accelerated_sync existing_pipeline_id new_pipeline_spec new_pipeline_spec.pipeline_channel",
    code: "extra_columns primary_key_columns source_table_full_name timeseries_key type_overrides",
    schedule: "scheduling_policy",
    other: "create_database_objects_if_missing new_pipeline_spec.budget_policy_id",
  },
  quality_monitors: {
    names: "assets_dir output_schema_name",
    compute: "warehouse_id",
    code: "baseline_table_name custom_metrics data_classification_config inference_log slicing_exprs snapshot table_name time_series",
    schedule: "schedule",
    other: "latest_monitor_failure_msg notifications skip_builtin_dashboard",
  },
  registered_models: {
    names: "aliases catalog_name full_name schema_name storage_location",
    access: "owner",
    other: "created_at created_by metastore_id updated_at updated_by",
  },
  schemas: {
    names: "catalog_name storage_root",
    other: "custom_max_retention_hours properties secret_storage",
  },
  secret_scopes: {
    names: "backend_type keyvault_metadata",
  },
  secrets: {
    names: "catalog_name schema_name",
    code: "value",
    access: "owner",
    other: "expire_time",
  },
  sql_warehouses: {
    compute:
      "auto_stop_mins channel cluster_size enable_photon enable_serverless_compute max_dbu max_num_clusters min_num_clusters " +
      "reyden_cluster_size_multiplier spot_instance_policy statement_timeout warehouse_type",
    access: "instance_profile_arn",
    other: "creator_name",
  },
  synced_database_tables: {
    names: "database_instance_name logical_database_name spec.new_pipeline_spec.storage_catalog spec.new_pipeline_spec.storage_schema",
    compute: "spec.accelerated_sync spec.existing_pipeline_id spec.new_pipeline_spec",
    code: "spec spec.primary_key_columns spec.source_table_full_name spec.timeseries_key spec.type_overrides",
    schedule: "spec.scheduling_policy",
    other: "spec.create_database_objects_if_missing spec.new_pipeline_spec.budget_policy_id",
  },
  vector_search_endpoints: {
    compute: "endpoint_type target_qps",
  },
  vector_search_indexes: {
    compute: "endpoint_name",
    code: "delta_sync_index_spec direct_access_index_spec index_subtype index_type primary_key",
  },
  volumes: {
    names: "catalog_name schema_name storage_location volume_type",
  },
  zero_ops_agents: {
    names: "display_name zero_ops_agent_id",
    code: "custom_instructions_path scope",
    schedule: "pause_status",
    other: "automatic_maintenance notifications",
  },
};

type BySetting = ReadonlyMap<string, Layer>;

function bySetting(list: LayerList): BySetting {
  return new Map(Object.entries(list).flatMap(([layer, settings]) => settings.split(" ").map((setting): [string, Layer] => [setting, layer as Layer])));
}

/** The layer of each listed setting, by resource type. */
export const LAYER_OF_SETTING: Readonly<Record<string, BySetting>> = Object.fromEntries(
  Object.entries(LAYER_LISTS).map(([type, list]) => [type, new Map([...bySetting(EVERY_TYPE), ...bySetting(list)])]),
);

/** A path as the lists have it. A `for_each_task`'s own task reads as a task. */
export function listedPath(type: string, path: readonly PathPart[]): string[] {
  const names = path.filter((part) => typeof part === "string");
  while (type === "jobs" && names.length > 3 && names[0] === "tasks" && names[1] === "for_each_task" && names[2] === "task") names.splice(1, 2);
  return names;
}

/**
 * The layer of a change: the longest listed part of its path. What isn't on the lists is `other`,
 * never a guess. `item` is for a list whose items have no name: its one setting says what it is,
 * such as `whl` in a pipeline's `libraries`.
 */
export function layerOf(type: string, path: readonly PathPart[], item?: unknown): Layer {
  const settings = isRecord(item) ? Object.keys(item) : [];
  const names = listedPath(type, settings.length === 1 ? [...path, settings[0]!] : path);
  if (names.length === 0 || (type === "jobs" && names.length === 1 && names[0] === "tasks")) return "addedOrRemoved";
  const listed = own(LAYER_OF_SETTING, type);
  for (let length = names.length; listed && length > 0; length--) {
    const layer = listed.get(names.slice(0, length).join("."));
    if (layer) return layer;
  }
  return "other";
}
