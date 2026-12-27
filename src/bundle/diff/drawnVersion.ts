import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import { isRecord, resolveResources, type BundleVersion } from "./resolvedResources.js";
import type { SecretNames } from "./secretNames.js";

/**
 * Settings the graph reads as text. The CLI prints them as text whatever they are written as, but a
 * variable filled in here can hold a number: `default: 1234567890` for a warehouse's ID. The schema
 * test fills every text setting this way and draws it, so a setting missing here fails there.
 */
const READ_AS_TEXT = new Set(["warehouse_id", "existing_cluster_id", "pipeline_id", "quartz_cron_expression", "task_key"]);

function asTheCliPrints(value: unknown, setting = ""): unknown {
  if (READ_AS_TEXT.has(setting) && value !== null && value !== undefined && typeof value !== "string") {
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  if (Array.isArray(value)) return value.map((item) => asTheCliPrints(item));
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, asTheCliPrints(item, key)])) : value;
}

/** The resources as one target deploys them, the way the CLI prints them: its overrides and variables filled in without signing in. */
export function resourcesOnTarget(version: BundleVersion, target: string): Record<string, Record<string, unknown>> {
  const { resources } = resolveResources(version, target, "file");
  return Object.fromEntries([...resources].map(([type, group]) => [type, Object.fromEntries([...group].map(([key, body]) => [key, asTheCliPrints(body)]))]));
}

/**
 * One version of the bundle as the graph reads it, so a view can draw what the comparison compared.
 * Without a target it is the inspector's own structural preview. With one, that target's overrides
 * and variables are filled in by the engine's rules, without signing in. No secret's value is in it:
 * they are hidden last, so a name with one in it is the same here as in the comparison.
 */
export function versionToDraw(version: BundleVersion, target: string | undefined, secrets: SecretNames): ParsedBundleConfig {
  if (target === undefined) return secrets.hideInConfig(version.config);
  return secrets.hideInConfig({ ...version.config, resources: resourcesOnTarget(version, target) } as ParsedBundleConfig);
}
