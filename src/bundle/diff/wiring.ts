import { own } from "../ownKeys.js";
import { namedByAppResource, RESOURCE_NAMES } from "../resources/resourceNames.js";
import { RESOURCE_REFERENCES } from "../resources/resourceReferences.js";
import { findClusterSecretReferences } from "../resources/secretScope.js";
import type { BundleChange, DiffResource, DiffVersion, PathPart, Wire, WireEnd } from "./bundleDiff.js";
import { ITEM_NAMES, isRecord, writtenOut, type Body, type ResolvedResources } from "./resolvedResources.js";

/**
 * Blocks that name a catalog and a schema in plain text. With `COMPOUND_NAMES`, the names the CLI
 * itself links to the bundle's own schemas and catalogs when it deploys; the integration test asks
 * the CLI which they are.
 */
const CATALOG_AND_SCHEMA: Readonly<Record<string, readonly { block: string; catalog: string; schema: string }[]>> = {
  volumes: [{ block: "", catalog: "catalog_name", schema: "schema_name" }],
  registered_models: [{ block: "", catalog: "catalog_name", schema: "schema_name" }],
  secrets: [{ block: "", catalog: "catalog_name", schema: "schema_name" }],
  pipelines: [
    { block: "", catalog: "catalog", schema: "schema" },
    { block: "", catalog: "catalog", schema: "target" },
  ],
  materialization_sets: ["offline_store_config", "online_store_config"].map((store) => ({
    block: `materialized_features.[].${store}`,
    catalog: "catalog_name",
    schema: "schema_name",
  })),
  model_serving_endpoints: ["ai_gateway.inference_table_config", "config.auto_capture_config"].map((block) => ({
    block,
    catalog: "catalog_name",
    schema: "schema_name",
  })),
};

/** How a setting writes a whole name: the text before it, and what each part of it is. A name with more or fewer parts is something else. */
const FORMS = {
  catalog: { start: "", between: ".", parts: ["catalogs"] },
  schema: { start: "", between: ".", parts: ["catalogs", "schemas"] },
  inSchema: { start: "", between: ".", parts: ["catalogs", "schemas", undefined] },
  parentSchema: { start: "schemas/", between: ".", parts: ["catalogs", "schemas"] },
  volumePath: { start: "/Volumes/", between: "/", parts: ["catalogs", "schemas", "volumes"] },
} as const;

const COMPOUND_NAMES: Readonly<Record<string, readonly { setting: string; form: keyof typeof FORMS }[]>> = {
  schemas: [{ setting: "catalog_name", form: "catalog" }],
  quality_monitors: [{ setting: "output_schema_name", form: "schema" }],
  zero_ops_agents: [{ setting: "scope.include.[].schema", form: "schema" }],
  vector_search_indexes: [{ setting: "name", form: "inSchema" }],
  features: [{ setting: "full_name", form: "inSchema" }],
  feature_specs: [{ setting: "name", form: "inSchema" }],
  model_services: [{ setting: "parent", form: "parentSchema" }],
  mcp_services: [{ setting: "parent", form: "parentSchema" }],
  model_provider_services: [{ setting: "parent", form: "parentSchema" }],
  genie_agents: [
    { setting: "definition.resources.tables.[].identifier", form: "inSchema" },
    { setting: "definition.resources.sql_functions.[].identifier", form: "inSchema" },
    { setting: "definition.instructions.join_specs.[].left.identifier", form: "inSchema" },
    { setting: "definition.instructions.join_specs.[].right.identifier", form: "inSchema" },
    { setting: "definition.resources.volumes.[].path", form: "volumePath" },
  ],
};

/** Where a cluster's settings are, which can name a secret as `{{secrets/scope/key}}`. */
const CLUSTERS: Readonly<Record<string, readonly string[]>> = {
  clusters: [""],
  pipelines: ["clusters.[]"],
  jobs: ["job_clusters.[].new_cluster", "tasks.[].new_cluster", "tasks.[].for_each_task.task.new_cluster"],
};

/** A name in plain text, and the setting that has it. */
export interface PlainName {
  resource: DiffResource;
  path: PathPart[];
}

/** What is joined to what in one version, for one target. */
export interface Wiring {
  wires: Map<string, Pick<Wire, "from" | "to" | "kind">>;
  /** The full name of each resource that has one, by type and key. */
  nameOf: Map<string, string>;
  /** The key of the resource with a name, by type and name. */
  keyOf: Map<string, string>;
  /** The settings that name something in plain text, by type and name. */
  namedIn: Map<string, PlainName[]>;
}

const id = (...parts: string[]) => parts.join("\0");

function endId({ type, key, part }: WireEnd): string {
  if (!part) return id(type, key);
  return part.kind === "task" ? id(type, key, "task", part.task) : id(type, key, part.list, part.name);
}

/** Scope names ignore case (#605); the CLI compares the others as they are written. */
const nameId = (type: string, name: string) => id(type, type === "secret_scopes" ? name.toLowerCase() : name);

const isName = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Every block at a path such as `clusters.[]`, with the path as the diff writes it. */
function blocksAt(value: unknown, names: readonly string[], path: PathPart[] = []): { value: unknown; path: PathPart[] }[] {
  const [name, ...rest] = names;
  if (name === undefined || name === "") return [{ value, path }];
  if (name === "[]") return Array.isArray(value) ? value.flatMap((item) => blocksAt(item, rest, [...path, ...itemPart(item)])) : [];
  const inside = isRecord(value) ? own(value, name) : undefined;
  return inside === undefined ? [] : blocksAt(inside, rest, [...path, name]);
}

function itemPart(item: unknown): PathPart[] {
  if (!isRecord(item)) return [];
  const key = ITEM_NAMES.find((field) => isName(own(item, field)));
  return key === undefined ? [] : [{ key, value: item[key] as string }];
}

/** The resource a setting belongs to, or the task or shared compute of a job it is inside. */
function endAt({ type, key }: DiffResource, [list, item]: readonly PathPart[]): WireEnd {
  const name = typeof item === "object" ? item.value : undefined;
  if (type !== "jobs" || name === undefined) return { type, key };
  if (list === "tasks") return { type, key, part: { kind: "task", task: name } };
  return list === "job_clusters" || list === "environments" ? { type, key, part: { kind: "shared", list, name } } : { type, key };
}

/** The parts of a resource that can use something: a job's tasks and shared compute each on their own. */
function partsOf(type: string, key: string, body: Body): { end: WireEnd; value: unknown }[] {
  const whole = { type, key };
  if (type !== "jobs") return [{ end: whole, value: body }];
  const lists = ["tasks", "job_clusters", "environments"];
  return Object.entries(body).flatMap(([setting, value]) =>
    lists.includes(setting) && Array.isArray(value)
      ? value.map((item) => ({ end: endAt(whole, [setting, ...itemPart(item)]), value: item as unknown }))
      : [{ end: whole, value }],
  );
}

function eachText(value: unknown, use: (text: string) => void): void {
  if (typeof value === "string") use(value);
  else if (Array.isArray(value)) for (const item of value) eachText(item, use);
  else if (isRecord(value)) for (const item of Object.values(value)) eachText(item, use);
}

/** The catalog, schema and volume a whole name has in it. */
function inCompoundName(text: string, form: keyof typeof FORMS): { type: string; name: string }[] {
  const { start, between, parts } = FORMS[form];
  if (!text.startsWith(start)) return [];
  const names = text.slice(start.length).split(between);
  // A path goes on inside the volume.
  const fits = form === "volumePath" ? names.length >= parts.length : names.length === parts.length;
  if (!fits || names.slice(0, parts.length).includes("")) return [];
  return parts.flatMap((type, index) => (type ? [{ type, name: names.slice(0, index + 1).join(".") }] : []));
}

/** Every name a resource's settings have in plain text, from the closed lists above. */
function plainNames(type: string, body: Body, inFull: (text: string) => string): { type: string; name: string; path: PathPart[] }[] {
  const found: { type: string; name: string; path: PathPart[] }[] = [];
  const add = (named: string, name: string, path: PathPart[]) => found.push({ type: named, name, path });

  for (const { block, catalog, schema } of own(CATALOG_AND_SCHEMA, type) ?? []) {
    for (const { value, path } of blocksAt(body, block.split("."))) {
      if (!isRecord(value) || !isName(value[catalog])) continue;
      const catalogName = inFull(value[catalog]);
      add("catalogs", catalogName, [...path, catalog]);
      if (isName(value[schema])) add("schemas", `${catalogName}.${inFull(value[schema])}`, [...path, schema]);
    }
  }
  for (const { setting, form } of own(COMPOUND_NAMES, type) ?? []) {
    for (const { value, path } of blocksAt(body, setting.split("."))) {
      // A name only a signed-in CLI knows has dots of its own.
      const text = isName(value) ? inFull(value) : "${";
      if (!text.includes("${")) for (const { type: named, name } of inCompoundName(text, form)) add(named, name, path);
    }
  }
  for (const block of own(CLUSTERS, type) ?? []) {
    for (const { value, path } of blocksAt(body, block.split("."))) {
      for (const { scope, path: setting } of findClusterSecretReferences(value)) {
        const [group = "", ...name] = setting.split(".");
        add("secret_scopes", scope, [...path, group, name.join(".")]);
      }
    }
  }
  if (type === "apps") {
    for (const { value, path } of blocksAt(body, ["resources", "[]"])) {
      if (!isRecord(value)) continue;
      for (const { type: named, name, field } of namedByAppResource(value, isName)) add(named, inFull(name), [...path, ...field]);
      const scope = isRecord(value.secret) ? value.secret.scope : undefined;
      if (isName(scope)) add("secret_scopes", inFull(scope), [...path, "secret", "scope"]);
    }
  }
  return found;
}

/** What uses what in one version of the bundle, as one target deploys it. Names built in code aren't seen. */
export function wiringOf(side: ResolvedResources, target: string | undefined): Wiring {
  const { resources } = side;
  const wiring: Wiring = { wires: new Map(), nameOf: new Map(), keyOf: new Map(), namedIn: new Map() };
  const join = (from: WireEnd, to: WireEnd, kind: Wire["kind"]) => {
    // A job that names itself, such as its own ID as a parameter.
    if (kind === "uses" && !from.part && from.type === to.type && from.key === to.key) return;
    wiring.wires.set(id(endId(from), endId(to), kind), { from, to, kind });
  };
  const inFull = (text: string) => (text.includes("${") ? writtenOut(text, "", "", side, target) : text);

  for (const [type, nameOf] of Object.entries(RESOURCE_NAMES)) {
    // Of two resources with one name, the CLI takes the first key.
    for (const [key, body] of [...(resources.get(type) ?? [])].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const written = nameOf(body);
      if (written === undefined) continue;
      const name = nameId(type, inFull(written));
      wiring.nameOf.set(id(type, key), name);
      if (!wiring.keyOf.has(name)) wiring.keyOf.set(name, key);
    }
  }

  for (const [type, group] of resources) {
    for (const [key, body] of group) {
      const resource = { type, key };
      for (const { end, value } of partsOf(type, key, body)) {
        eachText(value, (text) => {
          if (!text.includes("${resources.")) return;
          for (const [, named = "", namedKey = ""] of text.matchAll(RESOURCE_REFERENCES)) {
            if (resources.get(named)?.has(namedKey)) join({ type: named, key: namedKey }, end, "uses");
          }
        });
      }
      for (const { type: named, name, path } of plainNames(type, body, inFull)) {
        const nameKey = nameId(named, name);
        const places = wiring.namedIn.get(nameKey);
        if (places) places.push({ resource, path });
        else wiring.namedIn.set(nameKey, [{ resource, path }]);
        const namedKey = wiring.keyOf.get(nameKey);
        if (namedKey !== undefined) join({ type: named, key: namedKey }, endAt(resource, path), "uses");
      }
      if (type === "jobs") joinTasks(resource, body, join);
    }
  }
  return wiring;
}

/** The order of a job's tasks, and the shared compute each runs on. */
function joinTasks(job: DiffResource, body: Body, join: (from: WireEnd, to: WireEnd, kind: Wire["kind"]) => void): void {
  const listOf = (list: string): Record<string, unknown>[] => (Array.isArray(body[list]) ? body[list].filter(isRecord) : []);
  const namesIn = (list: string, field: string) => new Set(listOf(list).map((item) => item[field]));
  const tasks = namesIn("tasks", "task_key");
  const shared = [
    { list: "job_clusters", field: "job_cluster_key", names: namesIn("job_clusters", "job_cluster_key") },
    { list: "environments", field: "environment_key", names: namesIn("environments", "environment_key") },
  ] as const;
  for (const task of listOf("tasks")) {
    if (!isName(task.task_key)) continue;
    const to: WireEnd = { ...job, part: { kind: "task", task: task.task_key } };
    for (const dependency of Array.isArray(task.depends_on) ? task.depends_on : []) {
      const before: unknown = isRecord(dependency) ? dependency.task_key : undefined;
      if (isName(before) && tasks.has(before)) join({ ...job, part: { kind: "task", task: before } }, to, "runsAfter");
    }
    const inner = isRecord(task.for_each_task) ? task.for_each_task.task : undefined;
    for (const runs of [task, inner]) {
      if (!isRecord(runs)) continue;
      for (const { list, field, names } of shared) {
        const name = runs[field];
        if (isName(name) && names.has(name)) join({ ...job, part: { kind: "shared", list, name } }, to, "uses");
      }
    }
  }
}

/** Each wire once, with the targets that have it in each version. */
export function joinWires(perTarget: readonly { target: string | undefined; old: Wiring; new: Wiring }[]): Wire[] {
  const joined = new Map<string, Wire>();
  for (const { target, ...versions } of perTarget) {
    for (const version of ["old", "new"] as const) {
      for (const [key, ends] of versions[version].wires) {
        let wire = joined.get(key);
        if (!wire) joined.set(key, (wire = { ...ends }));
        const targets = (wire[version] ??= []);
        if (target !== undefined) targets.push(target);
      }
    }
  }
  return [...joined.values()];
}

/** Whether a resource had a name others can write in plain text, and no longer has it. Databricks ignores capitals in names. */
export function lostItsName({ type, key }: DiffResource, old: Wiring, now: Wiring): boolean {
  const before = old.nameOf.get(id(type, key));
  // Another resource can have the name now, such as the same schema under a new key.
  return before !== undefined && before.toLowerCase() !== now.nameOf.get(id(type, key))?.toLowerCase() && !now.keyOf.has(before);
}

/**
 * The settings that named a resource before it was renamed or removed, and still have the old name.
 * Only a setting that had it before counts: one that names it for the first time is meant to.
 */
export function stillOnOldName(resource: DiffResource, old: Wiring, now: Wiring): PlainName[] {
  if (!lostItsName(resource, old, now)) return [];
  const name = old.nameOf.get(id(resource.type, resource.key))!;
  const before = new Set((old.namedIn.get(name) ?? []).map((place) => JSON.stringify(place)));
  return (now.namedIn.get(name) ?? []).filter((place) => before.has(JSON.stringify(place)));
}

/** Where to start following the wires from a change. */
export function startOf({ resource, jobPart }: Pick<BundleChange, "resource" | "jobPart">): WireEnd {
  if (jobPart?.kind === "task") return { ...resource, part: jobPart };
  if (jobPart?.kind === "edge") return { ...resource, part: { kind: "task", task: jobPart.to } };
  if (jobPart?.kind === "shared" && jobPart.name !== undefined) return { ...resource, part: { kind: "shared", list: jobPart.list, name: jobPart.name } };
  return { ...resource };
}

export interface Connection {
  end: WireEnd;
  /** How many wires away: 1 for what uses the changed thing itself. */
  steps: number;
  /** The last wire on the shortest way there. */
  wire: Wire;
}

/**
 * Follows the wires of one version, from a changed thing to everything it is connected to, nearest
 * first. One version at a time: a way that is half old and half new never existed.
 */
export function wireFollower(wires: readonly Wire[], version: DiffVersion, target?: string): (start: WireEnd) => Connection[] {
  const from = new Map<string, Wire[]>();
  for (const wire of wires) {
    const targets = wire[version];
    if (!targets || (target !== undefined && !targets.includes(target))) continue;
    const start = endId(wire.from);
    const others = from.get(start);
    if (others) others.push(wire);
    else from.set(start, [wire]);
  }
  return (start) => {
    const seen = new Set([endId(start)]);
    const found: Connection[] = [];
    let nearest = [start];
    for (let steps = 1; nearest.length > 0; steps++) {
      const next: WireEnd[] = [];
      for (const end of nearest) {
        const { type, key, part } = end;
        // What runs a job is joined to the job, so it is reached from any of the job's tasks.
        const ways = [...(from.get(endId(end)) ?? []), ...(part?.kind === "task" ? (from.get(id(type, key)) ?? []) : [])];
        for (const wire of ways) {
          const reached = endId(wire.to);
          if (seen.has(reached)) continue;
          seen.add(reached);
          found.push({ end: wire.to, steps, wire });
          next.push(wire.to);
        }
      }
      nearest = next;
    }
    return found;
  };
}
