import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import { isRecord } from "./resolvedResources.js";
import type { WrittenBundle } from "./writtenBundle.js";

/** What the CLI prints for a secret's value and for a sensitive variable's default, even when there is none. */
const HIDDEN_BY_CLI = "[redacted]";

/** `block` with a hidden setting as the YAML has it, or without it when the YAML has none. */
function putBack(block: unknown, setting: string, written: () => unknown): unknown {
  if (!isRecord(block) || block[setting] !== HIDDEN_BY_CLI) return block;
  const { [setting]: _hidden, ...rest } = block;
  const value = written();
  return value === undefined || value === null ? rest : { ...rest, [setting]: value };
}

function eachEntry(section: unknown, change: (entry: unknown, name: string) => unknown): unknown {
  return isRecord(section) ? Object.fromEntries(Object.entries(section).map(([name, entry]) => [name, change(entry, name)])) : section;
}

/**
 * The bundle with the values the CLI hides put back, or two different ones would look the same.
 * `compareVersions` compares them and leaves them out of its answer.
 */
export function withHiddenValues(config: ParsedBundleConfig, written: WrittenBundle): ParsedBundleConfig {
  const variables = eachEntry(config.variables, (entry, name) => {
    const whole = putBack(entry, "default", () => written.variableDefault(name));
    // A CLI older than `sensitive` leaves the setting out.
    return isRecord(whole) && written.isSensitive(name) ? { ...whole, sensitive: true } : whole;
  });
  const resources = eachEntry(config.resources, (group, type) =>
    type === "secrets" ? eachEntry(group, (entry, key) => putBack(entry, "value", () => written.secretValue(key))) : group,
  );
  return { ...config, ...(config.variables ? { variables } : {}), ...(config.resources ? { resources } : {}) } as ParsedBundleConfig;
}

/** The CLI's own words, with nothing from the bundle's values in them. */
export const withoutValues = (message: string): string => message.replace(/(cannot convert string field to dynamic type "[^"]*").*/s, "$1");
