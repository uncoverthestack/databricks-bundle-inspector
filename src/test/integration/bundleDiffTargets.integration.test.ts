import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RESTRICTED_EXECUTION_VARIABLE } from "../../databricksCli/restrictedExecution.js";
import type { ParsedBundleConfig } from "../../bundle/graph/bundleGraph.js";
import { compareVersions, type VersionToCompare } from "../../bundle/diff/compareVersions.js";
import { loadVersion } from "../../bundle/diff/loadVersion.js";
import { pathKind } from "../../bundle/diff/pathSettings.js";
import { WrittenBundle } from "../../bundle/diff/writtenBundle.js";
import { execFileAsync, validateBundleWithDependencies } from "../../bundle/validateBundle.js";
import { BundleSchema, databricksCli, inParallel, NAME_FIELDS, valuePairs, type SchemaSetting } from "./bundleSchemaSettings.js";
import { cliIsAtLeast } from "./cliVersion.js";
import { resolveResources } from "../../bundle/diff/resolvedResources.js";
import { wiringOf } from "../../bundle/diff/wiring.js";
import { signedOutConfigIn } from "../signedOutCli.js";
import { startFakeWorkspace, type FakeWorkspace } from "./fakeWorkspace.js";

/**
 * The bundle diff (#102) reads a bundle without signing in, where the CLI neither applies a target's
 * overrides nor fills in variables, and does both itself. Here the CLI does them too, signed in to a
 * pretend workspace, and the two answers must be the same.
 */
const describeDiff = cliIsAtLeast(1, 26, 0) ? describe : describe.skip;

type Block = Record<string, unknown>;
const isBlock = (value: unknown): value is Block => typeof value === "object" && value !== null && !Array.isArray(value);
interface Bundle {
  bundle: Block;
  variables?: Record<string, Block>;
  resources?: Record<string, Record<string, Block>>;
  targets: Record<string, { variables?: Block; resources?: Record<string, Record<string, Block>> }>;
}

let folder: string;
let schema: BundleSchema;
let workspace: FakeWorkspace;
let env: NodeJS.ProcessEnv;
let made = 0;

beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "dbi-diff-targets-"));
  schema = await BundleSchema.read();
  workspace = await startFakeWorkspace();
  await writeFile(path.join(folder, "empty.databrickscfg"), "");
  env = {
    ...process.env,
    DATABRICKS_HOST: workspace.host,
    DATABRICKS_TOKEN: "fake-token",
    DATABRICKS_CONFIG_FILE: path.join(folder, "empty.databrickscfg"),
    [RESTRICTED_EXECUTION_VARIABLE]: "1",
    BUNDLE_VAR_pw: "x",
    NO_PROXY: "127.0.0.1",
  };
  delete env.DATABRICKS_CONFIG_PROFILE;
});
beforeEach(() => void jest.spyOn(console, "debug").mockImplementation(() => {}));
afterAll(async () => {
  await workspace.close();
  await rm(folder, { recursive: true, force: true });
});

async function writeBundle(files: Record<string, string>): Promise<string> {
  const root = path.join(folder, String(made++));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
  return root;
}

/** What the CLI itself resolves for a target. It stops at the first error, which `error` then has. */
function askCli(root: string, target: string): Promise<{ config?: ParsedBundleConfig; error?: string }> {
  return new Promise((resolve) => {
    execFile(databricksCli, ["bundle", "validate", "-o", "json", "-t", target], { cwd: root, env, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }, (failed, stdout, stderr) => {
      const error = failed ? (/^Error: .*$/m.exec(stderr)?.[0] ?? "Error") : undefined;
      try {
        resolve({ config: JSON.parse(stdout) as ParsedBundleConfig, ...(error ? { error } : {}) });
      } catch {
        resolve({ error: error ?? "no output" });
      }
    });
  });
}

const readSignedOut = (version: "old" | "new", root: string) => loadVersion(version, root, root, { ok: true, candidate: databricksCli, versionOutput: undefined }, folder);

/** The CLI's own answer for one target, as a bundle with nothing left to resolve. */
function asVersion(version: "old" | "new", config: ParsedBundleConfig, target: string): VersionToCompare {
  return { config: { resources: config.resources ?? {}, targets: { [target]: {} } } as ParsedBundleConfig, written: new WrittenBundle(version, []), warnings: [] };
}

/** Settings the CLI fills in or words its own way once it is signed in. */
const SET_BY_CLI = new Set(["volume_path", "parent_path", "deployment", "edit_mode", "queue"]);
const DEPLOYING_USER = "tester@example.com";

/**
 * What each setting became: its value, or gone. Whether it was set before doesn't count, and a whole
 * block counts by its name, as the CLI writes out defaults.
 */
function outcome({ changes }: ReturnType<typeof compareVersions>, target: string): string[] {
  return changes
    .filter(({ targets, path: parts }) => targets.includes(target) && !SET_BY_CLI.has(String(parts.at(-1))) && !parts.includes("triggers_state"))
    // The CLI adds the person deploying to the permissions.
    .filter(({ path: parts, before, after }) => !(parts.includes("permissions") && JSON.stringify([before, after]).includes(DEPLOYING_USER)))
    .map(({ resource, path: parts, change, after }) => {
      // The CLI turns a local path into the folder it uploads to.
      const isPath = pathKind(resource.type, parts.map((part) => (typeof part === "string" ? part : "[]")).join(".")) !== undefined;
      return JSON.stringify([resource.type, resource.key, parts, change === "removed" ? "gone" : isPath ? "path" : isBlock(after) ? "block" : textOf(after)]);
    })
    .sort();
}
function textOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(textOf);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, textOf(item)]));
  return String(value);
}

/** `same`, what differs, or why the CLI refused the bundle. */
type Answer = string;
const isRefused = (answer: Answer) => answer.startsWith("refused");

/** Compares two bundles twice: read signed out by us, and resolved by the CLI. */
async function bothAnswers(before: Bundle, after: Bundle, targets: string[]): Promise<Record<string, Answer>> {
  const [old, now] = await Promise.all([before, after].map((bundle) => writeBundle({ "databricks.yml": JSON.stringify(bundle), "one.lvdash.json": "{}" })));
  const [oldRead, newRead] = await Promise.all([readSignedOut("old", old!), readSignedOut("new", now!)]);
  if (!oldRead.ok || !newRead.ok) return Object.fromEntries(targets.map((target) => [target, `refused: ${JSON.stringify([oldRead, newRead].filter(({ ok }) => !ok))}`]));
  const ours = compareVersions({ old: oldRead.version, new: newRead.version });
  const answers = await Promise.all(
    targets.map(async (target): Promise<[string, Answer]> => {
      const [a, b] = await Promise.all([askCli(old!, target), askCli(now!, target)]);
      if (a.error || b.error || !a.config || !b.config) return [target, `refused: ${a.error ?? b.error ?? "no output"}`];
      const cli = outcome(compareVersions({ old: asVersion("old", a.config, target), new: asVersion("new", b.config, target) }), target);
      const own = outcome(ours, target);
      // A setting taken out goes back to the CLI's default, which only the CLI's answer writes out.
      // In a job with a git source, the CLI writes out that a notebook comes from it.
      const missing = cli.filter((line) => !own.includes(line) && !line.endsWith('"source"],"GIT"]') && !line.endsWith('"source"],"WORKSPACE"]'));
      const extra = own.filter((line) => !cli.includes(line));
      const place = (line: string) => JSON.stringify((JSON.parse(line) as unknown[]).slice(0, 3));
      const backToDefault = extra.every((line) => line.endsWith('"gone"]')) && missing.map(place).sort().join() === extra.map(place).sort().join();
      return [target, backToDefault ? "same" : JSON.stringify({ onlyCli: missing.slice(0, 3), onlyOurs: extra.slice(0, 3) })];
    }),
  );
  return Object.fromEntries(answers);
}

/** Targets whose mode or presets decide some of the values the CLI fills in, and some whose don't. */
const PRESET_TARGETS: Record<string, Block> = {
  plain: {},
  development: { mode: "development" },
  production: { mode: "production", run_as: { user_name: DEPLOYING_USER }, workspace: { root_path: "/Workspace/Shared/x" } },
  paused: { presets: { trigger_pause_status: "PAUSED" } },
  runs: { presets: { jobs_max_concurrent_runs: 7 } },
  prefix: { presets: { name_prefix: "p_" } },
  tags: { presets: { tags: { a: "b" } } },
};
/** One resource before and after an edit. */
interface Edit {
  name: string;
  type: string;
  before: Block;
  after: Block;
}

/** Edits where "nothing changes" is true for only one of us and the CLI, in either direction and in any of the targets above. */
async function disagreements(edits: readonly Edit[]): Promise<string[]> {
  const bundle = (which: "before" | "after") => {
    const resources: Record<string, Record<string, Block>> = {};
    edits.forEach((edit, index) => ((resources[edit.type] ??= {})[`r${index}`] = edit[which]));
    return writeBundle({ "databricks.yml": JSON.stringify({ bundle: { name: "t" }, variables: { pw: {} }, resources, targets: PRESET_TARGETS }), "one.lvdash.json": "{}" });
  };
  const roots = [await bundle("before"), await bundle("after")] as const;
  const [before, after] = await Promise.all([readSignedOut("old", roots[0]), readSignedOut("new", roots[1])]);
  const [beforeAsNew, afterAsOld] = await Promise.all([readSignedOut("new", roots[0]), readSignedOut("old", roots[1])]);
  if (!before.ok || !after.ok || !beforeAsNew.ok || !afterAsOld.ok) return [`not read: ${JSON.stringify([before, after].filter(({ ok }) => !ok))}`];
  const ours = {
    "written down": compareVersions({ old: before.version, new: after.version }).changes,
    "taken out": compareVersions({ old: afterAsOld.version, new: beforeAsNew.version }).changes,
  };
  const wrong = await inParallel(Object.keys(PRESET_TARGETS), async (target) => {
    const [old, now] = await Promise.all(roots.map((root) => askCli(root, target)));
    if (old!.error || now!.error) return [`${target}: ${old!.error ?? now!.error}`];
    const resolved = ({ config }: Awaited<ReturnType<typeof askCli>>, { type }: Edit, index: number) =>
      JSON.stringify(textOf((config!.resources as Bundle["resources"])?.[type]?.[`r${index}`]));
    return edits.flatMap((edit, index) => {
      const cliSame = resolved(old!, edit, index) === resolved(now!, edit, index);
      return Object.entries(ours).flatMap(([how, changes]) => {
        const weSay = changes.filter(({ resource, targets }) => resource.key === `r${index}` && targets.includes(target));
        return cliSame === (weSay.length === 0) ? [] : [`${edit.name}, ${how}, ${target}: only ${cliSame ? "we say" : "the CLI says"} something changes`];
      });
    });
  }, 4);
  return wrong.flat();
}

/** Made from the bundle's name, folder, files or user, or an empty name for something that needs one: no fixed value. */
const NOT_FIXED = /^(?:\w+\.permissions|(?:jobs|pipelines)\.deployment|volumes\.volume_path|\w+\.parent_path|\w+\.serialized_\w+|experiments\.name|\w+\.\w+\.\[\]\.(?:name|task_key|job_cluster_key)|model_serving_endpoints\.config\.served_entities)$/;

/** What the CLI put into a resource that nobody wrote: each setting's path and value. */
function filledIn(written: unknown, resolved: unknown, at: (string | number)[] = []): { path: (string | number)[]; value: unknown }[] {
  if (Array.isArray(written) && Array.isArray(resolved)) return resolved.flatMap((item, index) => (index in written ? filledIn(written[index], item, [...at, index]) : []));
  if (!isBlock(written) || !isBlock(resolved)) return [];
  return Object.entries(resolved).flatMap(([name, value]) => (name in written ? filledIn(written[name], value, [...at, name]) : [{ path: [...at, name], value }]));
}
function withValue(body: Block, [first, ...rest]: readonly (string | number)[], value: unknown): Block {
  const child = (body as Record<string | number, unknown>)[first!];
  const next = rest.length === 0 ? value : withValue(child as Block, rest, value);
  return (Array.isArray(body) ? Object.assign([...body], { [first!]: next }) : { ...body, [first!]: next }) as Block;
}

/** Every value the CLI fills in by itself, found by leaving each setting out of the block it belongs to. */
async function valuesTheCliFillsIn(): Promise<{ found: Edit[]; refused: string[] }> {
  const gitSource = { git_url: "https://example.com/x", git_provider: "gitHub", git_branch: "main" };
  const found = new Map<string, Edit>();
  const refused: string[] = [];
  const look = async (type: string, bodies: Block[]): Promise<void> => {
    const resources = Object.fromEntries(bodies.map((body, index) => [`r${index}`, body]));
    const root = await writeBundle({ "databricks.yml": JSON.stringify({ bundle: { name: "t" }, variables: { pw: {} }, resources: { [type]: resources }, targets: { dev: {} } }), "one.lvdash.json": "{}" });
    const { config, error } = await askCli(root, "dev");
    if (error || !config) {
      if (bodies.length === 1) return void refused.push(`${type} ${JSON.stringify(bodies[0])}: ${error}`);
      const half = Math.ceil(bodies.length / 2);
      await Promise.all([look(type, bodies.slice(0, half)), look(type, bodies.slice(half))]);
      return;
    }
    bodies.forEach((body, index) => {
      for (const { path: parts, value } of filledIn(body, (config.resources as Bundle["resources"])?.[type]?.[`r${index}`])) {
        const name = `${type}.${parts.map((part) => (typeof part === "number" ? "[]" : part)).join(".")}`;
        const known = found.get(name);
        if (NOT_FIXED.test(name) || (known && JSON.stringify(known.before).length <= JSON.stringify(body).length)) continue;
        found.set(name, { name: `${name} = ${JSON.stringify(value)}`, type, before: body, after: withValue(body, parts, value) });
      }
    });
  };
  const batches = schema.types().flatMap((type) => {
    const alone = schema.settings(type).filter(({ path: parts }) => parts[0] !== "lifecycle").map((setting) => schema.resourceWith(setting));
    const bodies = [{}, ...alone.map((body) => complete(type, body, true))];
    if (type === "jobs") bodies.push(...alone.filter((body) => body.tasks).map((body) => ({ ...complete(type, body, true), git_source: gitSource })));
    const unique = [...new Map(bodies.map((body) => [JSON.stringify(body), body])).values()];
    return Array.from({ length: Math.ceil(unique.length / 40) }, (_, index) => ({ type, bodies: unique.slice(index * 40, index * 40 + 40) }));
  });
  await inParallel(batches, ({ type, bodies }) => look(type, bodies), 5);
  return { found: [...found.values()], refused };
}

/** What the CLI insists on before it resolves a bundle. */
const NEEDED: Record<string, Block> = {
  jobs: { name: "n" },
  pipelines: { name: "n" },
  schemas: { name: "n", catalog_name: "c" },
  volumes: { name: "n", catalog_name: "c", schema_name: "s" },
  registered_models: { name: "n", catalog_name: "c", schema_name: "s" },
  secrets: { name: "n", catalog_name: "c", schema_name: "s", value: "${var.pw}" },
  apps: { name: "n", source_code_path: "." },
  dashboards: { display_name: "d", file_path: "./one.lvdash.json", warehouse_id: "w" },
  genie_spaces: { title: "g", file_path: "./one.lvdash.json", warehouse_id: "w" },
  sql_warehouses: { name: "n" },
  models: { name: "n" },
  experiments: { name: "/Users/x/n" },
  catalogs: { name: "n" },
  external_locations: { name: "n", url: "s3://x", credential_name: "c" },
  model_serving_endpoints: { name: "n" },
  secret_scopes: { name: "n" },
  zero_ops_agents: { run_as: { user_name: "a@example.com" }, automatic_maintenance: { mode: "OFF" } },
};
/** Folders in the workspace, which the CLI also tidies. */
const WORKSPACE_FOLDERS = new Set(["dashboards.parent_path", "genie_spaces.parent_path", "experiments.name"]);
const PRINCIPALS = ["user_name", "group_name", "service_principal_name"];

const TASKS_ON_COMPUTE = ["dbt_task", "python_wheel_task", "spark_jar_task", "spark_python_task"];
const COMPUTE = ["existing_cluster_id", "new_cluster", "job_cluster_key", "environment_key"];

/** The same block with what the CLI needs next to it: a permission's level, a driver pool's worker pool, compute for a task. */
function complete(type: string, block: Block, isBase: boolean): Block {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (typeof value !== "object" || value === null) return value;
    const out: Block = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    if ("driver_instance_pool_id" in out) out.instance_pool_id ??= "p";
    if (TASKS_ON_COMPUTE.some((name) => name in out) && !COMPUTE.some((name) => name in out)) out.existing_cluster_id = "c";
    if (Array.isArray(out.grants)) out.grants = (out.grants as Block[]).map((grant) => ({ privileges: ["SELECT"], ...grant }));
    if (Array.isArray(out.permissions)) {
      out.permissions = (out.permissions as Block[]).map((entry) => {
        const who = PRINCIPALS.find((name) => entry[name]) ?? "group_name";
        return { level: entry.level ?? "CAN_MANAGE", [who]: entry[who] ?? "g" };
      });
    }
    return out;
  };
  const needed = isBase ? { ...NEEDED[type] } : {};
  if (type === "apps" && "git_source" in block) delete needed.source_code_path;
  return { ...needed, ...(visit(block) as Block) };
}

/**
 * Left out: paths (tested below), a secret's value (never shown), names of other resources, and two
 * blocks the CLI rewrites as another setting or as text.
 */
const isUsable = (setting: SchemaSetting) =>
  valuePairs(setting).length > 0 &&
  pathKind(setting.type, setting.path.join(".")) === undefined &&
  !(setting.type === "secrets" && setting.path[0] === "value") &&
  !(setting.path[0] === "lifecycle" && setting.path[1] === "depends_on") &&
  !(setting.type === "model_serving_endpoints" && setting.path[1] === "served_models") &&
  !(setting.type === "cluster_policies" && setting.kind === "any");

/** The settings the CLI resolves in a small bundle, each with the pair of values it takes. */
interface TakenSetting {
  setting: SchemaSetting;
  values: [unknown, unknown];
}

/** A catalog, a schema and a volume, and each way another setting can write their names. */
const NAMED: Record<string, Record<string, Block>> = {
  catalogs: { named_catalog: { name: "main" } },
  schemas: { named_schema: { name: "sales", catalog_name: "main" } },
  volumes: { named_volume: { name: "raw", catalog_name: "main", schema_name: "sales" } },
};
const WAYS_TO_NAME = ["main", "sales", "main.sales", "main.sales.x", "schemas/main.sales", "/Volumes/main/sales/raw/x"];

/** The named resources each setting is joined to when it has their name in plain text: by the CLI, and by us. */
async function plainNames(): Promise<{ byCli: string[]; byUs: string[]; refused: number }> {
  const [byCli, byUs] = [new Set<string>(), new Set<string>()];
  let refused = 0;
  type Named = { type: string; setting: string; body: Block };
  const look = async (batch: Named[]): Promise<void> => {
    const resources = structuredClone(NAMED);
    batch.forEach(({ type, body }, index) => ((resources[type] ??= {})[`r${index}`] = body));
    const root = await writeBundle({ "databricks.yml": JSON.stringify({ bundle: { name: "t" }, variables: { pw: {} }, resources, targets: { dev: {} } }), "one.lvdash.json": "{}" });
    const [{ config, error }, ours] = await Promise.all([askCli(root, "dev"), readSignedOut("new", root)]);
    if (error || !config || !ours.ok) {
      if (batch.length === 1) return void refused++;
      const half = Math.ceil(batch.length / 2);
      await Promise.all([look(batch.slice(0, half)), look(batch.slice(half))]);
      return;
    }
    const { wires } = wiringOf(resolveResources(ours.version, "dev"), "dev");
    batch.forEach(({ type, setting }, index) => {
      const linked = JSON.stringify((config.resources as Bundle["resources"])?.[type]?.[`r${index}`]).matchAll(/\$\{resources\.(\w+)\.named_\w+\.name\}/g);
      for (const [, named] of linked) byCli.add(`${type}.${setting} > ${named}`);
      for (const { from, to } of wires.values()) if (from.key.startsWith("named_") && to.type === type && to.key === `r${index}`) byUs.add(`${type}.${setting} > ${from.type}`);
    });
  };
  const all = schema.types().flatMap((type) =>
    schema
      .settings(type)
      .filter(({ kind, values, path: parts }) => kind === "string" && !values && parts[0] !== "lifecycle" && parts[0] !== "grants" && parts[0] !== "permissions")
      .flatMap((setting) =>
        WAYS_TO_NAME.map((value): Named => {
          // A schema's name says nothing without the catalog next to it.
          const besides = (block: unknown, [part, ...rest]: string[]): unknown => {
            if (Array.isArray(block)) return block.map((item) => besides(item, rest));
            if (!isBlock(block) || part === undefined) return block;
            if (rest.length > 0) return { ...block, [part]: besides(block[part], rest) };
            const catalog = part.startsWith("catalog") ? {} : type === "pipelines" ? { catalog: "main" } : /schema/.test(part) ? { catalog_name: "main" } : {};
            return { ...catalog, ...block };
          };
          return { type, setting: setting.path.join("."), body: complete(type, besides(schema.resourceWith(setting, { value }), setting.path) as Block, true) };
        }),
      ),
  );
  const batches = Array.from({ length: Math.ceil(all.length / 60) }, (_, index) => all.slice(index * 60, index * 60 + 60));
  await inParallel(batches, look, 6);
  return { byCli: [...byCli].sort(), byUs: [...byUs].sort(), refused };
}

/** Repeatable random numbers, so a bundle that fails can be made again from its number. */
function randomFrom(seed: number) {
  let state = seed + 1;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (part: number) => next() < part, upTo: (count: number) => Math.floor(next() * count), pick: <Item>(items: readonly Item[]) => items[Math.floor(next() * items.length)]! };
}
type Random = ReturnType<typeof randomFrom>;

/** One setting of a random bundle: where it is written, and its value. */
interface Placed {
  target: "" | "dev" | "prod";
  key: string;
  taken: TakenSetting;
  value: unknown;
  /** The name of the list items it is in. */
  itemName: string;
}

const COMMON_TYPES = ["jobs", "jobs", "jobs", "pipelines", "pipelines", "schemas", "volumes", "apps", "clusters", "sql_warehouses", "model_serving_endpoints"];

function randomBundle(random: Random, taken: Map<string, TakenSetting[]>): Placed[] {
  const placed: Placed[] = [];
  for (let index = 0; index < 2 + random.upTo(4); index++) {
    const type = random.pick(random.chance(0.6) ? COMMON_TYPES : [...taken.keys()]);
    const count = 2 + random.upTo(5);
    for (let nth = 0; nth < count; nth++) placed.push(randomSetting(random, taken.get(type)!, `r${index}`, nth === 0 ? "" : random.pick(["", "", "", "dev", "prod"] as const)));
  }
  return placed;
}
function randomSetting(random: Random, settings: TakenSetting[], key: string, target: Placed["target"]): Placed {
  const taken = random.pick(settings);
  const isText = taken.setting.kind === "string" && !taken.setting.values && taken.values[0] === "one";
  const value = isText && random.chance(0.3) ? random.pick(["${var.x}", "pre-${var.x}"]) : random.pick(taken.values);
  return { target, key, taken, value, itemName: random.pick(["id", "id", "k2"]) };
}
function edited(random: Random, bundle: Placed[], taken: Map<string, TakenSetting[]>): Placed[] {
  const placed = bundle.map((each) => ({ ...each }));
  for (let left = 1 + random.upTo(8); left > 0; left--) {
    const one = random.pick(placed);
    const kind = random.upTo(10);
    if (kind < 5) one.value = random.pick(one.taken.values);
    else if (kind < 7 && placed.length > 1) placed.splice(placed.indexOf(one), 1);
    else placed.splice(random.upTo(placed.length + 1), 0, randomSetting(random, taken.get(one.taken.setting.type)!, one.key, random.pick(["", "dev", "prod"] as const)));
  }
  return placed;
}

/** Two pieces of the same resource as one, as a person would write them: list items with the same name are one item. */
function joined(a: unknown, b: unknown): unknown {
  if (isBlock(a) && isBlock(b)) {
    const both: Block = { ...a };
    for (const [key, value] of Object.entries(b)) both[key] = key in a ? joined(a[key], value) : value;
    return both;
  }
  if (!Array.isArray(a) || !Array.isArray(b) || ![...a, ...b].every(isBlock)) return b;
  const items = [...(a as Block[])];
  for (const item of b as Block[]) {
    const name = NAME_FIELDS.find((field) => typeof item[field] === "string");
    const same = items.findIndex((each) => !name || each[name] === item[name]);
    if (same === -1) items.push(item);
    else items[same] = joined(items[same], item) as Block;
  }
  return items;
}
const withItemName = (value: unknown, name: string): unknown => JSON.parse(JSON.stringify(value).replaceAll(/"(\w+)":"id"/g, (text, field: string) => (NAME_FIELDS.includes(field) ? `"${field}":"${name}"` : text)));

function asBundle(placed: Placed[], variables: { base: string; dev?: string; prod?: string }): Bundle {
  const target = (value?: string) => ({ resources: {}, ...(value ? { variables: { x: value } } : {}) });
  const bundle = { bundle: { name: "t" }, variables: { pw: {}, x: { default: variables.base } }, resources: {} as Record<string, Record<string, Block>>, targets: { dev: target(variables.dev), prod: target(variables.prod) } } satisfies Bundle;
  const inBase = new Set(placed.filter((each) => each.target === "").map(({ key }) => key));
  for (const { target: where, key, taken, value, itemName } of placed) {
    if (!inBase.has(key)) continue;
    const { type } = taken.setting;
    const resources: Record<string, Record<string, Block>> = where === "" ? bundle.resources : bundle.targets[where].resources;
    const block = withItemName(schema.resourceWith(taken.setting, { value }), itemName);
    (resources[type] ??= {})[key] = joined(resources[type][key] ?? {}, block) as Block;
  }
  for (const [resources, isBase] of [[bundle.resources, true], [bundle.targets.dev.resources, false], [bundle.targets.prod.resources, false]] as [Record<string, Record<string, Block>>, boolean][]) {
    for (const [type, blocks] of Object.entries(resources)) for (const key of Object.keys(blocks)) blocks[key] = complete(type, blocks[key]!, isBase);
  }
  return bundle;
}

let settingsTried: Promise<{ different: string[]; refused: string[]; taken: TakenSetting[] }> | undefined;
/** Every setting, overridden in one target: many in one bundle first, then alone when that bundle gives another answer. */
function everySetting() {
  return (settingsTried ??= tryEverySetting());
}
async function tryEverySetting() {
  const settings = schema.types().flatMap((type) => schema.settings(type)).filter(isUsable);
  const bundles = (batch: SchemaSetting[], pair: number): [Bundle, Bundle] | undefined => {
    const usable = batch.filter((setting) => valuePairs(setting)[pair]);
    if (usable.length === 0) return undefined;
    const resources = (which: 0 | 1) =>
      Object.fromEntries(
        usable.map((setting) => [
          `r${settings.indexOf(setting)}`,
          complete(setting.type, schema.resourceWith(setting, { value: valuePairs(setting)[pair]![which] }), which === 0),
        ]),
      );
    const type = batch[0]!.type;
    const shared = { bundle: { name: "t" }, variables: { pw: {} }, resources: { [type]: resources(0) } };
    return [{ ...shared, targets: { dev: {} } }, { ...shared, targets: { dev: { resources: { [type]: resources(1) } } } }];
  };

  let open: SchemaSetting[] = settings;
  const different: string[] = [];
  const taken: TakenSetting[] = [];
  const why = new Map<SchemaSetting, string>();
  for (const [size, pair] of [[40, 0], [1, 0], [1, 1], [1, 2]] as const) {
    const batches = inBatches(open, size);
    const answers = await inParallel(batches, async (batch) => {
      const pairOfBundles = bundles(batch, pair);
      return pairOfBundles ? (await bothAnswers(...pairOfBundles, ["dev"])).dev! : `refused: ${why.get(batch[0]!)}`;
    }, 5);
    open = [];
    batches.forEach((batch, index) => {
      const answer = answers[index]!;
      if (answer === "same") taken.push(...batch.map((setting) => ({ setting, values: valuePairs(setting)[pair]! })));
      else if (size > 1 || isRefused(answer)) {
        open.push(...batch);
        for (const setting of batch) why.set(setting, answer.replace(/^refused: /, ""));
      }
      else different.push(`${nameOf(batch[0]!)}: ${answer}`);
    });
  }
  return { different, refused: open.map((setting) => `${nameOf(setting)}: ${why.get(setting)}`), taken };
}
const nameOf = ({ type, path: parts }: SchemaSetting) => `${type}.${parts.join(".")}`;
/** Settings of one type at a time, at most `size` together. */
function inBatches(settings: readonly SchemaSetting[], size: number): SchemaSetting[][] {
  const batches: SchemaSetting[][] = [];
  for (const setting of settings) {
    const last = batches.at(-1);
    if (last && last.length < size && last[0]!.type === setting.type) last.push(setting);
    else batches.push([setting]);
  }
  return batches;
}

describeDiff(`the bundle diff and the CLI resolve a target the same way (${databricksCli})`, () => {
  test("every setting, overridden in one target", async () => {
    const { different, refused, taken } = await everySetting();
    expect(different).toEqual([]);
    // What the CLI refuses on its own (an incomplete block) has no answer to compare with.
    expect(refused.length > taken.length / 20 ? refused : []).toEqual([]);
  }, 300_000);

  test("random bundles, with several edits at once and values from variables", async () => {
    const taken = new Map<string, TakenSetting[]>();
    for (const each of (await everySetting()).taken) {
      if (NAME_FIELDS.includes(each.setting.path.at(-1)!) || each.setting.path[0] === "lifecycle" || each.setting.kind === "any") continue;
      taken.set(each.setting.type, [...(taken.get(each.setting.type) ?? []), each]);
    }
    const answers = await inParallel(Array.from({ length: 150 }), async (_, seed) => {
      const random = randomFrom(seed);
      const before = randomBundle(random, taken);
      const after = edited(random, before, taken);
      const old = { base: "v1", prod: "v2" };
      const now = { base: random.chance(0.5) ? "v7" : "v1", prod: "v2", ...(random.chance(0.3) ? { dev: "v5" } : {}) };
      return bothAnswers(asBundle(before, old), asBundle(after, now), ["dev", "prod"]);
    }, 5);
    const all = answers.flatMap((answer, seed) => Object.entries(answer).map(([target, result]) => ({ bundle: `${seed} ${target}`, result })));
    expect(all.filter(({ result }) => result !== "same" && !isRefused(result))).toEqual([]);
    expect(all.filter(({ result }) => result === "same").length).toBeGreaterThan(all.length / 2);
  }, 300_000);

  test("a value the CLI fills in anyway is no change when it is written down or taken out, unless a mode or preset decides it", async () => {
    const { found, refused } = await valuesTheCliFillsIn();
    expect(found.length).toBeGreaterThan(30);
    // Blocks that are incomplete without the setting left out. The CLI fills in nothing for them.
    expect(refused.length).toBeLessThan(40);
    expect(await disagreements(found)).toEqual([]);
  }, 180_000);

  test("the same values where they do change something, and the old names of served entities", async () => {
    const job = (name: string, before: Block, after: Block): Edit => ({ name, type: "jobs", before: { name: "n", ...before }, after: { name: "n", ...after } });
    const cluster = (settings: Block) => ({ job_clusters: [{ job_cluster_key: "k", new_cluster: { spark_version: "15", ...settings } }] });
    const schedule = (settings: Block) => ({ schedule: { quartz_cron_expression: "0 0 1 * * ?", timezone_id: "UTC", ...settings } });
    const paused = job("a schedule paused", schedule({}), schedule({ pause_status: "PAUSED" }));
    const git = { git_source: { git_url: "https://example.com/x", git_provider: "gitHub", git_branch: "main" } };
    const notebook = (settings: Block) => ({ tasks: [{ task_key: "t", notebook_task: { notebook_path: "/n", ...settings } }] });
    const served = (list: "served_models" | "served_entities", ...items: Block[]): Block => ({ name: "n", config: { [list]: items } });
    const serving = (name: string, before: Block, after: Block): Edit => ({ name, type: "model_serving_endpoints", before, after });
    const model = { name: "x", model_name: "c.s.m", model_version: "1" };
    const entity = { name: "x", entity_name: "c.s.m", entity_version: "1" };
    const size = { workload_size: "Small", scale_to_zero_enabled: false, environment_vars: { A: "b" }, min_provisioned_throughput: 0 };
    expect(
      await disagreements([
        job("another value", {}, { max_concurrent_runs: 5 }),
        job("a queue switched off", {}, { queue: { enabled: false } }),
        job("an empty queue", {}, { queue: {} }),
        job("a queue switched on again", { queue: { enabled: false } }, { queue: { enabled: true } }),
        job("a new schedule with its default", {}, schedule({ pause_status: "UNPAUSED" })),
        job("a schedule on, from paused", schedule({ pause_status: "PAUSED" }), schedule({ pause_status: "UNPAUSED" })),
        job("no workers instead of autoscaling", cluster({ autoscale: { min_workers: 1, max_workers: 2 } }), cluster({ num_workers: 0 })),
        job("no workers beside autoscaling", cluster({ autoscale: { min_workers: 1, max_workers: 2 } }), cluster({ autoscale: { min_workers: 1, max_workers: 2 }, num_workers: 0 })),
        job("no workers written down", cluster({}), cluster({ num_workers: 0 })),
        job("clients of a cluster, one of two", cluster({ workload_type: { clients: {} } }), cluster({ workload_type: { clients: { jobs: true } } })),
        job("clients of a cluster, with the block", cluster({}), cluster({ workload_type: { clients: { jobs: true, notebooks: true } } })),
        job("code from Git, and the job's Git source", notebook({}), { ...git, ...notebook({ source: "GIT" }) }),
        job("code from Git without a Git source", notebook({}), notebook({ source: "GIT" })),
        job("code from the workspace", { ...git, ...notebook({}) }, { ...git, ...notebook({ source: "WORKSPACE" }) }),
        { name: "a cluster that never stops", type: "clusters", before: { cluster_name: "n" }, after: { cluster_name: "n", autotermination_minutes: 0 } },
        { name: "a cluster without workers", type: "clusters", before: { cluster_name: "n" }, after: { cluster_name: "n", num_workers: 0 } },
        { name: "an external volume", type: "volumes", before: { ...NEEDED.volumes }, after: { ...NEEDED.volumes, volume_type: "EXTERNAL" } },
        serving("the new names", served("served_models", { ...model, ...size }), served("served_entities", { ...entity, ...size })),
        serving("the new names for two", served("served_models", model, { ...model, name: "y" }), served("served_entities", entity, { ...entity, name: "y" })),
        serving("the new names, nothing named", served("served_models", { model_name: "c.s.m", model_version: "1" }), served("served_entities", { entity_name: "c.s.m", entity_version: "1" })),
        serving("the new names and a new version", served("served_models", model), served("served_entities", { ...entity, entity_version: "2" })),
        serving("the new names and burst scaling off", served("served_models", { ...model, burst_scaling_enabled: false }), served("served_entities", { ...entity, burst_scaling_enabled: false })),
        serving("the new names and burst scaling on", served("served_models", { ...model, burst_scaling_enabled: true }), served("served_entities", { ...entity, burst_scaling_enabled: true })),
        serving("the new names, burst scaling left out", served("served_models", { ...model, burst_scaling_enabled: true }), served("served_entities", entity)),
        serving("a new version under the old names", served("served_models", model), served("served_models", { ...model, model_version: "2" })),
        serving("the old names, taken out", { name: "n" }, served("served_models", model)),
      ]),
    ).toEqual([]);
    // What a preset itself gives still shows when it is written down.
    expect((await disagreements([paused])).sort()).toEqual(
      ["development", "paused"].flatMap((target) => ["taken out", "written down"].map((how) => `a schedule paused, ${how}, ${target}: only we say something changes`)).sort(),
    );
  }, 60_000);

  test("the unit tests' stand-in for a signed-out CLI gives what the CLI gives", async () => {
    const samples: Record<string, string>[] = [
      { "databricks.yml": "bundle: { name: t }\nresources: { jobs: { a: { name: one, schedule: , tags: { x: \"1\" } } } }\n" },
      {
        "databricks.yml": "bundle: { name: t }\ninclude: [sub/*.yml]\nvariables: { x: { default: one }, w: { lookup: { warehouse: w } }, pw: { sensitive: true, default: p } }\ntargets:\n  dev: { default: true, variables: { x: two } }\n  prod: { resources: { jobs: { a: { name: prod, tasks: [{ task_key: t, max_retries: 2 }] } } } }\n",
        "sub/a.yml": "x-d: &d { timeout_seconds: 60 }\nresources: { jobs: { a: { <<: *d, name: \"${var.x}\", tasks: [{ task_key: t, notebook_task: { notebook_path: /n } }], permissions: [{ group_name: g, level: CAN_VIEW }] } } }\n",
        "sub/b.yml": "resources: { schemas: { s: { name: s, catalog_name: c, grants: [{ principal: p, privileges: [SELECT] }] } }, secrets: { k: { name: k, value: hunter }, none: { name: n } } }\n",
      },
    ];
    for (const files of samples) {
      const root = await writeBundle(files);
      const read = await validateBundleWithDependencies(root, undefined, { execFileAsync, resolveDatabricksCli: async () => ({ ok: true, candidate: databricksCli, versionOutput: undefined }), tempDir: folder });
      if (!read.ok) throw new Error(JSON.stringify(read.error));
      const parts = ({ resources, variables, targets, include }: ParsedBundleConfig) => ({ resources, variables, targets, include });
      expect(parts(signedOutConfigIn(root))).toEqual(parts(read.data));
    }
  });

  test("every setting the CLI reads as a path is known, and no other", async () => {
    const texts = schema.types().flatMap((type) => schema.settings(type)).filter((setting) => setting.kind === "string" && !setting.values && !WORKSPACE_FOLDERS.has(nameOf(setting)));
    const wrong: string[] = [];
    const readAsPath = async (batch: SchemaSetting[]): Promise<boolean[] | undefined> => {
      const type = batch[0]!.type;
      const resources = Object.fromEntries(batch.map((setting, index) => [`r${index}`, complete(type, schema.resourceWith(setting, { value: "./one" }), true)]));
      const root = await writeBundle({
        "databricks.yml": JSON.stringify({ bundle: { name: "t" }, include: ["sub/*.yml"], variables: { pw: {} }, targets: { dev: {} } }),
        "sub/resources.yml": JSON.stringify({ resources: { [type]: resources } }),
        "sub/one.lvdash.json": "{}",
      });
      const { config, error } = await askCli(root, "dev");
      if (batch.length === 1 && error && /sub[\\/]+one\b/.test(error)) return [true];
      if (error || !config) return batch.length === 1 ? [false] : undefined;
      const resolved = (config.resources as Bundle["resources"])?.[type];
      return batch.map((_, index) => !JSON.stringify(resolved?.[`r${index}`]).includes('"./one"'));
    };
    const check = (setting: SchemaSetting, isPath: boolean) => {
      if (isPath !== (pathKind(setting.type, setting.path.join(".")) !== undefined)) wrong.push(`${nameOf(setting)}: ${isPath ? "a path" : "only text"} for the CLI`);
    };
    const batches = inBatches(texts, 40);
    const alone: SchemaSetting[] = [];
    (await inParallel(batches, readAsPath, 5)).forEach((answers, index) => {
      if (answers) batches[index]!.forEach((setting, nth) => check(setting, answers[nth]!));
      else alone.push(...batches[index]!);
    });
    (await inParallel(alone, (setting) => readAsPath([setting]), 8)).forEach((answers, index) => check(alone[index]!, answers![0]!));
    expect(wrong).toEqual([]);
  }, 300_000);
});

describeDiff("what the bundle diff joins by a name in plain text (#1142)", () => {
  test("is what the CLI links to the bundle's own catalogs, schemas and volumes when it deploys", async () => {
    const { byCli, byUs } = await plainNames();
    expect(byCli.length).toBeGreaterThan(20);
    expect(byCli.filter((link) => !byUs.includes(link))).toEqual([]);
    // Older releases link fewer names.
    if (cliIsAtLeast(1, 33, 0)) expect(byUs.filter((link) => !byCli.includes(link))).toEqual([]);
  }, 300_000);
});
