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

export function eachEntry(section: unknown, change: (entry: unknown, name: string) => unknown): unknown {
  return isRecord(section) ? Object.fromEntries(Object.entries(section).map(([name, entry]) => [name, change(entry, name)])) : section;
}

/**
 * The bundle with the values the CLI hides put back, or two different ones would look the same.
 * `compareVersions` compares them and leaves them out of its answer.
 */
export function withHiddenValues(config: ParsedBundleConfig, written: WrittenBundle): ParsedBundleConfig {
  const variables = eachEntry(config.variables, (entry, name) => putBack(entry, "default", () => written.variableDefault(name)));
  const resources = eachEntry(config.resources, (group, type) =>
    type === "secrets" ? eachEntry(group, (entry, key) => putBack(entry, "value", () => written.secretValue(key))) : group,
  );
  return { ...config, ...(config.variables ? { variables } : {}), ...(config.resources ? { resources } : {}) } as ParsedBundleConfig;
}

/**
 * The bundle with every secret hidden, for a view to draw: what the CLI hides, and the values a
 * target gives a secret or a sensitive variable, which it prints. A variable that is hidden is also
 * hidden wherever it is filled in.
 */
export function withSecretsHidden(config: ParsedBundleConfig): ParsedBundleConfig {
  const hide = (setting: string) => (block: unknown) => (isRecord(block) && setting in block ? { ...block, [setting]: HIDDEN_BY_CLI } : block);
  const inResources = (resources: unknown) => eachEntry(resources, (group, type) => (type === "secrets" ? eachEntry(group, hide("value")) : group));
  const definitions: Record<string, unknown> = isRecord(config.variables) ? config.variables : {};
  const isSensitive = (name: string) => {
    const definition = Object.hasOwn(definitions, name) ? definitions[name] : undefined;
    return isRecord(definition) && definition.sensitive === true;
  };
  const inTargets = (section: unknown) =>
    eachEntry(section, (target) =>
      isRecord(target)
        ? {
            ...target,
            ...(target.resources ? { resources: inResources(target.resources) } : {}),
            ...(target.variables ? { variables: eachEntry(target.variables, (value, name) => (isSensitive(name) ? { default: HIDDEN_BY_CLI } : value)) } : {}),
          }
        : target,
    );
  const { targets, environments } = config as { targets?: unknown; environments?: unknown };
  return {
    ...config,
    ...(config.variables ? { variables: eachEntry(config.variables, (value, name) => (isSensitive(name) ? hide("default")(value) : value)) } : {}),
    ...(config.resources ? { resources: inResources(config.resources) } : {}),
    ...(targets ? { targets: inTargets(targets) } : {}),
    ...(environments ? { environments: inTargets(environments) } : {}),
  } as ParsedBundleConfig;
}

/** What is wrong with the YAML, up to the text from the file: after a colon, or in quotes. Quotes around a sign, as in `expected ',' or '}'`, are the CLI's own. */
function yamlFault(words: string): string {
  const quoted = [...words.matchAll(/(['"`])(.*?)\1/gs)].find(([, , text]) => /[\p{L}\p{N}]/u.test(text!));
  return words.slice(0, quoted?.index).split(": ")[0]!.trimEnd();
}

/** The CLI's own words, with nothing from the bundle's values in them. */
export const withoutValues = (message: string): string =>
  message
    .replace(/(cannot convert string field to dynamic type "[^"]*").*/s, "$1")
    .replace(/((?:^|: )yaml(?: \(.*?\))?:(?: line \d+:)? )(.*)/s, (_, place: string, words: string) => `${place}${yamlFault(words)}`);
