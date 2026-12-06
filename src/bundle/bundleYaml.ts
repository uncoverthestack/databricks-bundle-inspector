import { parse } from "yaml";

/** Match the CLI's last-key-wins reads. Scale the alias budget with the source,
 * rather than rejecting ordinary repeated task anchors at a fixed usage count;
 * disproportionate alias amplification still has a bound.
 */
export function parseBundleYaml(text: string): unknown {
  return parse(text, { uniqueKeys: false, merge: true, maxAliasCount: Math.max(100, text.length), logLevel: "silent" });
}
