import { isAtLeastVersion } from "../../databricksCli/parsing.js";
import { changedSettings, type SameValue, type ValueChange } from "./compareValues.js";
import { RECREATE_SETTINGS, type SettingChange } from "./recreateSettings.js";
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

/** Emptied when a deploy deletes or recreates them, as the new one starts empty (#1275, #1277, #1280). */
const HOLDS_DATA: ReadonlySet<string> = new Set(["catalogs", "schemas", "volumes"]);
/** Emptied when a deploy deletes them. Recreating them wasn't tested. */
const LAKEBASE_WITH_DATA: ReadonlySet<string> = new Set(["postgres_projects", "postgres_branches", "postgres_databases"]);
/**
 * A catalog with one of these shows data kept somewhere else. With `connection_name`, the outside
 * database keeps its rows (live, two runs, CLI v1.33.0, 2026-12-27). A share wasn't tested.
 */
const DATA_ELSEWHERE = ["connection_name", "provider_name", "share_name"];

/**
 * What happens to what is in a resource, by its settings in the old version, when the next deploy
 * deletes or recreates it (live, CLI v1.33.0, 2026-12-26 and 2026-12-27). Nothing when the resource
 * holds no data, or that isn't known.
 *
 * The files of an external volume stay. A volume without a type is managed, and one with a type that
 * isn't known gets no answer. A deleted Lakebase project can be restored for some days, unless
 * `purge_on_delete` is set or isn't known; a branch could not, with or without it.
 */
export function contentsAfter(warning: "mayBeDeleted" | "mayBeRecreated" | "mayStopDeploy" | undefined, type: string, body: Body): "lost" | "restorable" | undefined {
  if (warning !== "mayBeDeleted" && warning !== "mayBeRecreated") return undefined;
  if (type === "volumes" && (body.volume_type ?? "MANAGED") !== "MANAGED") return undefined;
  if (type === "catalogs" && DATA_ELSEWHERE.some((setting) => (body[setting] ?? "") !== "")) return undefined;
  if (HOLDS_DATA.has(type)) return "lost";
  // Its tables stay without the setting, though the CLI says they go too (live, two runs, 30 minutes, CLI v1.33.0, 2026-12-27).
  if (type === "pipelines") return warning === "mayBeDeleted" && String(body.cascade_on_destroy) === "true" ? "lost" : undefined;
  if (warning !== "mayBeDeleted" || !LAKEBASE_WITH_DATA.has(type)) return undefined;
  return type === "postgres_projects" && String(body.purge_on_delete ?? false) === "false" ? "restorable" : "lost";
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

/**
 * What the next deploy may do because of this change: delete the resource and create it again, or
 * stop, when `prevent_destroy` protects it. Only the guard in the new version counts: one added in the
 * same change stops the deploy, one taken out no longer does (#1213, live, CLI v1.33.0, 2026-12-24).
 */
export function recreateWarning(type: string, change: ValueChange, resourceNow: Body, cliVersion: string | undefined, same: SameValue): "mayBeRecreated" | "mayStopDeploy" | undefined {
  return mayBeRecreated(type, change, cliVersion, same) ? whenRecreated(resourceNow) : undefined;
}

export function whenRecreated({ lifecycle }: Body): "mayBeRecreated" | "mayStopDeploy" {
  return isRecord(lifecycle) && String(lifecycle.prevent_destroy) === "true" ? "mayStopDeploy" : "mayBeRecreated";
}

function mayBeRecreated(type: string, change: ValueChange, cliVersion: string | undefined, same: SameValue): boolean {
  const isListed = (setting: string) => onList(type, setting) !== undefined;
  const { lists } = change;
  // An item that came or went may have an answer of its own: a feature taken out of its set only updates the set.
  const byPosition = lists && !(isListed(change.setting) && lists.before.length !== lists.after.length);
  const inside = byPosition
    ? changedSettings(lists.before, lists.after, change.setting.replace(/\.\[\]$/, ""), same, isListed)
    : changedSettings(change.before, change.after, change.setting, same, isListed);
  return inside.some(({ setting, change: how }) => recreates(type, setting, how, cliVersion));
}

/** Whether a deploy creates the resource again when this single setting changes in this way. */
export function recreates(type: string, setting: string, how: SettingChange, cliVersion: string | undefined): boolean {
  const until = RECREATED_BEFORE[`${type}.${setting}`];
  if (until) return how === "changed" && cliVersion !== undefined && isAtLeastVersion(cliVersion, until) === false;
  const since = RECREATED_SINCE[`${type}.${setting}`];
  if (since && cliVersion !== undefined && isAtLeastVersion(cliVersion, since) === false) return false;
  return onList(type, setting)?.includes(how) ?? false;
}
