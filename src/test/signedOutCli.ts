import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { withOverride } from "../bundle/diff/resolvedResources.js";
import type { ParsedBundleConfig } from "../bundle/graph/bundleGraph.js";

/**
 * What the CLI prints for a bundle's files when nobody is signed in, for unit tests of the bundle
 * diff: the files merged, secrets and sensitive variables hidden, and overrides and variables left
 * as written.
 * `bundleDiffTargets.integration.test.ts` checks that the real CLI gives the same.
 */
export function signedOutConfig(texts: readonly string[], include?: readonly string[]): ParsedBundleConfig {
  const [root, ...included] = texts.map((text): unknown => parse(text, { merge: true }) ?? {});
  const config = included.reduce(withOverride, root);
  type Variable = { default?: unknown; sensitive?: boolean };
  type Shape = { resources?: { secrets?: Record<string, { value?: unknown }> }; variables?: Record<string, Variable>; targets?: Record<string, { variables?: Record<string, unknown> } | null> };
  const { resources, variables, targets } = config as Shape;
  for (const secret of Object.values(resources?.secrets ?? {})) secret.value = "[redacted]";
  for (const variable of Object.values(variables ?? {})) if (variable.sensitive && "default" in variable) variable.default = "[redacted]";
  for (const { variables: own = {} } of Object.values(targets ?? {}).filter((target) => target !== null)) {
    for (const [name, value] of Object.entries(own)) if (typeof value !== "object") own[name] = { default: value };
  }
  return JSON.parse(JSON.stringify({ targets: { default: {} }, ...(config as object), ...(include ? { include } : {}) }));
}

/** The same for a folder. Throws for YAML it can't read. */
export function signedOutConfigIn(folder: string): ParsedBundleConfig {
  const read = (file: string) => readFileSync(path.join(folder, file), "utf8");
  const root = read("databricks.yml");
  const { include = [] } = (parse(root) ?? {}) as { include?: string[] };
  const files = include.flatMap((pattern) => globSync(pattern, { cwd: folder }).sort());
  return signedOutConfig([root, ...files.map(read)], include.length > 0 ? files : undefined);
}
