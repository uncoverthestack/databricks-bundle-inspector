import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BundleChange } from "../../bundle/diff/bundleDiff.js";
import { compareVersions, type VersionToCompare } from "../../bundle/diff/compareVersions.js";
import { loadVersion } from "../../bundle/diff/loadVersion.js";
import { RECREATE_SETTINGS } from "../../bundle/diff/recreateSettings.js";
import { BundleSchema, databricksCli, inParallel, valuePairs, type SchemaSetting } from "./bundleSchemaSettings.js";
import { cliIsAtLeast } from "./cliVersion.js";

/**
 * The bundle diff (#102) on every setting of every resource type in the CLI's schema: each one
 * changed, added, removed and left alone, read by the real CLI.
 */
const describeDiff = cliIsAtLeast(1, 20, 0) ? describe : describe.skip;

let folder: string;
let schema: BundleSchema;
let made = 0;

beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "dbi-diff-settings-"));
  schema = await BundleSchema.read();
});
beforeEach(() => void jest.spyOn(console, "debug").mockImplementation(() => {}));
afterAll(() => rm(folder, { recursive: true, force: true }));

type Resources = Record<string, Record<string, unknown>>;

async function read(version: "old" | "new", type: string, resources: Record<string, unknown>): Promise<VersionToCompare | undefined> {
  const root = path.join(folder, String(made++));
  await mkdir(root);
  await writeFile(path.join(root, "databricks.yml"), JSON.stringify({ bundle: { name: "t" }, resources: { [type]: resources } satisfies Resources }));
  const loaded = await loadVersion(version, root, { ok: true, candidate: databricksCli, versionOutput: undefined }, folder);
  return loaded.ok ? loaded.version : undefined;
}

interface Tried {
  setting: SchemaSetting;
  key: string;
  first: Record<string, unknown>;
  second: Record<string, unknown> | undefined;
  without: Record<string, unknown>;
}

/** A driver pool only counts next to a pool for the workers: the CLI removes it otherwise. */
function withPool(block: unknown): unknown {
  if (Array.isArray(block)) return block.map(withPool);
  if (typeof block !== "object" || block === null) return block;
  const out = Object.fromEntries(Object.entries(block).map(([name, value]) => [name, withPool(value)]));
  return "driver_instance_pool_id" in out || Object.keys(out).length === 0 ? { ...out, instance_pool_id: "workers" } : out;
}

/** The settings of one type, each in a resource of its own, compared in every way it can change. */
async function changesOf(type: string, tried: Tried[]): Promise<Map<string, Record<"changed" | "added" | "removed" | "same", BundleChange[]>> | undefined> {
  const all = (pick: (one: Tried) => unknown) => Object.fromEntries(tried.map((one) => [one.key, pick(one)]));
  const [first, again, second, without, firstNow] = await Promise.all([
    read("old", type, all((one) => one.first)),
    read("new", type, all((one) => one.first)),
    read("new", type, all((one) => one.second ?? one.first)),
    read("old", type, all((one) => one.without)),
    read("new", type, all((one) => one.without)),
  ]);
  if (!first || !again || !second || !without || !firstNow) return undefined;
  const compared = {
    same: compareVersions({ old: first, new: again, cliVersion: "v1.33.0" }),
    changed: compareVersions({ old: first, new: second, cliVersion: "v1.33.0" }),
    added: compareVersions({ old: without, new: again, cliVersion: "v1.33.0" }),
    removed: compareVersions({ old: first, new: firstNow, cliVersion: "v1.33.0" }),
  };
  return new Map(
    tried.map(({ key }) => [
      key,
      Object.fromEntries(
        Object.entries(compared).map(([how, { changes }]) => [how, changes.filter(({ resource }) => resource.key === key)]),
      ) as Record<"changed" | "added" | "removed" | "same", BundleChange[]>,
    ]),
  );
}

/** A change's path the way the schema has it. */
const settingOf = ({ path: parts }: BundleChange) => parts.map((part) => (typeof part === "string" ? part : "[]"));
/** A volume without a type is a MANAGED one already, so writing that out is no reason to warn. */
const isDefaultVolumeType = ({ type, path: parts }: SchemaSetting) => type === "volumes" && parts[0] === "volume_type";

function problem(setting: SchemaSetting, found: Record<"changed" | "added" | "removed" | "same", BundleChange[]>): string | undefined {
  const expected = setting.path.map((part) => (part === "{k}" ? "k" : part));
  // A setting that takes any value shows what changed inside it.
  const isAny = setting.kind === "any";
  const onPath = (change: BundleChange) => settingOf(change).every((part, index) => part === expected[index] || (isAny && index >= expected.length));
  const listed = (RECREATE_SETTINGS as Record<string, Record<string, readonly string[]>>)[setting.type]?.[setting.path.join(".")];

  if (found.same.length > 0) return "a change where nothing changed";
  for (const how of ["added", "removed"] as const) {
    const [only, ...others] = found[how];
    // An item whose list has no names for its items (or loses the only one) shows as the item before and after.
    const asItem = found[how].length === 2 && found[how].every(onPath);
    if (!asItem && (!only || others.length > 0 || !onPath(only) || only.change !== how)) return `${how}: ${JSON.stringify(found[how])}`;
    if (!found[how].every(({ location }) => location)) return `${how}: no line to open`;
    const warned = found[how].some(({ warning }) => warning === "mayBeRecreated");
    if (warned !== (listed?.includes(how) ?? false) && !isDefaultVolumeType(setting)) return `${how}: recreate warning ${warned}, on the list ${listed}`;
  }
  if (valuePairs(setting).length === 0) return undefined;
  const { changed } = found;
  const pair = changed.length === 2 && changed.map(({ change }) => change).sort().join() === "added,removed";
  if (!(changed.length === 1 && changed[0]!.change === "changed") && !pair) return `changed: ${JSON.stringify(changed)}`;
  if (!changed.every(onPath)) return `changed: another setting ${JSON.stringify(changed)}`;
  const warned = changed.some(({ warning }) => warning === "mayBeRecreated");
  if (warned !== (listed?.includes("changed") ?? false)) return `changed: recreate warning ${warned}, on the list ${listed}`;
  return undefined;
}

describeDiff(`the bundle diff on every setting in the schema (${databricksCli})`, () => {
  test("one change for each setting changed, added or removed, and none for one left alone", async () => {
    const settings = schema.types().flatMap((type) => schema.settings(type));
    expect(settings.length).toBeGreaterThan(2_000);

    const tryPair = (setting: SchemaSetting, key: string, pair: number): Tried | undefined => {
      const pairs = valuePairs(setting);
      const only = setting.kind === "object" ? {} : setting.values?.[0];
      const [first, second] = pairs[pair] ?? (pair === 0 ? [only, undefined] : []);
      if (first === undefined) return undefined;
      const isDriverPool = setting.type !== "pipelines" && setting.path.at(-1) === "driver_instance_pool_id";
      const resource = (value?: { value: unknown }) => {
        const made = schema.resourceWith(setting, value);
        return isDriverPool ? (withPool(made) as Record<string, unknown>) : made;
      };
      return {
        setting,
        key,
        first: resource({ value: first }),
        second: second === undefined ? undefined : resource({ value: second }),
        without: resource(),
      };
    };

    // Kept until a try works, so a setting with no other values to try stays a failure.
    const failed = new Map<string, string>();
    let open = settings.map((setting, index) => ({ setting, key: `r${index}` }));
    // The first values are tried many settings at once. What fails is tried alone, then with other values.
    for (const [size, pair] of [[60, 0], [1, 0], [1, 1], [1, 2]] as const) {
      const batches: Tried[][] = [];
      for (const { setting, key } of open) {
        const tried = tryPair(setting, key, pair);
        if (!tried) continue;
        const last = batches.at(-1);
        if (last && last.length < size && last[0]!.setting.type === setting.type) last.push(tried);
        else batches.push([tried]);
      }
      await inParallel(batches, async (batch) => {
        const found = await changesOf(batch[0]!.setting.type, batch);
        for (const { setting, key } of batch) {
          const what = found ? problem(setting, found.get(key)!) : "not read";
          if (what) failed.set(key, `${setting.type}.${setting.path.join(".")}: ${what}`);
          else failed.delete(key);
        }
      }, 4);
      open = open.filter(({ key }) => failed.has(key));
    }
    expect([...failed.values()]).toEqual([]);
  }, 180_000);

  test("resource keys of every type: added, removed, renamed, in another order or in capitals", async () => {
    const wrong = await inParallel(schema.types(), async (type) => {
      const body = { lifecycle: { prevent_destroy: false } };
      const [before, after] = await Promise.all([
        read("old", type, { stays: body, goes: body, renamed: body, capitals: body, last: body }),
        read("new", type, { last: body, Capitals: body, renamed_now: body, stays: body, comes: body }),
      ]);
      if (!before || !after) return [`${type}: not read`];
      const { changes } = compareVersions({ old: before, new: after });
      const found = changes.map(({ change, resource, path: parts, warning }) => `${change} ${resource.key}${parts.length > 0 ? " setting" : ""}${warning ? ` ${warning}` : ""}`).sort();
      // The CLI deletes nothing for these two (#102).
      const deleted = ["job_runs", "postgres_snapshot_schedules"].includes(type) ? "" : " mayBeDeleted";
      const expected = ["Capitals", "comes", "renamed_now"].map((key) => `added ${key}`).concat(["capitals", "goes", "renamed"].map((key) => `removed ${key}${deleted}`)).sort();
      return JSON.stringify(found) === JSON.stringify(expected) ? [] : [`${type}: ${found.join(", ")}`];
    }, 4);
    expect(wrong.flat()).toEqual([]);
  }, 60_000);

  test("a misspelled setting, or a number or yes/no setting with a word, is listed when the CLI leaves it out", async () => {
    const settings = schema.types().flatMap((type) => schema.settings(type)).filter(({ path: parts }) => !["[]", "{k}"].includes(parts.at(-1)!));
    const wrongKind = settings.filter(({ kind }) => ["integer", "number", "boolean"].includes(kind));
    const misspelled = (setting: SchemaSetting) => {
      const name = setting.path.at(-1)!;
      const text = JSON.stringify(schema.resourceWith(setting, { value: "MARK" }));
      return JSON.parse(text.replace(`"${name}":"MARK"`, `"${name}_x":"one"`)) as Record<string, unknown>;
    };
    const tries: [string, SchemaSetting[], (setting: SchemaSetting) => Record<string, unknown>][] = [
      ["misspelled", settings, misspelled],
      ["wrong kind", wrongKind, (setting) => schema.resourceWith(setting, { value: "a word" })],
    ];
    const silent: string[] = [];
    let checked = 0;
    for (const [what, list, made] of tries) {
      const batches: SchemaSetting[][] = [];
      for (const setting of list) {
        const last = batches.at(-1);
        if (last && last.length < 60 && last[0]!.type === setting.type) last.push(setting);
        else batches.push([setting]);
      }
      const check = async (batch: SchemaSetting[]): Promise<void> => {
        const type = batch[0]!.type;
        const key = (index: number) => `r${index}x`;
        const now = await read("new", type, Object.fromEntries(batch.map((setting, index) => [key(index), made(setting)])));
        // The CLI stops at some of them, and then nothing is compared.
        if (!now) {
          if (batch.length > 1) for (const setting of batch) await check([setting]);
          else checked++;
          return;
        }
        const before = await read("old", type, Object.fromEntries(batch.map((_, index) => [key(index), {}])));
        const { changes, notAnalyzed } = compareVersions({ old: before!, new: now });
        const lines = new Set(notAnalyzed.map((item) => JSON.stringify(item)));
        checked += batch.length;
        if (batch.length === 1) {
          const kept = JSON.stringify(changes).includes(what === "misspelled" ? '_x"' : '"a word"');
          if (lines.size === 0 && !kept) silent.push(`${what}: ${type}.${batch[0]!.path.join(".")}`);
        } else if (now.warnings.length < batch.length) for (const setting of batch) await check([setting]).then(() => void checked--);
      };
      await inParallel(batches, check, 6);
    }
    expect(silent).toEqual([]);
    expect(checked).toBe(settings.length + wrongKind.length);
  }, 180_000);
});
