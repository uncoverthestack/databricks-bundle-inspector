import { isAtLeastVersion } from "../../databricksCli/parsing.js";
import { changedSettings, type SameValue, type ValueChange } from "./compareValues.js";
import { RECREATE_SETTINGS } from "./recreateSettings.js";
import { isRecord, type Body } from "./resolvedResources.js";

/**
 * The resource types a deploy was seen to delete when they leave the bundle, on every CLI release
 * from v1.20.0 to v1.33.0. Not `job_runs` (nothing is deleted) or `postgres_snapshot_schedules`
 * (its schedule is switched off). A type a later CLI adds gives no warning until it is tested:
 * `docs/databricks-cli-facts.txt` has the answer for each type (#1137).
 */
const DELETED_WITH_BUNDLE = new Set([
  "alerts",
  "apps",
  "catalogs",
  "cluster_policies",
  "clusters",
  "dashboards",
  "data_quality_monitors",
  "database_catalogs",
  "database_instances",
  "experiments",
  "external_locations",
  "feature_specs",
  "features",
  "genie_agents",
  "genie_spaces",
  "instance_pools",
  "jobs",
  "materialization_sets",
  "mcp_services",
  "model_provider_services",
  "model_services",
  "model_serving_endpoints",
  "models",
  "pipelines",
  "postgres_branches",
  "postgres_catalogs",
  "postgres_data_apis",
  "postgres_databases",
  "postgres_endpoints",
  "postgres_projects",
  "postgres_roles",
  "postgres_synced_tables",
  "quality_monitors",
  "registered_models",
  "schemas",
  "secret_scopes",
  "secrets",
  "sql_warehouses",
  "synced_database_tables",
  "vector_search_endpoints",
  "vector_search_indexes",
  "volumes",
  "zero_ops_agents",
]);

/** Settings later CLIs update instead: from this release on, a change no longer recreates the resource. */
const RECREATED_BEFORE: Readonly<Record<string, string>> = {
  "schemas.name": "v1.27.0",
  "registered_models.name": "v1.29.0",
};
/** The other way round: a change recreates the resource from this release on. */
const RECREATED_SINCE: Readonly<Record<string, string>> = {
  "materialization_sets.materialized_features.[].external_trigger": "v1.33.0",
};

export function mayBeDeleted(type: string): boolean {
  return DELETED_WITH_BUNDLE.has(type);
}

/** `{k}` is a free name, as in `job_parameters.{k}`. */
function onList(type: string, setting: string): readonly string[] | undefined {
  const settings = Object.hasOwn(RECREATE_SETTINGS, type) ? RECREATE_SETTINGS[type]! : {};
  if (Object.hasOwn(settings, setting)) return settings[setting];
  const freeName = setting.replace(/[^.]+$/, "{k}");
  return Object.hasOwn(settings, freeName) ? settings[freeName] : undefined;
}

/** Whether another order of a list can recreate the resource: `bundle plan` compares lists by position. */
export const orderCanRecreate = (type: string, list: string): boolean => onList(type, `${list}.[]`) !== undefined;

/** Whether the next deploy may delete the resource and create it again because of this change. */
export function mayBeRecreated(type: string, change: ValueChange, resourceNow: Body, cliVersion: string | undefined, same: SameValue): boolean {
  // The deploy stops with an error instead, so nothing is lost.
  if (isRecord(resourceNow.lifecycle) && String(resourceNow.lifecycle.prevent_destroy) === "true") return false;
  const isListed = (setting: string) => onList(type, setting) !== undefined;
  const { lists } = change;
  // An item that came or went may have an answer of its own: a feature taken out of its set only updates the set.
  const byPosition = lists && !(isListed(change.setting) && lists.before.length !== lists.after.length);
  const inside = byPosition
    ? changedSettings(lists.before, lists.after, change.setting.replace(/\.\[\]$/, ""), same, isListed)
    : changedSettings(change.before, change.after, change.setting, same, isListed);
  return inside.some(({ setting, change: how }) => {
    const until = RECREATED_BEFORE[`${type}.${setting}`];
    if (until) return how === "changed" && cliVersion !== undefined && isAtLeastVersion(cliVersion, until) === false;
    const since = RECREATED_SINCE[`${type}.${setting}`];
    if (since && cliVersion !== undefined && isAtLeastVersion(cliVersion, since) === false) return false;
    return onList(type, setting)?.includes(how) ?? false;
  });
}
