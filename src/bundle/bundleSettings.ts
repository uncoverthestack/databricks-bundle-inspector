import {
  arrayValue,
  objectValue,
  permissionsSection,
  settingRow,
  words,
  type AlsoSetField,
  type ComputeSettings,
  type ResolveSettingValue,
  type SettingRow,
  type SettingSection,
} from "./computeSettings.js";
import { own } from "./ownKeys.js";

export type { AlsoSetField, SettingRow, SettingSection };

export type BundleSettings = ComputeSettings;

export interface BundleSettingsSource {
  bundle?: {
    name?: unknown;
    cluster_id?: unknown;
    [key: string]: unknown;
  } | null;
  presets?: unknown;
  run_as?: unknown;
  permissions?: unknown;
  artifacts?: unknown;
  python?: unknown;
  targets?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface BundleSettingsOptions {
  /** Resolves `${var.*}` / `${bundle.*}` expressions for a target (identity by default). */
  resolve?: (value: string) => string;
  /**
   * Optional YAML line numbers keyed by path (e.g. `presets.extra_field`).
   * Caller/test hook in PR 1 (not populated by `extractBundleGraph` in PR 1).
   */
  fieldLines?: Record<string, number>;
  /**
   * Optional file paths keyed by path when a target writes a field in another file.
   * Caller/test hook in PR 1 (not populated by `extractBundleGraph` in PR 1).
   */
  fieldFiles?: Record<string, string>;
  /** Primary bundle file path, when known. */
  file?: string;
}

const isSet = (value: unknown): boolean => value !== undefined && value !== null && value !== "";
const isExpression = (value: unknown): value is string => typeof value === "string" && value.includes("${");

function rowWithPath(
  label: string,
  value: unknown,
  yamlPath: string,
  resolve: ResolveSettingValue,
  show: (text: string) => string = (text) => text,
): SettingRow | undefined {
  const row = settingRow(label, value, resolve, show);
  return row ? { ...row, yamlPath } : undefined;
}

const KNOWN_PRESET_KEYS = new Set([
  "name_prefix",
  "trigger_pause_status",
  "jobs_max_concurrent_runs",
  "pipelines_development",
  "artifacts_dynamic_version",
  "source_linked_deployment",
  "tags",
]);

const KNOWN_PYTHON_KEYS = new Set(["venv_path", "resources", "mutators"]);

function collectAlsoSet(
  target: AlsoSetField[],
  prefix: string,
  source: Record<string, unknown>,
  known: ReadonlySet<string>,
  options: BundleSettingsOptions | undefined,
): void {
  for (const [key, value] of Object.entries(source)) {
    if (known.has(key) || !isSet(value)) continue;
    const field = `${prefix}.${key}`;
    const count = Array.isArray(value)
      ? value.length
      : typeof value === "object" && value !== null
        ? Object.keys(value).length
        : undefined;
    const line = own(options?.fieldLines, field);
    const file = own(options?.fieldFiles, field);
    target.push({
      field,
      ...(count !== undefined ? { count } : {}),
      ...(line ? { line } : {}),
      ...(file ? { file } : {}),
    });
  }
}

function stringListRow(
  label: string,
  value: unknown,
  yamlPath: string,
  resolve: ResolveSettingValue,
): SettingRow | undefined {
  const list = arrayValue(value, resolve);
  if (list) {
    const items = list
      .filter(isSet)
      .map((item) => resolve(String(item)))
      .filter((item) => item !== "");
    return items.length > 0 ? { label, value: String(items.length), lines: items, yamlPath } : undefined;
  }
  return isExpression(value) ? rowWithPath(label, value, yamlPath, resolve) : undefined;
}

/**
 * Turns top-level bundle settings from validated bundle config into sections of rows
 * matching `ComputeSettings`, with `yamlPath` on every row.
 */
export function bundleSettings(
  config: BundleSettingsSource | null | undefined,
  options?: BundleSettingsOptions,
): BundleSettings {
  if (!config) {
    return {
      sections: [],
      alsoSet: [],
      ...(options?.file ? { file: options.file } : {}),
    };
  }

  const resolve: ResolveSettingValue = options?.resolve ?? ((value) => value);
  const sections: SettingSection[] = [];
  const alsoSet: AlsoSetField[] = [];

  // 1. Cluster (bundle.cluster_id)
  const bundle = objectValue(config.bundle, resolve);
  const clusterRow = bundle ? rowWithPath("Cluster ID", bundle.cluster_id, "bundle.cluster_id", resolve) : undefined;
  if (clusterRow) {
    sections.push({ title: "Cluster", rows: [clusterRow] });
  }

  // 2. Runs as (run_as)
  const runAs = objectValue(config.run_as, resolve);
  if (runAs) {
    const rows = [
      rowWithPath("Service principal", runAs.service_principal_name, "run_as.service_principal_name", resolve),
      rowWithPath("User", runAs.user_name, "run_as.user_name", resolve),
      rowWithPath("Group", runAs.group_name, "run_as.group_name", resolve),
    ].filter((entry): entry is SettingRow => entry !== undefined);
    if (rows.length > 0) sections.push({ title: "Runs as", rows });
  } else if (isExpression(config.run_as)) {
    sections.push({
      title: "Runs as",
      rows: [{ label: "Runs as", value: config.run_as, expression: true, yamlPath: "run_as" }],
    });
  }

  // 3. Permissions (permissions)
  const permissions = permissionsSection(config.permissions, resolve, {
    yamlPathPrefix: "permissions",
    includeUnresolvedEntries: true,
  });
  if (permissions) {
    sections.push(permissions);
  } else if (arrayValue(config.permissions, resolve) === undefined && isExpression(config.permissions)) {
    sections.push({
      title: "Permissions",
      rows: [{ label: "Permissions", value: config.permissions, expression: true, yamlPath: "permissions" }],
    });
  }

  // 4. Presets (presets)
  const presets = objectValue(config.presets, resolve);
  if (presets) {
    const tagsObject = objectValue(presets.tags, resolve);
    let tagsRow: SettingRow | undefined;
    if (tagsObject) {
      const tagEntries = Object.entries(tagsObject)
        .filter(([, value]) => isSet(value))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      if (tagEntries.length > 0) {
        tagsRow = {
          label: "Tags",
          value: String(tagEntries.length),
          lines: tagEntries.map(([key, value]) => `${key}: ${resolve(String(value))}`),
          yamlPath: "presets.tags",
        };
      }
    } else if (isExpression(presets.tags)) {
      tagsRow = rowWithPath("Tags", presets.tags, "presets.tags", resolve);
    }

    const rows = [
      rowWithPath("Name prefix", presets.name_prefix, "presets.name_prefix", resolve),
      rowWithPath("Trigger pause status", presets.trigger_pause_status, "presets.trigger_pause_status", resolve, words),
      rowWithPath("Jobs max concurrent runs", presets.jobs_max_concurrent_runs, "presets.jobs_max_concurrent_runs", resolve),
      rowWithPath("Pipelines development", presets.pipelines_development, "presets.pipelines_development", resolve),
      rowWithPath("Artifacts dynamic version", presets.artifacts_dynamic_version, "presets.artifacts_dynamic_version", resolve),
      rowWithPath("Source-linked deployment", presets.source_linked_deployment, "presets.source_linked_deployment", resolve),
      tagsRow,
    ].filter((entry): entry is SettingRow => entry !== undefined);
    if (rows.length > 0) sections.push({ title: "Presets", rows });

    collectAlsoSet(alsoSet, "presets", presets, KNOWN_PRESET_KEYS, options);
  } else if (isExpression(config.presets)) {
    sections.push({
      title: "Presets",
      rows: [{ label: "Presets", value: config.presets, expression: true, yamlPath: "presets" }],
    });
  }

  // 5. Artifacts (artifacts)
  const artifacts = objectValue(config.artifacts, resolve);
  if (artifacts) {
    for (const [name, rawArtifact] of Object.entries(artifacts)) {
      const artifactPath = `artifacts.${name}`;
      const artifact = objectValue(rawArtifact, resolve);
      if (!artifact) {
        if (isExpression(rawArtifact)) {
          sections.push({
            title: `Artifact ${name}`,
            named: { kind: "Artifact", name },
            rows: [{ label: "Value", value: rawArtifact, expression: true, yamlPath: artifactPath }],
          });
        }
        continue;
      }

      const filesList = arrayValue(artifact.files, resolve);
      let filesRow: SettingRow | undefined;
      if (filesList) {
        const sources = filesList
          .map((entry) => objectValue(entry, resolve)?.source)
          .filter(isSet)
          .map((source) => resolve(String(source)))
          .filter((source) => source !== "");
        if (sources.length > 0) {
          filesRow = {
            label: "Files",
            value: String(sources.length),
            lines: sources,
            yamlPath: `${artifactPath}.files`,
          };
        }
      } else if (isExpression(artifact.files)) {
        filesRow = rowWithPath("Files", artifact.files, `${artifactPath}.files`, resolve);
      }

      const includeRow = stringListRow("Include", artifact.include, `${artifactPath}.include`, resolve);

      const git = objectValue(artifact.git, resolve);
      let gitRow: SettingRow | undefined;
      if (git) {
        const formatted = Object.entries(git)
          .filter(([, value]) => isSet(value))
          .map(([key, value]) => `${key}: ${resolve(String(value))}`);
        if (formatted.length > 0) {
          gitRow = {
            label: "Git",
            value: formatted.join(", "),
            yamlPath: `${artifactPath}.git`,
          };
        }
      } else if (isExpression(artifact.git)) {
        gitRow = rowWithPath("Git", artifact.git, `${artifactPath}.git`, resolve);
      }

      const rows = [
        rowWithPath("Type", artifact.type, `${artifactPath}.type`, resolve),
        rowWithPath("Path", artifact.path, `${artifactPath}.path`, resolve),
        rowWithPath("Build", artifact.build, `${artifactPath}.build`, resolve),
        rowWithPath("Executable", artifact.executable, `${artifactPath}.executable`, resolve),
        rowWithPath("Dynamic version", artifact.dynamic_version, `${artifactPath}.dynamic_version`, resolve),
        filesRow,
        includeRow,
        gitRow,
      ].filter((entry): entry is SettingRow => entry !== undefined);

      sections.push({
        title: `Artifact ${name}`,
        named: { kind: "Artifact", name },
        rows: rows.length > 0 ? rows : [{ label: "Artifact", value: "Configured", yamlPath: artifactPath }],
      });
    }
  } else if (isExpression(config.artifacts)) {
    sections.push({
      title: "Artifacts",
      rows: [{ label: "Artifacts", value: config.artifacts, expression: true, yamlPath: "artifacts" }],
    });
  }

  // 6. Python (python)
  const python = objectValue(config.python, resolve);
  if (python) {
    const rows = [
      rowWithPath("Virtual environment", python.venv_path, "python.venv_path", resolve),
      stringListRow("Resources", python.resources, "python.resources", resolve),
      stringListRow("Mutators", python.mutators, "python.mutators", resolve),
    ].filter((entry): entry is SettingRow => entry !== undefined);
    if (rows.length > 0) sections.push({ title: "Python", rows });

    collectAlsoSet(alsoSet, "python", python, KNOWN_PYTHON_KEYS, options);
  } else if (isExpression(config.python)) {
    sections.push({
      title: "Python",
      rows: [{ label: "Python", value: config.python, expression: true, yamlPath: "python" }],
    });
  }

  alsoSet.sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));

  return {
    sections,
    alsoSet,
    ...(options?.file ? { file: options.file } : {}),
  };
}
