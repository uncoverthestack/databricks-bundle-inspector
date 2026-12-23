import { own } from "../ownKeys.js";
import type { PathPart } from "./bundleDiff.js";
import { sameValue, type ValueChange } from "./compareValues.js";
import { isRecord, type Body } from "./resolvedResources.js";

/**
 * What a signed-in CLI does to a resource by itself, seen on every release from v1.26.0 to v1.33.0:
 * writing the same thing down in the YAML changes nothing for the next deploy. Only values that are
 * the same in every bundle are here, not ones made from its name, folder or user.
 */

/** The value a setting has when it isn't written, and the block around it is. */
const DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  apps: { description: "" },
  clusters: {
    autotermination_minutes: 60,
    "workload_type.clients.jobs": true,
    "workload_type.clients.notebooks": true,
  },
  dashboards: { embed_credentials: false },
  jobs: {
    name: "Untitled",
    max_concurrent_runs: 1,
    queue: { enabled: true },
    "continuous.pause_status": "UNPAUSED",
    "schedule.pause_status": "UNPAUSED",
    "trigger.pause_status": "UNPAUSED",
    "job_clusters.[].new_cluster.num_workers": 0,
    "job_clusters.[].new_cluster.workload_type.clients.jobs": true,
    "job_clusters.[].new_cluster.workload_type.clients.notebooks": true,
    edit_mode: "UI_LOCKED",
    format: "MULTI_TASK",
  },
  pipelines: { channel: "CURRENT", edition: "ADVANCED" },
  sql_warehouses: { auto_stop_mins: 120, enable_photon: true, max_num_clusters: 1, spot_instance_policy: "COST_OPTIMIZED" },
  volumes: { volume_type: "MANAGED" },
};

/** The preset that gives one of these another value. `mode: development` sets all three. */
const PRESET_FOR: Readonly<Record<string, string>> = {
  "jobs.name": "name_prefix",
  "jobs.max_concurrent_runs": "jobs_max_concurrent_runs",
  "jobs.continuous.pause_status": "trigger_pause_status",
  "jobs.schedule.pause_status": "trigger_pause_status",
  "jobs.trigger.pause_status": "trigger_pause_status",
};

/** In a job with a `git_source`, where a task's code comes from. */
const CODE_FROM_GIT = /^tasks\.\[\]\.(?:for_each_task\.task\.)?(?:dbt_task|gen_ai_compute_task|notebook_task|spark_python_task|sql_task\.file)\.source$/;

function valueAt(body: Body, path: readonly PathPart[]): unknown {
  let value: unknown = body;
  for (const part of path) {
    if (typeof part === "string") value = isRecord(value) ? own(value, part) : undefined;
    else value = Array.isArray(value) ? value.find((item) => isRecord(item) && item[part.key] === part.value) : undefined;
  }
  return value;
}

/**
 * Whether a change only writes down, or takes out, what the CLI fills in anyway.
 *
 * @param isPreset Whether the target gives this preset a value of its own in either version.
 */
export function isCliDefault(type: string, { change, path, setting, before, after }: ValueChange, bodies: readonly [Body, Body], isPreset: (preset: string) => boolean): boolean {
  if (change === "changed") return false;
  const isGit = type === "jobs" && CODE_FROM_GIT.test(setting) && bodies.every((body) => body.git_source !== undefined);
  const filledIn = isGit ? "GIT" : own(own(DEFAULTS, type) ?? {}, setting);
  if (filledIn === undefined || !sameValue(before ?? after, filledIn, setting, () => false)) return false;
  const preset = own(PRESET_FOR, `${type}.${setting}`);
  if (preset !== undefined && isPreset(preset)) return false;
  // A cluster that sizes itself gets no number of workers.
  return !(path.at(-1) === "num_workers" && bodies.some((body) => valueAt(body, [...path.slice(0, -1), "autoscale"]) !== undefined));
}

const NEW_SERVING_NAMES: Readonly<Record<string, string>> = { served_models: "served_entities", model_name: "entity_name", model_version: "entity_version" };
const OLD_SERVING_NAMES = Object.fromEntries(Object.entries(NEW_SERVING_NAMES).map(([old, now]) => [now, old]));

const servedIn = (body: Body, list: string): unknown[] => {
  const served = isRecord(body.config) ? own(body.config, list) : undefined;
  return Array.isArray(served) ? served : [];
};

function withServedEntities(body: Body): Body {
  const { served_models: _old, ...config } = body.config as Record<string, unknown>;
  const entity = (model: unknown) => {
    if (!isRecord(model)) return model;
    const renamed = Object.entries(model).map(([name, value]) => [own(NEW_SERVING_NAMES, name) ?? name, value] as const);
    // The CLI doesn't carry this one over, only a `false`.
    return Object.fromEntries(renamed.filter(([name, value]) => !(name === "burst_scaling_enabled" && String(value) === "true")));
  };
  return { ...body, config: { ...config, served_entities: servedIn(body, "served_models").map(entity) } };
}

/**
 * The CLI deploys `served_models` as `served_entities`, its new name. When one version has the old
 * name and the other the new one, the old one is renamed, so only real differences show.
 */
export function withNewServingNames(type: string, before: Body, after: Body): { bodies: [Body, Body]; renamed?: "old" | "new" } {
  const has = (body: Body, list: string, other: string) => servedIn(body, list).length > 0 && servedIn(body, other).length === 0;
  const isMove = (from: Body, to: Body) => has(from, "served_models", "served_entities") && has(to, "served_entities", "served_models");
  if (type === "model_serving_endpoints") {
    if (isMove(before, after)) return { bodies: [withServedEntities(before), after], renamed: "old" };
    if (isMove(after, before)) return { bodies: [before, withServedEntities(after)], renamed: "new" };
  }
  return { bodies: [before, after] };
}

/** The path as the file has it, where the names above are still the old ones. */
export function withOldServingNames(path: readonly PathPart[]): PathPart[] {
  return path.map((part) => (typeof part === "string" ? (own(OLD_SERVING_NAMES, part) ?? part) : part));
}
