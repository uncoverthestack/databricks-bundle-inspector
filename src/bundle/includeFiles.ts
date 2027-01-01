import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { parseBundleYaml } from "./bundleYaml.js";
import { globSync } from "./goGlob.js";

export const BUNDLE_FILE_NAMES = ["databricks.yml", "databricks.yaml"];

// The scan for resource files is a hint, so it gives up on large folders instead of
// slowing down every inspection.
const MAX_FOLDERS = 500;
const MAX_YAML_FILES = 300;
const MAX_FILE_BYTES = 1_000_000;
const SKIPPED_FOLDERS = new Set(["node_modules", "__pycache__", "dist", "build", "out", "venv", "env"]);

export interface IncludeEntry {
  entry: string;
  /** 1-based line of the entry in the bundle file, when it can be found. */
  line?: number;
}

export interface RootIncludeEntries {
  /** The bundle file the entries were read from, relative to the bundle root. */
  file?: string;
  /** The text of that file. */
  text?: string;
  entries: IncludeEntry[];
}

function bareListItem(line: string): string {
  return line
    .replace(/#.*$/, "")
    .trim()
    .replace(/^-\s*/, "")
    .replace(/^["']|["']$/g, "");
}

/** The `include` entries in the text of a bundle file. None when it can't be read as YAML. */
export function includeEntriesOf(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = parseBundleYaml(text);
  } catch {
    return [];
  }
  const include = (parsed as { include?: unknown } | null)?.include;
  return Array.isArray(include) ? include.filter((value): value is string => typeof value === "string") : [];
}

/** Many checks ask for the same file in a row, so the last answer is kept while its text is the same. */
let lastRead: RootIncludeEntries | undefined;

/** The `include` entries written in the bundle's own `databricks.yml`, with their lines. */
export function readIncludeEntries(bundleRoot: string): RootIncludeEntries {
  for (const name of BUNDLE_FILE_NAMES) {
    let text: string;
    try {
      text = readFileSync(join(bundleRoot, name), "utf8");
    } catch {
      continue;
    }
    if (lastRead?.file === name && lastRead.text === text) return lastRead;
    let parsed: unknown;
    try {
      parsed = parseBundleYaml(text);
    } catch {
      return { file: name, text, entries: [] };
    }
    const include = (parsed as { include?: unknown } | null)?.include;
    if (!Array.isArray(include)) return (lastRead = { file: name, text, entries: [] });

    const lines = text.split("\n");
    const entries = include
      .filter((value): value is string => typeof value === "string")
      .map((entry): IncludeEntry => {
        const index = lines.findIndex((line) => bareListItem(line) === entry);
        return index === -1 ? { entry } : { entry, line: index + 1 };
      });
    return (lastRead = { file: name, text, entries });
  }
  return { entries: [] };
}

const TOP_LEVEL_SECTION_RE =
  /^(?:bundle|targets|resources|variables|sync|workspace|artifacts|scripts|permissions|run_as|experimental)\s*:(?:\s*(?:#.*)?)?$/;

function unquoteYamlScalar(raw: string): string | null {
  if (raw.startsWith('"')) {
    const match = /^"((?:[^"\\]|\\.)*)"(?:\s*(?:#.*)?)?$/.exec(raw);
    if (!match || match[1] === undefined) return null;
    return match[1].replace(/\\(.)/g, "$1");
  }
  if (raw.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'(?:\s*(?:#.*)?)?$/.exec(raw);
    if (!match || match[1] === undefined) return null;
    return match[1].replace(/''/g, "'");
  }
  const plain = raw.replace(/\s+#.*$/, "").trim();
  if (!plain || plain.startsWith("#")) return null;
  return plain;
}

function normalizeIncludePath(value: string): string {
  return posix.normalize(value.replace(/\\/g, "/"));
}

/** Whether the bundle file names this file as a commented-out `include` list entry. */
function isMentioned(bundleText: string, file: string): boolean {
  const target = normalizeIncludePath(file);
  let includeState: "none" | "uncommented" | "commented" = "none";

  for (const line of bundleText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "") continue;

    if (trimmed.startsWith("#")) {
      const afterHash = line.replace(/^\s*#+\s*/, "");
      if (/^include\s*:(?:\s*(?:#.*)?)?$/.test(afterHash)) {
        includeState = "commented";
        continue;
      }
      if (includeState !== "none" && TOP_LEVEL_SECTION_RE.test(afterHash)) {
        includeState = "none";
        continue;
      }
      if (includeState !== "none") {
        const listMatch = /^-\s+(.+)$/.exec(afterHash);
        if (listMatch?.[1] !== undefined) {
          const item = unquoteYamlScalar(listMatch[1].trim());
          if (item !== null && normalizeIncludePath(item) === target) return true;
        }
      }
      continue;
    }

    const indent = line.length - line.trimStart().length;
    if (indent === 0 && /^include\s*:(?:\s*(?:#.*)?)?$/.test(trimmed)) {
      includeState = "uncommented";
      continue;
    }
    if (includeState === "uncommented") {
      if (/^-\s/.test(trimmed) || trimmed === "-") continue;
      if (indent === 0) includeState = "none";
      continue;
    }
    includeState = "none";
  }

  return false;
}

// Resource groups accepted by the bundle schema, rather than arbitrary resources maps.
const DATABRICKS_RESOURCE_GROUPS = new Set([
  "jobs", "pipelines", "models", "experiments", "model_serving_endpoints", "registered_models",
  "quality_monitors", "catalogs", "schemas", "volumes", "external_locations", "clusters",
  "dashboards", "apps", "secret_scopes", "alerts", "sql_warehouses", "database_instances",
  "database_catalogs", "synced_database_tables", "postgres_projects", "postgres_branches",
  "postgres_endpoints", "genie_spaces", "genie_agents", "vector_search_endpoints", "vector_search_indexes",
  "model_services", "model_provider_services", "mcp_services", "data_quality_monitors",
  "zero_ops_agents",
]);

/** The CLI's names for the root file, which `include` never loads a second time (process_root_includes.go). */
const ROOT_FILE_NAMES = new Set(["databricks.yml", "databricks.yaml", "bundle.yml", "bundle.yaml"]);

/**
 * Only the root file's includes load config; nested include fields can leak into CLI JSON. The root
 * file itself is left out, as `include: "*.yml"` matches it too (#1421).
 */
export function rootIncludedFiles(bundleRoot: string, fallback: readonly string[] = []): string[] {
  const root = readIncludeEntries(bundleRoot);
  if (!root.file) return [...fallback];
  const files = new Set(root.entries.flatMap(({ entry }) => globSync(bundleRoot, entry) ?? []));
  return [...files].filter((file) => !ROOT_FILE_NAMES.has(posix.normalize(file)));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasResourceGroups(resources: unknown): boolean {
  if (!isPlainRecord(resources)) return false;
  return Object.entries(resources).some(
    ([name, group]) =>
      DATABRICKS_RESOURCE_GROUPS.has(name) && isPlainRecord(group) && Object.keys(group).length > 0,
  );
}

function definesResources(parsed: unknown): boolean {
  if (!isPlainRecord(parsed)) return false;
  if (hasResourceGroups(parsed.resources)) return true;
  if (!isPlainRecord(parsed.targets)) return false;
  return Object.values(parsed.targets).some(
    (target) => isPlainRecord(target) && hasResourceGroups(target.resources),
  );
}

function findResourcesLine(text: string, parsed: unknown): number {
  const lines = text.split(/\r?\n/);
  if (isPlainRecord(parsed) && hasResourceGroups(parsed.resources)) {
    const topLevelIndex = lines.findIndex((line) => /^resources\s*:/.test(line));
    if (topLevelIndex !== -1) return topLevelIndex + 1;
  }

  if (isPlainRecord(parsed) && isPlainRecord(parsed.targets)) {
    let inTargets = false;
    let targetIndent: number | undefined;
    let currentTarget: string | undefined;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;

      if (!inTargets) {
        if (indent === 0 && /^targets\s*:(?:\s*(?:#.*)?)?$/.test(trimmed)) {
          inTargets = true;
        }
        continue;
      }

      if (indent === 0) break;

      if (targetIndent === undefined) {
        targetIndent = indent;
      }
      if (indent === targetIndent) {
        const keyMatch = /^([^\s:#][^:#]*?)\s*:/.exec(trimmed);
        currentTarget = keyMatch?.[1]?.trim().replace(/^["']|["']$/g, "");
        continue;
      }

      if (indent > targetIndent && /^resources\s*:/.test(trimmed)) {
        const targetObj = currentTarget ? parsed.targets[currentTarget] : undefined;
        if (!currentTarget || (isPlainRecord(targetObj) && hasResourceGroups(targetObj.resources))) {
          return i + 1;
        }
      }
    }
  }

  const fallbackIndex = lines.findIndex((line) => /^\s*resources\s*:/.test(line));
  return fallbackIndex === -1 ? 1 : fallbackIndex + 1;
}

export interface UnloadedResourceFile {
  /** Relative to the bundle root, with `/` separators. */
  file: string;
  /** 1-based line of the `resources:` key. */
  line: number;
}

/**
 * YAML files in the bundle folder that define resources but are not among the files the
 * CLI loaded. The CLI loads only `databricks.yml` and what `include` selects, and says
 * nothing about the rest.
 *
 * Skips hidden and build folders, folders that hold another bundle, and files that the
 * bundle file mentions: a commented-out include line means the author left it out on
 * purpose. Returns nothing when the folder is too big to scan cheaply.
 */
export function findUnloadedResourceFiles(
  bundleRoot: string,
  loadedFiles: string[],
  bundleText = "",
): UnloadedResourceFile[] {
  // The CLI lists the files with the operating system's separator, which is `\` on Windows,
  // and keeps the folder casing of the pattern. Windows and macOS file systems ignore case,
  // so `Resources/a.yml` and `resources/a.yml` are the same file there.
  const loaded = loadedFiles.map((file) => posix.normalize(file.replace(/\\/g, "/")));
  const loadedExact = new Set(loaded);
  const loadedByLowerCase = new Map<string, string[]>();
  for (const file of loaded) loadedByLowerCase.set(file.toLowerCase(), [...(loadedByLowerCase.get(file.toLowerCase()) ?? []), file]);
  const isLoaded = (file: string): boolean => {
    if (loadedExact.has(file)) return true;
    const sameButCase = loadedByLowerCase.get(file.toLowerCase());
    if (!sameButCase) return false;
    // A case-sensitive file system (Linux) can hold both `job.yml` and `JOB.yml` (#504):
    // only a name that leads to this very file counts. One that leads nowhere is the
    // CLI's casing on a file system that ignores case.
    return sameButCase.some((other) => {
      const otherStat = statSync(join(bundleRoot, other), { bigint: true, throwIfNoEntry: false });
      if (!otherStat) return true;
      const own = statSync(join(bundleRoot, file), { bigint: true, throwIfNoEntry: false });
      return !own || (own.dev === otherStat.dev && own.ino === otherStat.ino);
    });
  };
  const candidates: string[] = [];
  const pending = [""];
  let foldersSeen = 0;

  while (pending.length > 0) {
    const folder = pending.pop()!;
    foldersSeen += 1;
    if (foldersSeen > MAX_FOLDERS) return [];
    let entries;
    try {
      entries = readdirSync(join(bundleRoot, folder), { withFileTypes: true });
    } catch {
      continue;
    }
    const isOtherBundle =
      folder !== "" && entries.some((entry) => entry.isFile() && BUNDLE_FILE_NAMES.includes(entry.name));
    if (isOtherBundle) continue;

    for (const entry of entries) {
      const relative = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !SKIPPED_FOLDERS.has(entry.name)) pending.push(relative);
      } else if (entry.isFile() && /\.ya?ml$/.test(entry.name)) {
        if (folder === "" && BUNDLE_FILE_NAMES.includes(entry.name)) continue;
        candidates.push(relative);
      }
    }
  }
  if (candidates.length > MAX_YAML_FILES) return [];

  const found: UnloadedResourceFile[] = [];
  for (const file of candidates.sort()) {
    if (isLoaded(file) || isMentioned(bundleText, file)) continue;
    const absolute = join(bundleRoot, file);
    try {
      if (!existsSync(absolute) || statSync(absolute).size > MAX_FILE_BYTES) continue;
      const text = readFileSync(absolute, "utf8");
      const parsed = parseBundleYaml(text);
      if (!definesResources(parsed)) continue;
      found.push({ file, line: findResourcesLine(text, parsed) });
    } catch {
      // Not valid YAML: the CLI is not going to load it either.
    }
  }
  return found;
}
