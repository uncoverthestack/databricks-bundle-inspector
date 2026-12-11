import { readFileSync } from "node:fs";
import type { ConfigSection, ConfigSections } from "../../../databricksCli/signIn.js";

/**
 * A stand-in for the Databricks CLI's view of a config file, for unit tests only: the
 * extension itself never opens the file and asks the CLI (#1060). Mirrors what the CLI does,
 * checked on v1.31.0: `auth profiles` lists profiles with a host only, `auth describe` shows
 * a profile with no host, and a line the CLI can't read makes it refuse the file.
 */
function parseConfigSections(text: string): ConfigSections | undefined {
  const sections: ConfigSections = new Map();
  let current: ConfigSection | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const close = line.lastIndexOf("]");
      if (close <= 1) return undefined;
      const name = line.slice(1, close);
      current = sections.get(name) ?? {};
      sections.set(name, current);
      continue;
    }
    const delimiter = line.search(/[=:]/);
    if (delimiter <= 0) return undefined;
    if (!current) {
      current = sections.get("DEFAULT") ?? {};
      sections.set("DEFAULT", current);
    }
    const key = line.slice(0, delimiter).trim().toLowerCase();
    // An inline comment starts with a space then ; or #, as the CLI's ini reader reads it.
    let value = line.slice(delimiter + 1).replace(/\s[;#].*$/, "").trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]!)) value = value.slice(1, -1);
    current[key] = value;
  }
  return sections;
}

/** Everything the file sets, keyed as the CLI reads it. For building plans in tests. */
export function sectionsOf(text: string): ConfigSections {
  const sections = parseConfigSections(text);
  if (!sections) throw new Error("a config file the CLI would refuse");
  return sections;
}

/** As `auth profiles`: host and auth_type of each profile with a host. */
export async function cliProfiles(configFile: string): Promise<{ sections: ConfigSections } | { reason: string }> {
  let text;
  try {
    text = readFileSync(configFile, "utf8");
  } catch {
    return { sections: new Map() };
  }
  const all = parseConfigSections(text);
  if (!all) return { reason: `the Databricks CLI can't read ${configFile}, so it isn't known which sign-in profiles it holds` };
  const listed: ConfigSections = new Map();
  for (const [name, section] of all) {
    if (!section.host) continue;
    listed.set(name, { host: section.host, ...(section.auth_type ? { auth_type: section.auth_type } : {}) });
  }
  return { sections: listed };
}

/** As `auth describe`: what the file sets for one name, secrets as `set`; undefined when nothing. */
export async function cliHiddenProfile(configFile: string, name: string): Promise<ConfigSection | undefined> {
  let text;
  try {
    text = readFileSync(configFile, "utf8");
  } catch {
    return undefined;
  }
  const section = parseConfigSections(text)?.get(name);
  if (!section || Object.keys(section).length === 0) return undefined;
  return Object.fromEntries(Object.entries(section).map(([key, value]) => [key, key === "host" || key === "auth_type" ? value : "set"]));
}
