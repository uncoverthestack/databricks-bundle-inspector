import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** A profile from `~/.databrickscfg`, as `databricks auth profiles` lists it. */
export interface DatabricksProfile {
  name: string;
  host?: string;
  authType?: string;
}

/**
 * When several profiles in `~/.databrickscfg` point at a target's workspace, the CLI
 * refuses to choose (CLI 0.299.0 and 1.21.0):
 * `resolve: https://host: multiple profiles matched: DEFAULT, Community: please set ...`.
 * Returns the workspace and the profile names the CLI listed, or undefined.
 */
export function parseAmbiguousProfiles(
  message: string,
): { host: string; names: string[] } | undefined {
  const match = /resolve: (\S+?): multiple profiles matched: (.+?): please set/.exec(message);
  if (!match) return undefined;
  return { host: match[1]!, names: match[2]!.split(", ").filter(Boolean) };
}

/** The profiles in `databricks auth profiles --skip-validate -o json` output. */
export function parseProfileList(json: string): DatabricksProfile[] {
  try {
    const parsed = JSON.parse(json) as { profiles?: unknown };
    if (!Array.isArray(parsed.profiles)) return [];
    return parsed.profiles.flatMap((p: Record<string, unknown>) =>
      typeof p?.name === "string"
        ? [{
            name: p.name,
            ...(typeof p.host === "string" ? { host: p.host } : {}),
            ...(typeof p.auth_type === "string" ? { authType: p.auth_type } : {}),
          }]
        : [],
    );
  } catch {
    return [];
  }
}

const normalizeHost = (host: string) => host.trim().replace(/\/+$/, "").toLowerCase();

/** The profiles that point at `host`. */
export function profilesForHost(profiles: DatabricksProfile[], host: string): DatabricksProfile[] {
  return profiles.filter((p) => p.host !== undefined && normalizeHost(p.host) === normalizeHost(host));
}

/**
 * Lists the profiles in `~/.databrickscfg` (or `DATABRICKS_CONFIG_FILE`). With
 * `--skip-validate` the CLI reads the file only and contacts no workspace.
 */
export async function listProfiles(cliPath: string, run: typeof execFileAsync = execFileAsync): Promise<DatabricksProfile[]> {
  try {
    const { stdout } = await run(
      cliPath,
      ["auth", "profiles", "--skip-validate", "--output", "json"],
      { timeout: 10_000 },
    );
    return parseProfileList(String(stdout));
  } catch {
    return [];
  }
}

/** One profile as the sign-in rules need it: `host` and `auth_type`, and whether it sets anything else. */
export type ProfileSection = Record<string, string>;

/** The profiles in the config file, by name as written. */
export type ProfileSections = Map<string, ProfileSection>;

/**
 * The environment for listing the profiles of one config file: the file named in full, and no
 * other `DATABRICKS_*` setting, so a host or token in the environment neither mixes in nor
 * makes the CLI contact a workspace.
 */
export function profileListEnv(configFile: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) if (!key.toUpperCase().startsWith("DATABRICKS_")) env[key] = value;
  env.DATABRICKS_CONFIG_FILE = configFile;
  return env;
}

/**
 * `auth profiles` output as sections. An empty `auth_type` (a token, or none written) is left
 * out. A file with no profiles prints `"profiles": null` (CLI v0.299.2 and v1.31.0).
 */
export function sectionsFromProfileList(json: string): ProfileSections | undefined {
  try {
    const parsed = JSON.parse(json) as { profiles?: unknown };
    if (parsed.profiles === null) return new Map();
    if (!Array.isArray(parsed.profiles)) return undefined;
  } catch {
    return undefined;
  }
  const sections: ProfileSections = new Map();
  for (const profile of parseProfileList(json)) {
    sections.set(profile.name, {
      ...(profile.host ? { host: profile.host } : {}),
      ...(profile.authType ? { auth_type: profile.authType } : {}),
    });
  }
  return sections;
}

/**
 * A profile `auth profiles` leaves out, from `auth describe --profile <name> --output json`: what
 * the config file sets for it, or undefined when it sets nothing (no such profile, or an empty
 * one, which a sign-in has nothing to replace). The CLI prints secrets as `********`; only
 * `host` and `auth_type` are kept as written, any other setting as `set`.
 */
export function sectionFromDescribe(json: string): ProfileSection | undefined | "unreadable" {
  let configuration: unknown;
  try {
    configuration = (JSON.parse(json) as { details?: { configuration?: unknown } }).details?.configuration;
  } catch {
    return "unreadable";
  }
  if (configuration === undefined) return undefined;
  if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) return "unreadable";
  const section: ProfileSection = {};
  for (const [key, entry] of Object.entries(configuration as Record<string, unknown>)) {
    const source = (entry as { source?: { type?: unknown } } | null)?.source;
    if (source?.type !== "config file") continue;
    const value = (entry as { value?: unknown }).value;
    section[key] = (key === "host" || key === "auth_type") && typeof value === "string" ? value : "set";
  }
  return Object.keys(section).length > 0 ? section : undefined;
}

const NO_CONFIG_FILE = /no configuration file found/i;

/**
 * The profiles in `configFile`, as the Databricks CLI reads them; the extension never opens the
 * file. None when the file doesn't exist yet. A reason when the CLI can't read it.
 */
export async function readProfileSections(
  cliPath: string,
  configFile: string,
  run: typeof execFileAsync = execFileAsync,
): Promise<{ sections: ProfileSections } | { reason: string }> {
  const unreadable = { reason: `the Databricks CLI can't read ${configFile}, so it isn't known which sign-in profiles it holds` };
  try {
    const { stdout } = await run(cliPath, ["auth", "profiles", "--skip-validate", "--output", "json"], {
      timeout: 10_000,
      env: profileListEnv(configFile),
    });
    const sections = sectionsFromProfileList(String(stdout));
    return sections ? { sections } : unreadable;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "");
    return NO_CONFIG_FILE.test(stderr) ? { sections: new Map() } : unreadable;
  }
}

/** {@link sectionFromDescribe} for one name, run by the CLI. "unreadable" when the CLI fails. */
export async function describeHiddenProfile(
  cliPath: string,
  configFile: string,
  name: string,
  run: typeof execFileAsync = execFileAsync,
): Promise<ProfileSection | undefined | "unreadable"> {
  try {
    const { stdout } = await run(cliPath, ["auth", "describe", `--profile=${name}`, "--output", "json"], {
      timeout: 10_000,
      env: profileListEnv(configFile),
    });
    return sectionFromDescribe(String(stdout));
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "");
    if (NO_CONFIG_FILE.test(stderr)) return undefined;
    return "unreadable";
  }
}
