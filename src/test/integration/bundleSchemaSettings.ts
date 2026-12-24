import { execFile } from "node:child_process";
import { promisify } from "node:util";

/**
 * Every setting of every resource type, read from the CLI's own bundle schema, so a type or setting
 * a later CLI adds is tested without new code. Lists get one item, blocks with free names one name,
 * and a type may repeat once inside itself (a `for_each_task`'s task).
 */

export const databricksCli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";

interface SchemaNode {
  $ref?: string;
  oneOf?: SchemaNode[];
  anyOf?: SchemaNode[];
  type?: string;
  enum?: unknown[];
  properties?: Record<string, SchemaNode>;
  additionalProperties?: SchemaNode | boolean;
  items?: SchemaNode;
  $defs?: Record<string, unknown>;
}

export interface SchemaSetting {
  type: string;
  /** Names, with `[]` for a list item and `{k}` for a free name. */
  path: string[];
  /** The schema's own word for text, numbers and so on, `time`, `object` for a block that has no settings, or `any`. */
  kind: string;
  values: unknown[] | undefined;
  /** Databricks' names for the blocks it is in, the outermost first, such as `jobs.CronSchedule`. */
  blocks: string[];
}

export const NAME_FIELDS = ["task_key", "job_cluster_key", "environment_key", "label", "name", "principal", "feature_name", "key"];

export class BundleSchema {
  private constructor(private readonly root: SchemaNode) {}

  static async read(): Promise<BundleSchema> {
    const { stdout } = await promisify(execFile)(databricksCli, ["bundle", "schema"], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    return new BundleSchema(JSON.parse(stdout) as SchemaNode);
  }

  private resolve(node: SchemaNode): { node: SchemaNode; ref?: string } {
    let ref: string | undefined;
    let current = node;
    for (let hops = 0; hops < 30; hops++) {
      if (current.$ref) {
        ref = current.$ref;
        let found: unknown = this.root;
        for (const part of ref.replace(/^#\//, "").split("/")) found = (found as Record<string, unknown>)[part.replaceAll("~1", "/")];
        current = found as SchemaNode;
      } else if (current.oneOf ?? current.anyOf) current = (current.oneOf ?? current.anyOf)![0]!;
      else break;
    }
    return { node: current, ...(ref ? { ref } : {}) };
  }

  /** The names of the bundle's top-level sections. */
  sections(): string[] {
    return Object.keys(this.root.properties ?? {});
  }

  types(): string[] {
    return Object.keys(this.resolve(this.root.properties!.resources!).node.properties!);
  }

  private body(type: string): SchemaNode {
    return this.resolve(this.resolve(this.root.properties!.resources!).node.properties![type]!).node.additionalProperties as SchemaNode;
  }

  settings(type: string): SchemaSetting[] {
    return this.settingsIn(this.body(type), type);
  }

  /** Every setting of the bundle itself: at its top level, or inside a target. */
  bundleSettings(where: "top" | "target"): SchemaSetting[] {
    return this.settingsIn(this.bundleBody(where), where).filter(({ path: [section] }) => !["resources", "targets", "environments"].includes(section!));
  }

  private bundleBody(where: "top" | "target"): SchemaNode {
    if (where === "top") return { type: "object", properties: this.root.properties! };
    return this.resolve(this.root.properties!.targets!).node.additionalProperties as SchemaNode;
  }

  /** The bundle, or a target of it, with only this setting. */
  bundleWith(where: "top" | "target", setting: SchemaSetting, value?: { value: unknown }): Record<string, unknown> {
    return this.blockWith(this.bundleBody(where), setting.path, value);
  }

  private settingsIn(body: SchemaNode, type: string): SchemaSetting[] {
    const walk = (start: SchemaNode, path: string[], inside: string[]): SchemaSetting[] => {
      const { node, ref } = this.resolve(start);
      let chain = inside;
      if (ref && !ref.includes("/slice/") && !ref.includes("/map/") && ref.startsWith("#/$defs/github.com/")) {
        if (inside.filter((name) => name === ref).length >= 2) return [];
        chain = [...inside, ref];
      }
      if (node.type === "object" && node.properties) {
        return Object.entries(node.properties).flatMap(([name, child]) => walk(child, [...path, name], chain));
      }
      if (node.type === "object" && typeof node.additionalProperties === "object") return walk(node.additionalProperties, [...path, "{k}"], chain);
      if (node.type === "array") return walk(node.items ?? {}, [...path, "[]"], chain);
      // The schema has a time as a block without settings.
      const blocks = chain.map((name) => name.split("/").at(-1)!);
      return [{ type, path, kind: ref?.endsWith("/time.Time") ? "time" : (node.type ?? "any"), values: node.enum, blocks }];
    };
    return walk(body, [], []);
  }

  /** A resource with only this setting, plus the names its list items need. Without a value, the same block without the setting. */
  resourceWith({ type, path }: SchemaSetting, value?: { value: unknown }): Record<string, unknown> {
    return this.blockWith(this.body(type), path, value);
  }

  private blockWith(body: SchemaNode, path: readonly string[], value: { value: unknown } | undefined): Record<string, unknown> {
    const build = (start: SchemaNode, rest: readonly string[]): unknown => {
      const { node } = this.resolve(start);
      const [part, ...more] = rest;
      if (part === undefined) return value?.value;
      if (part === "[]") {
        const item = build(node.items!, more);
        const fields = this.resolve(node.items!).node.properties ?? {};
        if (more.length === 0) return [item];
        const names = NAME_FIELDS.filter((field) => fields[field] && this.resolve(fields[field]).node.type === "string" && field !== more[0]);
        const named = names.map((field) => [field, this.resolve(fields[field]!).node.enum?.[0] ?? "id"]);
        return [{ ...Object.fromEntries(named), ...(item as Record<string, unknown>) }];
      }
      const name = part === "{k}" ? "k" : part;
      if (!value && more.every((next) => next === "[]")) return {};
      const child = part === "{k}" ? (node.additionalProperties as SchemaNode) : node.properties![part]!;
      return { [name]: build(child, more) };
    };
    return build(body, path) as Record<string, unknown>;
  }
}

/**
 * Values to try for a setting, a pair at a time: the CLI drops a time or duration it can't read. The
 * other way round too, as a value the CLI fills in anyway is no change when it is written down.
 */
export function valuePairs({ kind, values }: SchemaSetting): [unknown, unknown][] {
  if (values) return values.length > 1 ? [[values[0], values[1]], [values[1], values[0]]] : [];
  if (kind === "string") return [["one", "two"], ["2030-01-01T00:00:00Z", "2031-01-01T00:00:00Z"], ["60s", "120s"]];
  if (kind === "integer" || kind === "number") return [[1, 2], [2, 1]];
  if (kind === "boolean") return [[false, true], [true, false]];
  if (kind === "time") return [["2030-01-01T00:00:00Z", "2031-01-01T00:00:00Z"]];
  if (kind === "object") return [];
  return [[{ x: 1 }, { x: 2 }]];
}

/** Runs `work` for every item, a few at a time, keeping their order. */
export async function inParallel<Item, Result>(items: readonly Item[], work: (item: Item, index: number) => Promise<Result>, limit = 8): Promise<Result[]> {
  const results: Result[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!, index);
      }
    }),
  );
  return results;
}
