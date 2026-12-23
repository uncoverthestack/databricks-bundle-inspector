import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import { withSecretsHidden } from "./hiddenValues.js";
import { resolveResources, type BundleVersion } from "./resolvedResources.js";

/**
 * One version of the bundle as the graph reads it, so a view can draw what the comparison compared.
 * Without a target it is the inspector's own structural preview. With one, that target's overrides
 * and variables are filled in by the engine's rules, without signing in. No secret's value is in it.
 */
export function versionToDraw({ config, written }: BundleVersion, target: string | undefined): ParsedBundleConfig {
  const shown = withSecretsHidden(config);
  if (target === undefined) return shown;
  const { resources } = resolveResources({ config: shown, written }, target, "file");
  return { ...shown, resources: Object.fromEntries([...resources].map(([type, group]) => [type, Object.fromEntries(group)])) } as ParsedBundleConfig;
}
