import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import { withSecretsHidden } from "./hiddenValues.js";
import { isRecord, resolveResources, type BundleVersion } from "./resolvedResources.js";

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

/**
 * One version of the bundle as the graph reads it, so a view can draw what the comparison compared.
 * Without a target it is the inspector's own structural preview. With one, that target's overrides
 * and variables are filled in by the engine's rules, without signing in. No secret's value is in it.
 */
export function versionToDraw({ config, written }: BundleVersion, target: string | undefined): ParsedBundleConfig {
  const shown = withSecretsHidden(config);
  if (target === undefined) return shown;
  const { resources } = resolveResources({ config: shown, written }, target, "file");
  const drawn = [...resources].map(([type, group]) => [type, Object.fromEntries([...group].map(([key, body]) => [key, asTheCliPrints(body)]))]);
  return { ...shown, resources: Object.fromEntries(drawn) } as ParsedBundleConfig;
}
