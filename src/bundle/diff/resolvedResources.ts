import { posix } from "node:path";
import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import { isLocalDependency } from "../localLibraries.js";
import { emptyRecord, hasOwnKey, own } from "../ownKeys.js";
import { referenceThroughVariable, splitVariableReference, valueAtPath, writtenVariable } from "../targetResolution.js";
import type { DiffResource } from "./bundleDiff.js";
import { pathKind } from "./pathSettings.js";
import type { WrittenBundle } from "./writtenBundle.js";

/** One version of the bundle: what the CLI read without signing in, and its files. */
export interface BundleVersion {
  config: ParsedBundleConfig;
  written: WrittenBundle;
}

export type Body = Record<string, unknown>;

/** The resources of one version as one target deploys them, by type and key. */
export interface ResolvedResources {
  resources: Map<string, Map<string, Body>>;
  /** References only a signed-in CLI can fill in, and the resources that use them. */
  signIn: Map<string, DiffResource[]>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The fields that name an item of a list, best first. */
export const ITEM_NAMES = ["task_key", "job_cluster_key", "environment_key", "label", "name", "principal", "feature_name", "key"] as const;

/** The settings that name a list item, or point at one by its name. The CLI reads them as text, and a variable can hold a number. */
const IDENTITY = new RegExp(String.raw`(?:^|\.)(?:task_key|job_cluster_key|environment_key)$|\.\[\]\.(?:${ITEM_NAMES.join("|")})$`);
const asIdentity = (value: unknown, setting: string): unknown => ((typeof value === "number" || typeof value === "boolean") && IDENTITY.test(setting) ? String(value) : value);

interface JoinedList {
  /** The field that names an item. */
  name: string;
  /** The target's item replaces the bundle's whole, instead of being merged into it. */
  replace?: true;
}

/** How the CLI joins the list items a target repeats, by resource type and list. Any other list only grows. */
const JOINED_LISTS: Readonly<Record<string, Readonly<Record<string, JoinedList>>>> = {
  jobs: { tasks: { name: "task_key" }, job_clusters: { name: "job_cluster_key" }, parameters: { name: "name" } },
  pipelines: { clusters: { name: "label" } },
  apps: { resources: { name: "name", replace: true } },
  ...Object.fromEntries(
    ["catalogs", "schemas", "volumes", "external_locations", "registered_models", "secrets", "vector_search_indexes"].map((type) => [
      type,
      { grants: { name: "principal" } },
    ]),
  ),
};

/** Permission levels from least to most: with two entries for one person or group, the CLI keeps the higher. */
const PERMISSION_LEVELS = [
  "CAN_VIEW",
  "CAN_READ",
  "CAN_VIEW_METADATA",
  "CAN_RUN",
  "CAN_QUERY",
  "CAN_USE",
  "CAN_EDIT",
  "CAN_EDIT_METADATA",
  "CAN_CREATE",
  "CAN_ATTACH_TO",
  "CAN_RESTART",
  "CAN_MONITOR",
  "CAN_MANAGE_RUN",
  "CAN_MANAGE_STAGING_VERSIONS",
  "CAN_MANAGE_PRODUCTION_VERSIONS",
  "CAN_MANAGE_INSIGHTS",
  "CAN_MANAGE",
  "IS_OWNER",
];
const OWN_PERMISSION_RULES = new Set(["secret_scopes", "cluster_policies"]);

/** Joins a target's value onto the shared one as the CLI does: empty changes nothing, lists grow, blocks merge. */
export function withOverride(base: unknown, override: unknown): unknown {
  if (base === undefined || base === null) return override;
  if (override === undefined || override === null) return base;
  if (Array.isArray(base) && Array.isArray(override)) return [...base, ...override];
  if (!isRecord(base) || !isRecord(override)) return override;
  const out = Object.assign(emptyRecord<unknown>(), base);
  for (const [key, value] of Object.entries(override)) out[key] = withOverride(own(base, key), value);
  return out;
}

/** A name as text. A variable can put a block where a name belongs, and a block here has no text of its own. */
const nameText = (value: unknown) => (typeof value === "object" && value !== null ? JSON.stringify(value) : String(value ?? ""));

/** How the CLI joins a list of a resource: `tasks` of `jobs` by `task_key`. Nothing for a list that only grows. */
export const joinedList = (type: string, list: string): JoinedList | undefined => own(own(JOINED_LISTS, type) ?? {}, list);

/** What the CLI tells an item of a joined list apart by. A pipeline cluster without a label is the default one, and labels ignore case. */
export const itemId = (item: Record<string, unknown>, { name }: JoinedList): string =>
  name === "label" ? nameText(item.label || "default").toLowerCase() : nameText(item[name]);

function joinItems(type: string, body: Body): void {
  for (const [list, joining] of Object.entries(own(JOINED_LISTS, type) ?? {})) {
    const items = body[list];
    if (!Array.isArray(items) || !items.every(isRecord)) continue;
    const joined = new Map<string, Record<string, unknown>>();
    for (const item of items) {
      const entry = joining.name === "label" && !item.label ? { ...item, label: "default" } : item;
      const id = itemId(entry, joining);
      const earlier = joined.get(id);
      joined.set(id, earlier && !joining.replace ? (withOverride(earlier, entry) as Record<string, unknown>) : entry);
    }
    // A privilege granted twice to one principal counts once.
    const once = (item: Record<string, unknown>) => (Array.isArray(item.privileges) ? { ...item, privileges: [...new Set(item.privileges)] } : item);
    body[list] = [...joined.values()].map((item) => (list === "grants" ? once(item) : item));
  }
}

function joinPermissions(type: string, body: Body): void {
  const entriesIn = body.permissions;
  if (OWN_PERMISSION_RULES.has(type) || !Array.isArray(entriesIn) || !entriesIn.every(isRecord)) return;
  const rank = (entry: Record<string, unknown>) => PERMISSION_LEVELS.indexOf(String(entry.level));
  const highest = new Map<string, Record<string, unknown>>();
  for (const entry of entriesIn) {
    const who = JSON.stringify([entry.user_name, entry.group_name, entry.service_principal_name]);
    const earlier = highest.get(who);
    if (!earlier || rank(entry) > rank(earlier)) highest.set(who, entry);
  }
  body.permissions = [...highest.values()];
}

/** Without the settings the CLI itself removes from a cluster: an instance pool decides them. */
function clusterAsDeployed(cluster: unknown): unknown {
  if (!isRecord(cluster)) return cluster;
  const out = { ...cluster };
  if (!out.instance_pool_id) {
    delete out.driver_instance_pool_id;
    return out;
  }
  for (const setting of ["enable_elastic_disk", "node_type_id", "driver_node_type_id", "azure_attributes"]) delete out[setting];
  for (const [block, kept] of [["aws_attributes", "instance_profile_arn"], ["gcp_attributes", "google_service_account"]] as const) {
    const attributes = out[block];
    if (!isRecord(attributes)) continue;
    if (hasOwnKey(attributes, kept)) out[block] = { [kept]: attributes[kept] };
    else delete out[block];
  }
  return out;
}

function cleanClusters(type: string, body: Body): Body {
  if (type === "clusters") return clusterAsDeployed(body) as Body;
  if (type !== "jobs") return body;
  const withCluster = (block: unknown): unknown => {
    if (!isRecord(block)) return block;
    const out = { ...block };
    if (isRecord(out.new_cluster)) out.new_cluster = clusterAsDeployed(out.new_cluster);
    if (isRecord(out.for_each_task)) out.for_each_task = { ...out.for_each_task, task: withCluster(out.for_each_task.task) };
    return out;
  };
  for (const list of ["tasks", "job_clusters"]) {
    if (Array.isArray(body[list])) body[list] = body[list].map(withCluster);
  }
  return body;
}

/** `${var.x}` or `${bundle.name}`, but not `$${var.x}`, which the CLI keeps as text. */
const FILLED_REFERENCE = /(?<!\$)\$\{(?:var\.([^}]+)|bundle\.name)\}/g;
const ONE_VARIABLE = /^\$\{var\.([^}]+)\}$/;
const CURRENT_USER = /(?<!\$)\$\{workspace\.current_user\.[^}]+\}/g;

/**
 * Fills in variables as one target sets them. The CLI does this only for a target it can sign in
 * to. A value only a signed-in CLI knows stays as written, and is handed to `onSignIn`.
 */
export class VariableFiller {
  private readonly bundleName: unknown;

  constructor(
    private readonly config: ParsedBundleConfig,
    private readonly target: string | undefined,
    private readonly onSignIn: (reference: string) => void = () => {},
    /** `false` leaves `${bundle.name}` as written, for a setting that is told apart from the bundle's own name. */
    private readonly fillsBundleName = true,
  ) {
    const inTarget = target === undefined ? undefined : own(config.targets, target)?.bundle;
    this.bundleName = (isRecord(inTarget) ? inTarget.name : undefined) ?? config.bundle?.name;
  }

  /** A variable's value before references in it are filled in; a `lookup` as the block it is written as. */
  private variable(reference: string, hops = 0): { found: boolean; name: string; value?: unknown } {
    const { name, path } = splitVariableReference(reference);
    const written = writtenVariable(this.config, name, this.target);
    if (!written) return { found: false, name };
    if (written.lookup) {
      this.onSignIn(`\${var.${name}}`);
      return { found: true, name, value: { lookup: written.lookup } };
    }
    const field = valueAtPath(written.value, path);
    // A field of a variable that is itself another variable is that one's.
    const onward = field.found || hops >= 11 ? undefined : referenceThroughVariable(written.value, path);
    return onward ? this.variable(onward.reference, hops + 1) : { name, ...field };
  }

  /** The variable when the whole text is one reference to a block or list: its value goes in as it is. */
  block(text: string): { name: string; value: Record<string, unknown> | unknown[] } | undefined {
    let current = text;
    for (let hops = 0; hops < 11; hops++) {
      const reference = ONE_VARIABLE.exec(current)?.[1];
      if (reference === undefined) return undefined;
      const { found, name, value } = this.variable(reference);
      if (!found) return undefined;
      if (Array.isArray(value) || isRecord(value)) return { name, value };
      if (typeof value !== "string") return undefined;
      current = value;
    }
    return undefined;
  }

  /** A value of any kind with the variables in it filled in, all the way down. An empty setting is left out. */
  value(value: unknown, depth = 0): unknown {
    if (typeof value === "string") {
      const block = depth < 11 ? this.block(value) : undefined;
      return block ? this.value(block.value, depth + 1) : this.text(value);
    }
    if (Array.isArray(value)) return value.map((item) => this.value(item, depth));
    return isRecord(value) ? Object.fromEntries(Object.entries(value).flatMap(([name, item]) => (item === null ? [] : [[name, this.value(item, depth)]]))) : value;
  }

  /** The text with its variables filled in. A text that is one reference keeps the value's own kind. */
  text(text: string, inside: readonly string[] = []): unknown {
    if (!text.includes("${")) return text;
    for (const [reference] of text.matchAll(CURRENT_USER)) this.onSignIn(reference);
    const valueOf = (reference: string): unknown => {
      // A variable that leads back to itself: the CLI reports it, so leave it as written.
      if (inside.includes(reference)) return undefined;
      const { found, value } = this.variable(reference);
      if (!found || value === undefined || value === null) return undefined;
      return typeof value === "string" ? this.text(value, [...inside, reference]) : value;
    };
    const only = ONE_VARIABLE.exec(text)?.[1];
    if (only !== undefined) return valueOf(only) ?? text;
    return text.replace(FILLED_REFERENCE, (match, reference: string | undefined) => {
      const value = reference !== undefined ? valueOf(reference) : this.fillsBundleName ? this.bundleName : undefined;
      if (value === undefined || value === null) return match;
      return typeof value === "object" ? JSON.stringify(value) : String(value);
    });
  }
}

const REFERENCE = /(?<!\$)\$\{(resources\.[^}]+|bundle\.target)\}/g;
const FOLDER_WITH_PREFIX = new Set(["dashboards.parent_path", "genie_spaces.parent_path"]);

/** A single value with references to the bundle's own resources replaced by what they stand for. */
export function writtenOut(value: unknown, type: string, setting: string, { resources }: ResolvedResources, target: string | undefined): string {
  let text = String(value);
  // A reference can lead to a setting that is one itself.
  for (let hops = 0; hops < 5 && text.includes("${"); hops++) {
    const next = text.replace(REFERENCE, (match, reference: string) => {
      if (reference === "bundle.target") return target ?? match;
      const [, group = "", key = "", ...rest] = reference.split(/\.|\[|\]/).filter((part) => part !== "");
      let found: unknown = resources.get(group)?.get(key);
      for (const part of rest) {
        found = Array.isArray(found) ? found[Number(part)] : isRecord(found) ? own(found, part) : undefined;
      }
      return rest.length > 0 && found !== undefined && typeof found !== "object" ? String(found) : match;
    });
    if (next === text) break;
    text = next;
  }
  return FOLDER_WITH_PREFIX.has(`${type}.${setting}`) && /^\/(?:Users|Shared)\//.test(text) ? `/Workspace${text}` : text;
}

/** Rewrites a path written in a file of `folder` so that it counts from somewhere else. */
type Place = (text: string, folder: string) => string;

/** Not a workspace, volume or cloud path, nor a reference that isn't filled in. */
const isLocalPath = (text: string) => text !== "" && !/^(?:[/~]|\$\{|[A-Za-z][A-Za-z0-9+.-]*:)/.test(text);

/** A path from the bundle folder. */
const fromBundleFolder: Place = (text, folder) => {
  if (!isLocalPath(text)) return text;
  const joined = posix.join(folder, text);
  return joined.length > 1 ? joined.replace(/\/$/, "") : joined;
};

/** A path from the file a resource is written in, as that file would write it. */
function fromFileIn(own: string): Place {
  // Far enough down that a path outside the bundle folder still has its `../`.
  const at = (path: string) => posix.join("/", "_/".repeat(12), path);
  return (text, folder) => {
    if (folder === own || !isLocalPath(text)) return text;
    const path = posix.relative(at(own), at(fromBundleFolder(text, folder)));
    return path.startsWith("../") ? path : `./${path}`;
  };
}

const PIP_FILE_OPTION = /^(-r|--requirement|-e|--editable|-c|--constraint)(\s+|=)(.+)$/;

/** The options whose value the CLI takes as a local path without a `./` too. */
const PIP_PATH_OPTION = /^(?:-r|-e|--editable) /;
/** What pip installs from a file. */
const PACKAGE_FILE = /\.(?:whl|zip|tar\.gz)(?:\[[^\]]*\])?$/i;

function dependencyFrom(place: Place, text: string, folder: string): string {
  const option = PIP_FILE_OPTION.exec(text);
  const file = option ? option[3]! : text;
  // The CLI also takes `dist/a.whl` and `-r requirements.txt` as local paths (live, v1.26.0 and v1.33.0).
  const isPlainName = isLocalPath(file) && (option ? PIP_PATH_OPTION.test(text) : PACKAGE_FILE.test(text) && isLocalDependency(text));
  if (!/^\.\.?\//.test(file) && !isPlainName) return text;
  const path = place(file, folder);
  const from = /^\.\.?\//.test(path) ? path : `./${path}`;
  return option ? `${option[1]} ${from}` : from;
}

/**
 * The resources one target deploys. The signed-out CLI merges the files, but neither applies a
 * target's overrides nor fills in variables, so both are done here by the CLI's own rules. Paths
 * are from the bundle folder, or from the file each resource is written in, as the graph reads them.
 * With `"asWritten"`, only the target's overrides are applied: variables and paths stay as they are.
 */
export function resolveResources(version: BundleVersion, target: string | undefined, how: "bundle" | "file" | "asWritten" = "bundle"): ResolvedResources {
  const { config, written } = version;
  const signIn = new Map<string, DiffResource[]>();
  let current: DiffResource = { type: "", key: "" };
  let place = fromBundleFolder;
  const filler = new VariableFiller(config, target, (reference) => {
    const uses = signIn.get(reference) ?? [];
    if (uses.at(-1) !== current) uses.push(current);
    signIn.set(reference, uses);
  });

  const resolve = (value: unknown, type: string, setting: string, folder: () => string, pathsAreLocal: boolean, depth: number): unknown => {
    if (Array.isArray(value)) return value.map((item) => resolve(item, type, `${setting}.[]`, folder, pathsAreLocal, depth));
    if (isRecord(value)) {
      const out = emptyRecord<unknown>();
      for (const [key, item] of Object.entries(value)) {
        // An empty setting (`schedule:`) deploys as if it weren't there.
        if (item !== null) out[key] = resolve(item, type, setting === "" ? key : `${setting}.${key}`, folder, pathsAreLocal, depth);
      }
      return out;
    }
    if (typeof value !== "string") return asIdentity(value, setting);
    if (how === "asWritten") return value;
    const block = depth < 11 ? filler.block(value) : undefined;
    // The CLI counts paths inside a block variable from the file that sets the variable.
    if (block) return resolve(block.value, type, setting, () => written.variableFolder(block.name, target), pathsAreLocal, depth + 1);
    const text = asIdentity(filler.text(value), setting);
    if (typeof text !== "string" || !pathsAreLocal) return text;
    const kind = pathKind(type, setting);
    if (kind === undefined) return text;
    return kind === "path" ? place(text, folder()) : dependencyFrom(place, text, folder());
  };

  const resources = new Map<string, Map<string, Body>>();
  const shared = (config.resources ?? {}) as Record<string, unknown>;
  const inTarget = target === undefined ? undefined : own(config.targets, target)?.resources;
  const overrides = isRecord(inTarget) ? inTarget : {};
  for (const type of new Set([...Object.keys(shared), ...Object.keys(overrides)])) {
    const sharedGroup = own(shared, type);
    const targetGroup = own(overrides, type);
    const base = isRecord(sharedGroup) ? sharedGroup : {};
    const override = isRecord(targetGroup) ? targetGroup : {};
    const group = new Map<string, Body>();
    for (const key of new Set([...Object.keys(base), ...Object.keys(override)])) {
      current = { type, key };
      if (how === "file") place = fromFileIn(written.resourceFolder(type, key, undefined));
      const own1 = own(base, key);
      const own2 = own(override, key);
      // A job that runs code from a Git repository has paths in that repository, not in the bundle.
      const pathsAreLocal = !(type === "jobs" && [own1, own2].some((body) => isRecord(body) && body.git_source));
      const part = (body: unknown, scope: string | undefined) =>
        resolve(body, type, "", () => written.resourceFolder(type, key, scope), pathsAreLocal, 0);
      const merged = withOverride(part(own1, undefined), part(own2, target));
      const body: Body = isRecord(merged) ? Object.assign(emptyRecord<unknown>(), merged) : {};
      joinItems(type, body);
      joinPermissions(type, body);
      group.set(key, cleanClusters(type, body));
    }
    if (group.size > 0) resources.set(type, group);
  }
  return { resources, signIn };
}
