import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESTRICTED_EXECUTION_VARIABLE } from "../../databricksCli/restrictedExecution.js";
import { BundleSchema, databricksCli, inParallel, valuePairs, type SchemaSetting } from "./bundleSchemaSettings.js";
import { isDelete, type Body, type DeployedWorkspace } from "./deployedWorkspace.js";

/**
 * Asks the CLI itself what the next deploy does when a setting is changed, added or removed
 * (#1137): `bundle plan`, against a pretend workspace where the old version is deployed.
 */

export type SettingEdit = "changed" | "added" | "removed";
export type DeployAnswer = "updates" | "recreates" | "nothing" | "refused" | "own request" | "not tested";

interface Case {
  type: string;
  /** What is deployed, and what the bundle says now. */
  deployed: Body;
  now: Body;
}
/** The resources of a bundle, by type and key. */
export type Resources = Record<string, Record<string, Body>>;
interface PlanEntry {
  action?: string;
  depends_on?: { node: string }[];
  new_state?: { value?: Body };
  changes?: Record<string, { action?: string; reason?: string; old?: unknown; new?: unknown; remote?: unknown }>;
}
type Plan = Record<string, PlanEntry>;
/** Without a key, its place in the list is the key: `r0`. */
interface NamedBody {
  type: string;
  key?: string;
  body: Body;
}
/** The plan for one resource, and for its permissions and grants, which the CLI deploys apart from it. */
export interface Planned {
  resource: PlanEntry | undefined;
  parts: Record<string, PlanEntry>;
}

/** The first bytes of a picture, which is all the CLI looks at. */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
/** Two apps can't share a folder, so each gets one inside this. */
const APP_CODE = "./src";

/** Settings without which the CLI doesn't plan a type at all. */
const NEEDED: Readonly<Record<string, Body>> = {
  apps: { name: "n", source_code_path: APP_CODE },
  catalogs: { name: "n" },
  dashboards: { display_name: "d", file_path: "./one.lvdash.json", warehouse_id: "w" },
  database_instances: { name: "n" },
  experiments: { name: "/Users/x/n" },
  external_locations: { name: "n", url: "s3://x", credential_name: "c" },
  genie_spaces: { title: "g", file_path: "./one.lvdash.json", warehouse_id: "w" },
  jobs: { name: "n" },
  model_serving_endpoints: { name: "n" },
  models: { name: "n" },
  pipelines: { name: "n" },
  postgres_data_apis: { parent: "projects/p/branches/b/databases/d", db_schemas: ["public"] },
  registered_models: { name: "n", catalog_name: "c", schema_name: "s" },
  schemas: { name: "n", catalog_name: "c" },
  secret_scopes: { name: "n" },
  secrets: { value: "${var.pw}", catalog_name: "c", schema_name: "s", name: "n" },
  sql_warehouses: { name: "n" },
  vector_search_endpoints: { name: "n" },
  vector_search_indexes: { name: "n" },
  volumes: { name: "n", catalog_name: "c", schema_name: "s", volume_type: "MANAGED" },
  zero_ops_agents: { run_as: { user_name: "u@example.com" }, zero_ops_agent_id: "z", automatic_maintenance: { mode: "DISABLED" } },
};

const isBody = (value: unknown): value is Body => typeof value === "object" && value !== null && !Array.isArray(value);
const COMPUTE = ["existing_cluster_id", "new_cluster", "job_cluster_key", "environment_key"];

/** The resource with what the CLI asks for beside the setting being tried, which itself is never filled in. */
function complete({ type, path: [tried, ...inside] }: Pick<SchemaSetting, "type" | "path">, settings: Body): Body {
  const body = structuredClone(settings);
  const fill = (block: unknown): void => {
    if (Array.isArray(block)) return block.forEach(fill);
    if (!isBody(block)) return;
    for (const [name, value] of Object.entries(block)) {
      const items = Array.isArray(value) ? value.filter(isBody) : [];
      for (const item of items) {
        if (name === "permissions") {
          item.level ??= type === "secret_scopes" ? "MANAGE" : "CAN_MANAGE";
          if (!["group_name", "user_name", "service_principal_name"].some((who) => who in item)) item.group_name = "g";
        }
        if (name === "grants") {
          item.principal ??= "g";
          item.privileges ??= ["ALL_PRIVILEGES"];
        }
        if ((name === "env" || name === "env_vars") && !("value" in item) && !("value_from" in item)) item.value = "x";
        if (name === "env" || name === "env_vars") item.name ??= "E";
      }
      fill(value);
    }
    if ("driver_instance_pool_id" in block) block.instance_pool_id ??= "p";
  };
  fill(body);
  if (type === "jobs") {
    for (const task of Array.isArray(body.tasks) ? body.tasks.filter(isBody) : []) {
      const inside = isBody(task.for_each_task) && isBody(task.for_each_task.task) ? [task.for_each_task.task] : [];
      for (const one of [task, ...inside]) if (!COMPUTE.some((name) => name in one)) one.existing_cluster_id = "c";
    }
  }
  const needed = { ...NEEDED[type] };
  if (inside.length === 0) delete needed[tried!];
  if ("serialized_dashboard" in body || "serialized_space" in body) delete needed.file_path;
  if ("git_source" in body) delete needed.source_code_path;
  return { ...needed, ...body };
}

export interface LeavingAnswer {
  answer: "deletes" | "changes" | "nothing" | "not tested";
  /** Whether the CLI stops and asks first. */
  asks?: boolean;
  writes?: string[];
  error?: string;
}

export class CliPlanner {
  private made = 0;
  constructor(
    private readonly folder: string,
    private readonly workspace: DeployedWorkspace,
    private readonly cliVersion: string,
  ) {}

  /**
   * What the CLI plans for each case, or the error where it stops. The old version's record is the
   * one the CLI itself would write: what it plans for a first deploy.
   */
  async plan(cases: readonly Case[]): Promise<{ planned: Planned[] } | { error: string }> {
    const first = await this.run(cases.map(({ type, deployed }) => ({ type, body: deployed })), {});
    if ("error" in first) return first;
    const state: Record<string, unknown> = {};
    // Permissions and grants have a record of their own, left out here: each is a request of its own.
    for (const [name, { new_state: made }] of Object.entries(first.plan)) {
      const [, type, , part] = name.split(".");
      const settings = made?.value ?? {};
      if (!part) state[name] = { __id__: this.workspace.add(type!, settings), state: settings };
    }
    const next = await this.run(cases.map(({ type, now }) => ({ type, body: now })), state);
    if ("error" in next) return next;
    return {
      planned: cases.map(({ type }, index) => {
        const name = `resources.${type}.r${index}`;
        return { resource: next.plan[name], parts: Object.fromEntries(["permissions", "grants"].flatMap((part) => (next.plan[`${name}.${part}`] ? [[part, next.plan[`${name}.${part}`]!]] : []))) };
      }),
    };
  }

  /** The resources of a whole bundle, which can refer to each other, that the next deploy creates again. */
  async recreated(deployed: Resources, now: Resources): Promise<string[]> {
    const listOf = (resources: Resources) => Object.entries(resources).flatMap(([type, group]) => Object.entries(group).map(([key, body]) => ({ type, key, body })));
    const first = await this.run(listOf(deployed), {});
    if ("error" in first) throw new Error(first.error);
    const ids = new Map<string, string>();
    const state: Record<string, unknown> = {};
    const add = (name: string): void => {
      if (name in state) return;
      const { depends_on: needs = [], new_state: made } = first.plan[name]!;
      for (const { node } of needs) add(node);
      // The CLI's record has the ID itself where the bundle refers to one.
      const settings = JSON.parse(JSON.stringify(made?.value ?? {}).replace(/\$\{(resources\.\w+\.\w+)\.id\}/g, (match, node: string) => ids.get(node) ?? match)) as Body;
      ids.set(name, this.workspace.add(name.split(".")[1]!, settings));
      state[name] = { __id__: ids.get(name), state: settings };
    };
    for (const name of Object.keys(first.plan)) add(name);
    const next = await this.run(listOf(now), state);
    if ("error" in next) throw new Error(next.error);
    return Object.entries(next.plan).flatMap(([name, { action }]) => (action === "recreate" ? [name.replace("resources.", "")] : [])).sort();
  }

  /** What a deploy does with a resource of this type that is no longer in the bundle. */
  async leaving(type: string): Promise<LeavingAnswer> {
    const first = await this.run([{ type, body: complete({ type, path: [] }, {}) }], {});
    if ("error" in first) return { answer: "not tested", error: first.error };
    const settings = first.plan[`resources.${type}.r0`]?.new_state?.value ?? {};
    const id = this.workspace.add(type, settings);
    const root = await this.writeBundle(`leaving-${type.replaceAll("_", "-")}`, [], { [`resources.${type}.r0`]: { __id__: id, state: settings } });
    const asked = await this.askCli(root, ["bundle", "deploy"]);
    const asks = /requires destructive actions/.test(asked.stderr);
    if (!asks && asked.failed) return { answer: "not tested", error: asked.stderr };
    const deployed = asks ? await this.askCli(root, ["bundle", "deploy", "--auto-approve"]) : asked;
    await rm(root, { recursive: true, force: true });
    if (deployed.failed) return { answer: "not tested", error: deployed.stderr };
    const writes = this.workspace.writesTo(id);
    const isDeleted = writes.some((request) => isDelete(...(request.split(" ") as [string, string])));
    return { answer: isDeleted ? "deletes" : writes.length > 0 ? "changes" : "nothing", asks, writes };
  }

  private async run(resources: NamedBody[], state: Record<string, unknown>): Promise<{ plan: Plan } | { error: string }> {
    const root = await this.writeBundle("facts", resources, state);
    const { failed, stdout, stderr } = await this.askCli(root, ["bundle", "plan", "-o", "json"]);
    await rm(root, { recursive: true, force: true });
    if (failed) return { error: /^Error: .*$/m.exec(stderr)?.[0] ?? stderr };
    return { plan: (JSON.parse(stdout) as { plan?: Plan }).plan ?? {} };
  }

  /** A bundle with these resources, and the CLI's record of what is deployed. */
  private async writeBundle(name: string, resources: NamedBody[], state: Record<string, unknown>): Promise<string> {
    const root = path.join(this.folder, String(this.made++));
    const record = path.join(root, ".databricks", "bundle", "dev");
    await mkdir(record, { recursive: true });
    await Promise.all(["one", "two", ...resources.map((_, index) => `${APP_CODE}/r${index}`)].map((name) => mkdir(path.join(root, name), { recursive: true })));
    const byType: Record<string, Record<string, Body>> = {};
    resources.forEach(({ type, key, body }, index) => ((byType[type] ??= {})[key ?? `r${index}`] = type === "apps" && body.source_code_path === APP_CODE ? { ...body, source_code_path: `${APP_CODE}/r${index}` } : body));
    // For `depends_on`, which has to name a resource of the bundle.
    if (resources.length > 0) byType.jobs = { ...byType.jobs, one: { name: "one" }, two: { name: "two" } };
    const bundle = {
      bundle: { name, engine: "direct" },
      variables: { pw: {}, pw2: {} },
      workspace: { host: this.workspace.host },
      targets: { dev: { default: true } },
      resources: byType,
    };
    await Promise.all([
      writeFile(path.join(root, "databricks.yml"), JSON.stringify(bundle)),
      ...["one", "two"].flatMap((name) => [`${name}.lvdash.json`, `${name}.dbalert.json`, `${name}.png`]).map((name) => writeFile(path.join(root, name), name.endsWith(".png") ? PNG : "{}")),
      writeFile(path.join(record, "resources.json"), JSON.stringify({ state_version: 2, cli_version: this.cliVersion.replace(/^v/, ""), lineage: "11111111-1111-1111-1111-111111111111", serial: 1, state })),
    ]);
    return root;
  }

  /** Runs the CLI against the pretend workspace, and nothing else it could reach. */
  askCli(root: string, command: string[]): Promise<{ failed: boolean; stdout: string; stderr: string }> {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: this.folder,
      USERPROFILE: this.folder,
      SystemRoot: process.env.SystemRoot,
      TMPDIR: this.folder,
      DATABRICKS_CONFIG_FILE: path.join(this.folder, "none.databrickscfg"),
      DATABRICKS_TOKEN: "fake-token",
      // The CLI holds itself to 15 requests a second otherwise.
      DATABRICKS_RATE_LIMIT: "100000",
      [RESTRICTED_EXECUTION_VARIABLE]: "1",
      BUNDLE_VAR_pw: "x",
      BUNDLE_VAR_pw2: "y",
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1",
    };
    return new Promise((resolve) => {
      execFile(databricksCli, command, { cwd: root, env, timeout: 60_000, maxBuffer: 256 * 1024 * 1024 }, (failed, stdout, stderr) => resolve({ failed: failed !== null, stdout, stderr }));
    });
  }
}

const isPlain = (part: string) => part !== "[]" && part !== "{k}";

/** Puts `more` into `body`, list items by position. */
function merged(body: unknown, more: unknown): unknown {
  if (isBody(body) && isBody(more)) return { ...body, ...Object.fromEntries(Object.entries(more).map(([name, value]) => [name, name in body ? merged(body[name], value) : value])) };
  if (Array.isArray(body) && Array.isArray(more) && isBody(body[0]) && more.length > 0) return [merged(body[0], more[0]), ...more.slice(1)];
  return more;
}

const DURATION_NAME = /(duration|delay|threshold|between_triggers|interval|timeout|retention|ttl|freshness_target|offset|window)$/;
const PATH_NAME = /(path|file|whl|jar|egg|requirements|include|destination|directory|source|location)s?$/;

/** The values to try, a pair at a time: text that has to be a path or a resource needs one that exists. */
function pairsFor(setting: SchemaSetting): [unknown, unknown][] {
  const name = setting.path.at(-1)!;
  if (setting.kind === "object") return [[{}, undefined]];
  if (setting.values?.length === 1) return [[setting.values[0], undefined]];
  if (setting.kind !== "string" || setting.values) return valuePairs(setting);
  if (setting.path.at(-3) === "depends_on" && name === "resource") return [["jobs.one", "jobs.two"]];
  if (setting.type === "secrets" && name === "value") return [["${var.pw}", "${var.pw2}"]];
  if (name === "source_code_path") return [["./one", "./two"]];
  if (name === "thumbnail_path") return [["./one.png", "./two.png"]];
  if (name === "file_path") return [["./one.lvdash.json", "./two.lvdash.json"], ["./one.dbalert.json", "./two.dbalert.json"]];
  const path: [unknown, unknown] = ["/Workspace/one", "/Workspace/two"];
  const [text, time, duration] = valuePairs(setting) as [[unknown, unknown], [unknown, unknown], [unknown, unknown]];
  const last = setting.path.findLast(isPlain)!;
  if (PATH_NAME.test(last)) return [path, text, time, duration];
  return DURATION_NAME.test(last) ? [duration, text, time, path] : [text, time, duration, path];
}

const startsWith = (path: readonly string[], start: readonly string[]) => start.every((part, index) => path[index] === part);

/**
 * Bodies in which another setting stays, so that the blocks around `path` do too: one from the
 * innermost block that has another, a few to choose from, as some settings exclude each other.
 */
function staying(schema: BundleSchema, all: readonly SchemaSetting[], path: readonly string[]): Body[] {
  for (let depth = path.length - 1; depth >= 0; depth--) {
    if (!isPlain(path[depth]!)) continue;
    const near = all.filter((other) => startsWith(other.path, path.slice(0, depth)) && other.path[depth] !== path[depth] && other.path.slice(depth).every(isPlain) && valuePairs(other).length > 0 && other.path[0] !== "lifecycle");
    if (near.length === 0) continue;
    return near.sort((a, b) => a.path.length - b.path.length).slice(0, 3).map((other) => schema.resourceWith(other, { value: pairsFor(other)[0]![0] }));
  }
  return [];
}

/** The settings, or for a block all of it, by what the next deploy does. */
export interface Fact {
  type: string;
  path: string[];
  answers: Partial<Record<SettingEdit, DeployAnswer>>;
  errors: string[];
  /** Whether the CLI took it in one of the tries. If not, it is the values that are wrong, for all we know. */
  isAccepted?: boolean;
}

function answerOf({ resource, parts }: Planned): DeployAnswer {
  const changes = Object.values(resource?.changes ?? {}).filter(({ old, new: now }) => JSON.stringify(old) !== JSON.stringify(now));
  if (changes.some(({ action }) => action === "recreate")) return "recreates";
  if (changes.some(({ action }) => action === "update")) return "updates";
  // The pretend workspace doesn't answer with this setting, so the CLI takes the change for done.
  if (changes.some(({ reason }) => reason === "remote_already_set")) return "not tested";
  return Object.keys(parts).length > 0 ? "own request" : "nothing";
}

/** Plans many cases at once, and splits them where the CLI stops, until each has an answer of its own. */
async function answers(planner: CliPlanner, cases: readonly Case[]): Promise<{ answer: DeployAnswer; error?: string }[]> {
  const result = await planner.plan(cases);
  if ("planned" in result) return result.planned.map((one) => ({ answer: answerOf(one) }));
  if (cases.length === 1) return [{ answer: "refused", error: result.error }];
  const half = Math.ceil(cases.length / 2);
  return [...(await answers(planner, cases.slice(0, half))), ...(await answers(planner, cases.slice(half)))];
}

interface Tried {
  fact: Fact;
  how: SettingEdit | "same";
  deployed: Body;
  now: Body;
}

async function ask(planner: CliPlanner, tried: readonly Tried[], atOnce: number): Promise<void> {
  const batches: Tried[][] = [];
  for (let start = 0; start < tried.length; start += 100) batches.push(tried.slice(start, start + 100));
  await inParallel(batches, async (batch) => {
    const found = await answers(planner, batch.map(({ fact, deployed, now }) => ({ type: fact.type, deployed: complete(fact, deployed), now: complete(fact, now) })));
    batch.forEach(({ fact, how }, index) => {
      const { answer, error } = found[index]!;
      // Adding a value the CLI fills in anyway does nothing, so the other value counts.
      if (how === "same" && !error) fact.isAccepted = true;
      if (how !== "same") fact.answers[how] = ORDER[Math.max(ORDER.indexOf(answer), ORDER.indexOf(fact.answers[how] ?? "refused"))]!;
      else if (answer === "updates" || answer === "recreates") fact.errors.push(`${answer} when nothing changed`);
      if (error) fact.errors.push(`${how}: ${error}`);
    });
  }, atOnce);
}

/** From no answer to the one that costs the most. */
const ORDER: readonly DeployAnswer[] = ["refused", "not tested", "nothing", "own request", "updates", "recreates"];
/** The body to try in this round. Without anything that stays only when the CLI took none of them. */
function bodyFor(near: readonly Body[], round: number, isAccepted: boolean | undefined): Body {
  return near[Math.min(round, isAccepted ? near.length - 1 : near.length)] ?? {};
}
const isOpen = ({ answers: found }: Fact) => Object.values(found).every((answer) => ORDER.indexOf(answer) <= ORDER.indexOf("nothing"));

/** The CLI took none of the values, so nothing is known about the setting itself. */
function dropGuesses(fact: Fact): void {
  if (!fact.isAccepted) fact.answers = Object.fromEntries(Object.keys(fact.answers).map((how) => [how, "not tested"]));
}

/** What the CLI does when a setting is changed, added or removed and what is around it stays. */
export async function settingFacts(schema: BundleSchema, planner: CliPlanner, types: readonly string[], atOnce = 4): Promise<Fact[]> {
  const tries = types.flatMap((type) => {
    const all = schema.settings(type);
    return all.map((setting) => ({ setting, near: staying(schema, all, setting.path), fact: { type, path: setting.path, answers: {}, errors: [] } as Fact }));
  });
  for (let round = 0; round < 4; round++) {
    const tried = tries.filter(({ fact }) => round === 0 || isOpen(fact)).flatMap(({ setting, near, fact }): Tried[] => {
      const pairs = pairsFor(setting);
      if (round >= Math.max(pairs.length, near.length + 1)) return [];
      const [first, second] = pairs[Math.min(round, pairs.length - 1)] ?? [];
      const keep = bodyFor(near, round, fact.isAccepted);
      const having = (value: unknown) => merged(keep, schema.resourceWith(setting, { value })) as Body;
      const one = having(first);
      return [
        { fact, how: "same", deployed: one, now: one },
        ...(second === undefined ? [one] : [one, having(second)]).flatMap((body) => [
          { fact, how: "added" as const, deployed: keep, now: body },
          { fact, how: "removed" as const, deployed: body, now: keep },
        ]),
        ...(second === undefined ? [] : [{ fact, how: "changed" as const, deployed: one, now: having(second) }]),
      ];
    });
    await ask(planner, tried, atOnce);
  }
  for (const { fact } of tries) dropGuesses(fact);
  return tries.map(({ fact }) => fact);
}

/**
 * What the CLI does when a whole block comes or goes. Asked with a setting in it that doesn't
 * recreate the resource and, where there is one, with a setting that does.
 */
export async function blockFacts(schema: BundleSchema, planner: CliPlanner, settings: readonly Fact[], atOnce = 4): Promise<{ plain: Fact[]; recreating: Fact[] }> {
  const made: Record<"plain" | "recreating", { fact: Fact; inside: SchemaSetting; near: Body[] }[]> = { plain: [], recreating: [] };
  for (const type of new Set(settings.map((fact) => fact.type))) {
    const all = schema.settings(type);
    const answersOf = new Map(settings.filter((fact) => fact.type === type).map((fact) => [fact.path.join("."), fact.answers]));
    const blocks = new Map(all.flatMap(({ path }) => path.slice(0, -1).map((_, index) => path.slice(0, index + 1))).map((path) => [path.join("."), path]));
    // A list comes and goes by its items.
    for (const name of blocks.keys()) if (name.endsWith(".{k}") || blocks.has(`${name}.[]`)) blocks.delete(name);
    for (const path of blocks.values()) {
      const inside = all.filter((setting) => setting.path.length > path.length && startsWith(setting.path, path)).sort((a, b) => a.path.length - b.path.length);
      const near = staying(schema, all, path);
      const pick = (kind: "plain" | "recreating", isRight: (found: Fact["answers"]) => boolean) => {
        const setting = inside.find((one) => isRight(answersOf.get(one.path.join("."))!));
        if (setting) made[kind].push({ fact: { type, path, answers: {}, errors: [] }, inside: setting, near });
      };
      pick("plain", ({ added, removed }) => added === "updates" && removed === "updates");
      pick("recreating", ({ added, removed }) => added === "recreates" && removed === "recreates");
    }
  }
  const all = [...made.plain, ...made.recreating];
  for (let round = 0; round < 3; round++) {
    const tried = all.filter(({ fact }) => round === 0 || isOpen(fact)).flatMap(({ fact, inside, near }): Tried[] => {
      const pairs = pairsFor(inside);
      if (round >= Math.max(pairs.length, near.length + 1)) return [];
      const keep = bodyFor(near, round, fact.isAccepted);
      const having = merged(keep, schema.resourceWith(inside, { value: pairs[Math.min(round, pairs.length - 1)]![0] })) as Body;
      return [
        { fact, how: "same", deployed: having, now: having },
        { fact, how: "added", deployed: keep, now: having },
        { fact, how: "removed", deployed: having, now: keep },
      ];
    });
    await ask(planner, tried, atOnce);
  }
  for (const { fact } of all) dropGuesses(fact);
  return { plain: made.plain.map(({ fact }) => fact), recreating: made.recreating.map(({ fact }) => fact) };
}

/** The blocks with an answer of their own: not what the settings in them do. */
export function ownBlocks({ plain, recreating }: Awaited<ReturnType<typeof blockFacts>>): Fact[] {
  const own = [
    ...plain.filter(({ answers: found }) => Object.values(found).includes("recreates")),
    ...recreating.filter(({ answers: found }) => Object.values(found).some((answer) => answer !== "recreates")),
  ];
  return [...new Map(own.map((fact) => [`${fact.type}.${fact.path.join(".")}`, fact])).values()];
}

const LEAVING: Record<LeavingAnswer["answer"], string> = {
  deletes: "deletes it",
  changes: "keeps it, and changes it",
  nothing: "keeps it",
  "not tested": "not tested",
};

const answersText = ({ answers: found }: Fact): string => {
  const each = (["changed", "added", "removed"] as const).flatMap((how) => (found[how] ? [[how, found[how]] as const] : []));
  const isOne = each.length === 3 && each.every(([, answer]) => answer === each[0]![1]);
  return isOne ? each[0]![1] : each.map(([how, answer]) => `${how}: ${answer}`).join(", ");
};

/** The record: one line for each fact, in the order of their names. */
export function factLines(leaving: Readonly<Record<string, LeavingAnswer>>, settings: readonly Fact[], blocks: readonly Fact[]): string[] {
  const nameOf = ({ type, path }: Fact) => `${type}.${path.join(".")}`;
  return [
    ...Object.entries(leaving).map(([type, { answer, asks }]) => `type ${type} | ${LEAVING[answer]}${asks ? ", asks first" : ""}`),
    ...blocks.map((fact) => `block ${nameOf(fact)} | ${answersText(fact)}`),
    ...settings.map((fact) => `setting ${nameOf(fact)} | ${answersText(fact)}`),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** What adding or removing an empty text does. */
export async function emptyTextFacts(schema: BundleSchema, planner: CliPlanner, settings: readonly SchemaSetting[]): Promise<Fact[]> {
  const tried = settings.flatMap((setting): Tried[] => {
    const keep = staying(schema, schema.settings(setting.type), setting.path)[0] ?? {};
    const having = merged(keep, schema.resourceWith(setting, { value: "" })) as Body;
    const fact: Fact = { type: setting.type, path: setting.path, answers: {}, errors: [] };
    return [{ fact, how: "added", deployed: keep, now: having }, { fact, how: "removed", deployed: having, now: keep }];
  });
  await ask(planner, tried, 4);
  return [...new Set(tried.map(({ fact }) => fact))];
}
