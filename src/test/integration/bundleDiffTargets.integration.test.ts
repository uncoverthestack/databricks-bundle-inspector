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
import { signedOutConfigIn } from "../signedOutCli.js";
import { startFakeWorkspace, type FakeWorkspace } from "./fakeWorkspace.js";

/**
 * The bundle diff (#102) reads a bundle without signing in, where the CLI neither applies a target's
 * overrides nor fills in variables, and does both itself. Here the CLI does them too, signed in to a
 * pretend workspace, and the two answers must be the same.
 */
const describeDiff = cliIsAtLeast(1, 20, 0) ? describe : describe.skip;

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

const readSignedOut = (version: "old" | "new", root: string) => loadVersion(version, root, { ok: true, candidate: databricksCli, versionOutput: undefined }, folder);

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

/** Whether a line only writes down, or takes out, the value the CLI fills in by itself. */
function isDefault(line: string, before: ParsedBundleConfig, after: ParsedBundleConfig): boolean {
  const [type, key, parts, now] = JSON.parse(line) as [string, string, (string | { key: string; value: string })[], unknown];
  const valueIn = (config: ParsedBundleConfig) => {
    let value: unknown = (config.resources as Bundle["resources"])?.[type]?.[key];
    for (const part of parts) {
      if (typeof part === "string") value = isBlock(value) ? value[part] : undefined;
      else value = Array.isArray(value) ? value.find((item) => isBlock(item) && item[part.key] === part.value) : undefined;
    }
    return JSON.stringify(textOf(value));
  };
  const filledIn = valueIn(before);
  return filledIn !== '"undefined"' && filledIn === valueIn(after) && (now === "gone" || filledIn === JSON.stringify(now));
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
      const extra = own.filter((line) => !cli.includes(line) && !isDefault(line, a.config!, b.config!));
      const place = (line: string) => JSON.stringify((JSON.parse(line) as unknown[]).slice(0, 3));
      const backToDefault = extra.every((line) => line.endsWith('"gone"]')) && missing.map(place).sort().join() === extra.map(place).sort().join();
      return [target, backToDefault ? "same" : JSON.stringify({ onlyCli: missing.slice(0, 3), onlyOurs: extra.slice(0, 3) })];
    }),
  );
  return Object.fromEntries(answers);
}

/** What the CLI insists on before it resolves a bundle. */
const NEEDED: Record<string, Block> = {
  jobs: { name: "n" },
  pipelines: { name: "n" },
  schemas: { name: "n", catalog_name: "c" },
  volumes: { name: "n", catalog_name: "c", schema_name: "s", volume_type: "MANAGED" },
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

  // From the first release that hides sensitive variables.
  (cliIsAtLeast(1, 24, 0) ? test : test.skip)("the unit tests' stand-in for a signed-out CLI gives what the CLI gives", async () => {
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

  // Older releases take a few of these settings as plain text.
  (cliIsAtLeast(1, 26, 0) ? test : test.skip)("every setting the CLI reads as a path is known, and no other", async () => {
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
