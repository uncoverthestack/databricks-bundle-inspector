type Settings = Readonly<Record<string, unknown>>;

const joined = (...parts: unknown[]) => (parts.every((part) => typeof part === "string") ? parts.join("") : undefined);
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The name Databricks knows a resource by, as other settings write it in plain text, by resource type. */
export const RESOURCE_NAMES: Readonly<Record<string, (resource: Settings) => string | undefined>> = {
  catalogs: (r) => text(r.name),
  schemas: (r) => joined(r.catalog_name, ".", r.name),
  volumes: (r) => joined(r.catalog_name, ".", r.schema_name, ".", r.name),
  secret_scopes: (r) => text(r.name),
  model_serving_endpoints: (r) => text(r.name),
  apps: (r) => text(r.name),
  database_instances: (r) => text(r.name),
  // A model service's parent is `schemas/<catalog>.<schema>` (CLI acceptance tests), so its full name adds the ID.
  model_services: (r) =>
    typeof r.parent === "string" && r.parent.startsWith("schemas/") ? joined(r.parent.slice("schemas/".length), ".", r.model_service_id) : undefined,
  postgres_branches: (r) => joined(r.parent, "/branches/", r.branch_id),
  postgres_databases: (r) => joined(r.parent, "/databases/", r.database_id),
};

/** `securable_type` of an app's `uc_securable` entry → the resource type it names (CLI v1.27.0 schema). */
const UC_SECURABLE_TYPES: Readonly<Record<string, string>> = {
  VOLUME: "volumes",
  TABLE: "tables",
  FUNCTION: "functions",
  CONNECTION: "connections",
  MODEL_SERVICE: "model_services",
};

export interface NamedResource {
  type: string;
  name: string;
  /** The setting with the name, inside the entry. */
  field: readonly [block: string, setting: string];
}

/**
 * What one entry of an app's `resources` names by its name (#446). Plain IDs that only exist after
 * a deploy (`job`, `experiment`, `genie_space`) are left out: they can't be matched to the bundle.
 */
export function namedByAppResource(entry: Settings, isNamed: (value: unknown) => value is string): NamedResource[] {
  const found: NamedResource[] = [];
  const add = (type: string | undefined, block: string, setting: string): boolean => {
    const settings = entry[block];
    const name = typeof settings === "object" && settings !== null ? (settings as Settings)[setting] : undefined;
    if (type === undefined || !isNamed(name)) return false;
    found.push({ type, name, field: [block, setting] });
    return true;
  };
  add("model_serving_endpoints", "serving_endpoint", "name");
  add("apps", "app", "name");
  add("database_instances", "database", "instance_name");
  const securable = entry.uc_securable as Settings | null | undefined;
  const securableType = typeof securable?.securable_type === "string" ? securable.securable_type.toUpperCase() : "";
  add(Object.hasOwn(UC_SECURABLE_TYPES, securableType) ? UC_SECURABLE_TYPES[securableType] : undefined, "uc_securable", "securable_full_name");
  // A database is inside a branch, so the database is the more exact one when both are given.
  if (!add("postgres_databases", "postgres", "database")) add("postgres_branches", "postgres", "branch");
  return found;
}
