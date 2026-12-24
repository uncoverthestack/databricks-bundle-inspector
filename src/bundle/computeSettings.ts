/**
 * The Settings a compute box shows in the bundle overview's details (issue 417): a SQL
 * warehouse's, a cluster's or a job cluster's key settings in the labels Databricks shows on
 * its own pages, its permissions, and an "Also set" list naming every other field the bundle
 * sets, each with the line it is written on. For serverless compute: the jobs' environments
 * and performance targets. Only what the bundle sets is shown; no default is guessed.
 */

export interface SettingRow {
  label: string;
  value: string;
  /** The value as written when the label puts it in words, such as `SINGLE_USER`. */
  raw?: string;
  /** Written with `${...}`: the value is shown as written, in grey. */
  expression?: boolean;
  /** One value per line, such as an environment's dependencies. */
  lines?: string[];
  /** YAML path from the bundle root (e.g. `presets.name_prefix`, `bundle.cluster_id`). */
  yamlPath?: string;
}

export interface SettingSection {
  title: string;
  rows: SettingRow[];
  /** A name the user typed (an artifact's key): the panel shows `kind` as the heading and this on its own line under it, uncut. */
  named?: { kind: string; name: string };
  /** The labels are keys the user chose, so a folded section says how many, never one value without its key. */
  keyed?: true;
  /** The YAML fields the rows come from, each with its line, shown as links (issue 542). */
  fields?: AlsoSetField[];
}

export interface AlsoSetField {
  field: string;
  /** How many entries a list or map has. */
  count?: number;
  line?: number;
  /** The file `line` is in, when not the settings' `file` (a target's setting, #777). */
  file?: string;
}

export interface ComputeSettings {
  sections: SettingSection[];
  alsoSet: AlsoSetField[];
  /** The file the "Also set" lines are in. */
  file?: string;
}

export type ResolveSettingValue = (value: string) => string;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const isSet = (value: unknown) => value !== undefined && value !== null && value !== "";

/** An API value in words, as Databricks shows it: CAN_MANAGE is "Can manage". */
export function words(value: string): string {
  const text = value.toLowerCase().replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * An object setting, also one written as a variable (`autoscale: ${var.scale}`) whose value
 * for the target is an object (#610). Undefined when it isn't one, or can't be resolved.
 */
export function objectValue(
  value: unknown,
  resolve: ResolveSettingValue = (text) => text,
): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string" || !value.includes("${")) return undefined;
  try {
    const parsed: unknown = JSON.parse(resolve(value));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An array setting, also one written as a variable (`permissions: ${var.perms}`) whose value
 * for the target is a JSON array. Undefined when it isn't one, or can't be resolved.
 */
export function arrayValue(
  value: unknown,
  resolve: ResolveSettingValue = (text) => text,
): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.includes("${")) return undefined;
  try {
    const parsed: unknown = JSON.parse(resolve(value));
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A row for a value that may be written with `${...}`: shown resolved for the target, else as written. */
export function settingRow(
  label: string,
  value: unknown,
  resolve: ResolveSettingValue = (text) => text,
  show: (text: string) => string = (text) => text,
): SettingRow | undefined {
  if (!isSet(value)) return undefined;
  const text = String(value);
  if (!text.includes("${")) return { label, value: show(text) };
  const resolved = resolve(text);
  return resolved.includes("${") ? { label, value: text, expression: true } : { label, value: show(resolved) };
}

const row = settingRow;

const minutes = (text: string) => (text === "0" ? "Off" : `After ${text} minute${text === "1" ? "" : "s"}`);

// Access modes, from the CLI schema's description of data_security_mode (v1.26.0): the
// legacy aliases USER_ISOLATION and SINGLE_USER are Standard and Dedicated.
const ACCESS_MODES: Record<string, string> = {
  DATA_SECURITY_MODE_AUTO: "Auto",
  DATA_SECURITY_MODE_STANDARD: "Standard",
  USER_ISOLATION: "Standard",
  DATA_SECURITY_MODE_DEDICATED: "Dedicated",
  SINGLE_USER: "Dedicated",
};

export interface PermissionsSectionOptions {
  /** Prefix for `yamlPath` on each emitted permission row (e.g. `"permissions"` -> `"permissions[0]"`). */
  yamlPathPrefix?: string;
  /** When true, array elements that are unresolvable `${...}` strings emit `Entry N` rows with `expression: true`. */
  includeUnresolvedEntries?: boolean;
}

export function permissionsSection(
  permissions: unknown,
  resolve: ResolveSettingValue = (text) => text,
  options?: PermissionsSectionOptions,
): SettingSection | undefined {
  const list = arrayValue(permissions, resolve);
  if (!list) return undefined;
  const rows = list.flatMap((entry, index) => {
    const yamlPath = options?.yamlPathPrefix ? `${options.yamlPathPrefix}[${index}]` : undefined;
    const permission = objectValue(entry, resolve);
    if (!permission) {
      if (options?.includeUnresolvedEntries && typeof entry === "string" && entry.includes("${")) {
        return [{ label: `Entry ${index + 1}`, value: entry, expression: true, ...(yamlPath ? { yamlPath } : {}) }];
      }
      return [];
    }
    const who = permission.user_name ?? permission.group_name ?? permission.service_principal_name;
    if (!isSet(who) || !isSet(permission.level)) return [];
    const level = settingRow(String(resolve(String(who))), permission.level, resolve, words);
    return level ? [{ ...level, ...(yamlPath ? { yamlPath } : {}) }] : [];
  });
  return rows.length > 0 ? { title: "Permissions", rows } : undefined;
}

/** The fields the bundle sets that Settings and Permissions don't show, with their lines. */
function alsoSet(
  config: Record<string, unknown>,
  shown: ReadonlySet<string>,
  fieldLines: Record<string, number> | undefined,
  prefix = "",
): AlsoSetField[] {
  // The fields as written, where known (fieldLines), else the ones the CLI output sets.
  const fromLines = fieldLines
    ? Object.keys(fieldLines)
        .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes("."))
        .map((key) => key.slice(prefix.length))
    : [];
  const written = fromLines.length > 0 ? fromLines : Object.keys(config).filter((field) => isSet(config[field]));
  return written
    .filter((field) => !shown.has(field))
    .sort()
    .map((field) => {
      const value = config[field];
      const count = Array.isArray(value) ? value.length : typeof value === "object" && value !== null ? Object.keys(value).length : undefined;
      const line = fieldLines?.[`${prefix}${field}`];
      return { field, ...(count !== undefined ? { count } : {}), ...(line ? { line } : {}) };
    });
}

const WAREHOUSE_FIELDS = new Set([
  "name",
  "enable_serverless_compute",
  "warehouse_type",
  "cluster_size",
  "auto_stop_mins",
  "min_num_clusters",
  "max_num_clusters",
  "channel",
  "permissions",
]);

/** A SQL warehouse resource's settings, in the rows of its Overview page in Databricks. */
export function warehouseSettings(
  config: Record<string, unknown>,
  resolve: ResolveSettingValue = (value) => value,
  fieldLines?: Record<string, number>,
  file?: string,
): ComputeSettings {
  const serverless = isSet(config.enable_serverless_compute) ? resolve(String(config.enable_serverless_compute)) : undefined;
  const type =
    serverless === "true"
      ? { label: "Type", value: "Serverless" }
      : serverless?.includes("${")
        ? row("Type", config.enable_serverless_compute, resolve)
      : row("Type", config.warehouse_type, resolve, words);
  const scaling = [
    isSet(config.min_num_clusters) ? `Min ${resolve(String(config.min_num_clusters))}` : "",
    isSet(config.max_num_clusters) ? `Max ${resolve(String(config.max_num_clusters))}` : "",
  ].filter(Boolean);
  const rows = [
    row("Name", config.name, resolve),
    type,
    row("Cluster size", config.cluster_size, resolve),
    row("Auto stop", config.auto_stop_mins, resolve, minutes),
    scaling.length > 0 ? { label: "Scaling", value: scaling.join(" · ") } : undefined,
    row("Channel", record(config.channel).name, resolve, (text) => words(text.replace(/^CHANNEL_NAME_/, ""))),
  ].filter((entry): entry is SettingRow => entry !== undefined);
  return settings(rows, permissionsSection(config.permissions, resolve), alsoSet(config, WAREHOUSE_FIELDS, fieldLines), file);
}

const CLUSTER_FIELDS = new Set([
  "cluster_name",
  "spark_version",
  "node_type_id",
  "num_workers",
  "autoscale",
  "data_security_mode",
  "autotermination_minutes",
  "permissions",
]);

/**
 * A cluster's settings: a `clusters` resource, or a job cluster's `new_cluster`, whose
 * field lines are under `job_clusters.<key>.`.
 */
export function clusterSettings(
  config: Record<string, unknown>,
  resolve: ResolveSettingValue = (value) => value,
  fieldLines?: Record<string, number>,
  file?: string,
  fieldPrefix = "",
): ComputeSettings {
  const autoscale = objectValue(config.autoscale, resolve) ?? {};
  // A variable with no value for the target: shown as written, in grey (#610).
  const autoscaleWritten = typeof config.autoscale === "string" && Object.keys(autoscale).length === 0 ? config.autoscale : undefined;
  // A job's cluster (`fieldPrefix` set) with both sizes autoscales: Databricks drops the
  // worker count (#752, live). A `clusters` resource with both wasn't tested, so it keeps
  // showing the worker count.
  const autoscaleWins = fieldPrefix !== "" && (Object.keys(autoscale).length > 0 || autoscaleWritten !== undefined);
  const workers = isSet(config.num_workers) && !autoscaleWins
    ? row("Workers", config.num_workers, resolve)
    : autoscaleWritten
      ? { label: "Workers", value: `${autoscaleWritten}, autoscaling`, expression: true }
      : isSet(autoscale.min_workers) || isSet(autoscale.max_workers)
      ? {
          label: "Workers",
          value: `${isSet(autoscale.min_workers) ? resolve(String(autoscale.min_workers)) : "?"} – ${
            isSet(autoscale.max_workers) ? resolve(String(autoscale.max_workers)) : "?"
          }, autoscaling`,
        }
      : undefined;
  const mode = row("Access mode", config.data_security_mode, resolve);
  const access = mode && !mode.expression && ACCESS_MODES[mode.value] ? { ...mode, value: ACCESS_MODES[mode.value]!, raw: mode.value } : mode;
  const rows = [
    row("Name", config.cluster_name, resolve),
    row("Runtime", config.spark_version, resolve),
    row("Worker type", config.node_type_id, resolve),
    workers,
    access,
    row("Auto termination", config.autotermination_minutes, resolve, minutes),
  ].filter((entry): entry is SettingRow => entry !== undefined);
  return settings(rows, permissionsSection(config.permissions, resolve), alsoSet(config, CLUSTER_FIELDS, fieldLines, fieldPrefix), file);
}

function settings(rows: SettingRow[], permissions: SettingSection | undefined, also: AlsoSetField[], file: string | undefined): ComputeSettings {
  return {
    sections: [...(rows.length > 0 ? [{ title: "Settings", rows }] : []), ...(permissions ? [permissions] : [])],
    alsoSet: also,
    ...(file ? { file } : {}),
  };
}

export interface ServerlessJob {
  /** The job's resource key. */
  jobKey: string;
  /** The job's resolved settings, for its `environments`, `performance_target` and `tasks`. */
  job: Record<string, unknown>;
  /** The keys of its tasks that run on serverless or inherited compute. */
  taskKeys: string[];
}

/**
 * Serverless compute's settings: each environment the tasks use, by job, and each job's
 * performance target. A notebook task with no environment in the job gets one row that
 * says only what the bundle says: the job doesn't set it.
 */
export function serverlessSettings(jobs: ServerlessJob[], resolve: ResolveSettingValue = (value) => value): ComputeSettings {
  const sections: SettingSection[] = [];
  const severalJobs = jobs.length > 1;
  const notebookRows = new Map<string, string[]>();
  const performance: SettingRow[] = [];

  for (const { jobKey, job, taskKeys } of jobs) {
    const tasks = new Map(
      (Array.isArray(job.tasks) ? job.tasks : []).map((task) => [String(record(task).task_key), record(task)] as const),
    );
    const environments = new Map(
      (Array.isArray(job.environments) ? job.environments : []).map((environment) => [
        resolve(String(record(environment).environment_key)),
        record(record(environment).spec),
      ]),
    );
    const byEnvironment = new Map<string, string[]>();
    for (const taskKey of taskKeys) {
      const outer = tasks.get(taskKey);
      if (!outer) continue;
      // A for-each task runs its inner task, on the inner task's environment (#753).
      const inner = record(record(outer.for_each_task).task);
      const task = Object.keys(inner).length > 0 ? inner : outer;
      if (isSet(task.environment_key)) {
        const key = resolve(String(task.environment_key));
        byEnvironment.set(key, [...(byEnvironment.get(key) ?? []), taskKey]);
      } else if (task.notebook_task) {
        // An .ipynb can carry its own environment, which a job runs on (#419); a source notebook can't.
        const path = String(record(task.notebook_task).notebook_path ?? "");
        const text = /\.ipynb$/i.test(path)
          ? "Not set in the job. The notebook may set its own."
          : "Not set in the job. Databricks chooses the version.";
        notebookRows.set(text, [...(notebookRows.get(text) ?? []), severalJobs ? `${jobKey}.${taskKey}` : taskKey]);
      }
    }
    for (const [key, taskList] of byEnvironment) {
      const spec = environments.get(key);
      const rows = spec
        ? [
            row("Version", spec.environment_version, resolve),
            row("Client", spec.client, resolve),
            row("Base environment", spec.base_environment, resolve),
            row("Project", spec.project_environment, resolve),
            Array.isArray(spec.dependencies) && spec.dependencies.length > 0
              ? { label: "Dependencies", value: `${spec.dependencies.length}`, lines: spec.dependencies.map((d) => resolve(String(d))) }
              : undefined,
          ].filter((entry): entry is SettingRow => entry !== undefined)
        : [{ label: "Version", value: "Not in the job's environments" }];
      rows.push({ label: "Tasks", value: taskList.join(", ") });
      sections.push({ title: `Environment ${key}${severalJobs ? ` · ${jobKey}` : ""}`, rows });
    }
    const target = row(jobKey, job.performance_target, resolve, words);
    if (target) performance.push(target);
  }

  if (notebookRows.size > 0) {
    sections.push({
      title: "Notebook tasks",
      rows: [...notebookRows].flatMap(([text, taskList]) => [
        { label: "Environment", value: text },
        { label: "Tasks", value: taskList.join(", ") },
      ]),
    });
  }
  if (performance.length > 0) sections.push({ title: "Performance", rows: performance });
  return { sections, alsoSet: [] };
}

/** Who a job or pipeline runs as; undefined when the bundle doesn't say, or says it in a variable with no value. */
function runAsSection(value: unknown, resolve: ResolveSettingValue): SettingSection | undefined {
  const runAs = objectValue(value, resolve) ?? {};
  const who =
    row("Service principal", runAs.service_principal_name, resolve) ?? row("User", runAs.user_name, resolve) ?? row("Group", runAs.group_name, resolve);
  return who ? { title: "Runs as", rows: [who] } : undefined;
}

/** One cluster's settings over an earlier one's as the Databricks CLI merges them: maps by key, lists joined, and an empty value keeps the earlier one. */
function mergedOver(earlier: unknown, later: unknown): unknown {
  if (later === null || later === undefined) return earlier;
  if (Array.isArray(earlier) && Array.isArray(later)) return [...earlier, ...later];
  const isMap = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isMap(earlier) || !isMap(later)) return later;
  const merged = new Map(Object.entries(earlier));
  for (const [key, value] of Object.entries(later)) merged.set(key, mergedOver(merged.get(key), value));
  return Object.fromEntries(merged);
}

/**
 * A pipeline's clusters by label. As the Databricks CLI does, one with no label is the
 * `default` one, and clusters that share a label are one, the later settings winning.
 * Undefined when they can't all be read, such as a variable with no value for the target.
 */
function clustersByLabel(value: unknown, resolve: ResolveSettingValue): Map<string, Record<string, unknown>> | undefined {
  const list = arrayValue(value, resolve)?.map((entry) => objectValue(entry, resolve));
  if (!list || list.length === 0) return undefined;
  const clusters = new Map<string, Record<string, unknown>>();
  for (const cluster of list) {
    if (!cluster) return undefined;
    const label = isSet(cluster.label) ? resolve(String(cluster.label)).toLowerCase() : "default";
    const earlier = clusters.get(label) ?? {};
    // A map written as a variable is read before it is merged, as the CLI does; one with no value stays as written.
    const read = (from: Record<string, unknown>) => Object.fromEntries(Object.entries(from).map(([key, value]) => [key, objectValue(value, resolve) ?? value]));
    clusters.set(label, mergedOver(read(earlier), read(cluster)) as Record<string, unknown>);
  }
  return clusters;
}

const PIPELINE_CLUSTER_FIELDS = new Set(["label", "node_type_id", "driver_node_type_id", "num_workers", "autoscale"]);

/** One pipeline cluster's rows; `whole` when they say everything the bundle sets on it. */
function pipelineClusterRows(label: string, cluster: Record<string, unknown>, resolve: ResolveSettingValue): { rows: SettingRow[]; whole: boolean } {
  // The default cluster's rows need no name; `maintenance` gives "Maintenance workers".
  const named = (text: string) => (label === "default" ? text : `${words(label)} ${text.toLowerCase()}`);
  const autoscale = objectValue(cluster.autoscale, resolve);
  const size = (value: unknown) => (isSet(value) ? resolve(String(value)) : "?");
  const mode = isSet(autoscale?.mode) ? `${resolve(String(autoscale!.mode)).toLowerCase()} ` : "";
  const rows = [
    row(named("Worker type"), cluster.node_type_id, resolve),
    row(named("Driver type"), cluster.driver_node_type_id, resolve),
    // With both sizes set, Databricks keeps autoscale and drops the worker count, as for a job's
    // cluster: deployed twice and read back (#1126, live, CLI v1.33.0, 2026-12-24).
    autoscale ? undefined : row(named("Workers"), cluster.num_workers, resolve),
    autoscale ? { label: named("Workers"), value: `${size(autoscale.min_workers)} – ${size(autoscale.max_workers)}, ${mode}autoscaling` } : undefined,
  ].filter((entry): entry is SettingRow => entry !== undefined);
  const whole = Object.keys(cluster).every((field) => !isSet(cluster[field]) || PIPELINE_CLUSTER_FIELDS.has(field)) && (autoscale !== undefined || !isSet(cluster.autoscale));
  return { rows, whole };
}

// The four alerts in the CLI schema's description of notifications (v1.32.0).
const PIPELINE_ALERTS: Record<string, string> = {
  "on-update-success": "Update succeeds",
  "on-update-failure": "Update fails",
  "on-update-fatal-failure": "Update fails, no retry",
  "on-flow-failure": "Flow fails",
};

/** Who is emailed on which event, one row per event; undefined when an entry can't be read in full. */
function alertRows(value: unknown, resolve: ResolveSettingValue): SettingRow[] | undefined {
  const emailsByAlert = new Map<string, string[]>();
  for (const entry of arrayValue(value, resolve) ?? []) {
    const notification = objectValue(entry, resolve) ?? {};
    const alerts = arrayValue(notification.alerts, resolve) ?? [];
    const emails = (arrayValue(notification.email_recipients, resolve) ?? []).filter(isSet).map(String);
    if (alerts.length === 0 || emails.length === 0) return undefined;
    for (const alert of alerts) {
      const name = resolve(String(alert));
      emailsByAlert.set(name, [...new Set([...(emailsByAlert.get(name) ?? []), ...emails])]);
    }
  }
  return [...emailsByAlert].flatMap(([alert, emails]) => {
    const label = PIPELINE_ALERTS[alert] ?? alert;
    if (emails.length === 1) return [row(label, emails[0], resolve)!];
    const lines = emails.map((email) => resolve(email));
    return [{ label, value: lines.join(", "), lines }];
  });
}

/** Whether a pipeline's `libraries` has an entry the Sources section can't draw. */
function hasOtherLibraries(libraries: unknown): boolean {
  if (!Array.isArray(libraries)) return isSet(libraries);
  const drawnBy: Record<string, string> = { notebook: "path", file: "path", glob: "include" };
  return libraries.some((entry) => {
    const library = objectValue(entry);
    if (!library) return isSet(entry);
    return Object.keys(library).some((kind) => {
      const path = objectValue(library[kind])?.[drawnBy[kind] ?? ""];
      return isSet(library[kind]) && !(typeof path === "string" && path !== "");
    });
  });
}

/**
 * A pipeline's own settings for its details on the overview (issue 542): its channel, compute,
 * `configuration`, alerts, who it runs as, and every other field the bundle sets, with its line.
 * A field its section can't show in full is listed too. What the details
 * already say in words (what it writes to, its code, how it runs) is not repeated.
 */
export function pipelineOwnSettings(
  config: Record<string, unknown>,
  resolve: ResolveSettingValue = (value) => value,
  fieldLines?: Record<string, number>,
  file?: string,
): ComputeSettings {
  const shown = new Set(["name", "catalog", "schema", "target"]);
  // The Sources section draws notebooks, files and globs. A list with anything else in it, such as a Maven package, is listed too.
  if (!hasOtherLibraries(config.libraries)) shown.add("libraries");
  // Said in words only when true or false: one written as a variable the target gives no value is listed instead.
  if (typeof config.continuous === "boolean") shown.add("continuous");
  if (config.serverless === true) shown.add("serverless");
  if (config.development === true) shown.add("development");

  const sections: SettingSection[] = [];
  // The fields a section is read from, where their lines are known.
  const fieldsAt = (...names: string[]): Pick<SettingSection, "fields"> => {
    const fields = names.flatMap((field) => (fieldLines?.[field] ? [{ field, line: fieldLines[field] }] : []));
    return fields.length > 0 ? { fields } : {};
  };
  const channel = row("Channel", config.channel, resolve, words);
  // A default the YAML doesn't write is not the bundle's setting.
  const addedByCli = (field: string, value: string) => fieldLines !== undefined && !(field in fieldLines) && config[field] === value;
  if (channel && !addedByCli("channel", "CURRENT")) {
    sections.push({ title: "Settings", rows: [channel] });
    shown.add("channel");
  }

  const clusters = [...(clustersByLabel(config.clusters, resolve) ?? [])].map(([label, cluster]) => pipelineClusterRows(label, cluster, resolve));
  const edition = addedByCli("edition", "ADVANCED") ? undefined : row("Edition", config.edition, resolve, words);
  const photon = row("Photon", config.photon, resolve, (text) => (text === "true" ? "On" : text === "false" ? "Off" : text));
  const compute = [...clusters.flatMap((cluster) => cluster.rows), edition, photon].filter((entry): entry is SettingRow => entry !== undefined);
  // One row alone, such as "On", would not say what it is: it folds with its label.
  if (compute.length > 0) {
    const from = [...(clusters.some((cluster) => cluster.rows.length > 0) ? ["clusters"] : []), ...(edition ? ["edition"] : []), ...(photon ? ["photon"] : [])];
    sections.push({ title: "Compute", rows: compute, ...(compute.length === 1 ? { keyed: true as const } : {}), ...fieldsAt(...from) });
  }
  if (clusters.length > 0 && clusters.every((cluster) => cluster.whole)) shown.add("clusters");
  if (edition) shown.add("edition");
  if (photon) shown.add("photon");

  const configuration = Object.entries(objectValue(config.configuration, resolve) ?? {}).map(
    // An empty value is a real value: show it, not hide the key.
    ([key, value]) =>
      row(key, typeof value === "object" && value !== null ? JSON.stringify(value) : value, resolve) ?? { label: key, value: "Empty" },
  );
  if (configuration.length > 0) {
    sections.push({ title: "Configuration", rows: configuration, keyed: true, ...fieldsAt("configuration") });
    shown.add("configuration");
  }

  const alerts = alertRows(config.notifications, resolve) ?? [];
  if (alerts.length > 0) {
    sections.push({ title: "Alerts", rows: alerts, keyed: true, ...fieldsAt("notifications") });
    shown.add("notifications");
  }

  const runAs = runAsSection(config.run_as, resolve);
  if (runAs) {
    sections.push({ ...runAs, ...fieldsAt("run_as") });
    shown.add("run_as");
  }

  return { sections, alsoSet: alsoSet(config, shown, fieldLines), ...(file ? { file } : {}) };
}

/** Seconds in words: 7200 is "2 hours", 90 is "90 seconds", 0 is "None". */
function duration(text: string): string {
  const seconds = Number(text);
  if (!Number.isInteger(seconds) || seconds < 0) return text;
  if (seconds === 0) return "None";
  const [count, unit] = seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/**
 * A job's own settings for its details on the overview (issue 735): who it runs as, its
 * parameters, its limits and who hears about a failure. Each section only when the bundle sets
 * it, and nothing folded away, so a job that sets little keeps a short list.
 */
export function jobOwnSettings(
  config: Record<string, unknown>,
  resolve: ResolveSettingValue = (value) => value,
  fieldLines?: Record<string, number>,
): ComputeSettings {
  const sections: SettingSection[] = [];

  const runAs = runAsSection(config.run_as, resolve);
  if (runAs) sections.push(runAs);

  const parameters = (Array.isArray(config.parameters) ? config.parameters : []).flatMap((entry) => {
    const parameter = record(entry);
    if (typeof parameter.name !== "string" || parameter.name === "") return [];
    const value = parameter.default;
    // An empty default is a real value: show it, not hide the parameter.
    if (value === "") return [{ label: parameter.name, value: "Empty" }];
    const shown = row(parameter.name, typeof value === "object" && value !== null ? JSON.stringify(value) : value, resolve);
    return [shown ?? { label: parameter.name, value: "No default" }];
  });
  if (parameters.length > 0) sections.push({ title: "Job parameters", rows: parameters });

  // The CLI adds max_concurrent_runs: 1 to every job it outputs: shown only when the YAML writes it
  // or it isn't the default 1.
  const addedByCli = fieldLines !== undefined && !("max_concurrent_runs" in fieldLines) && String(config.max_concurrent_runs) === "1";
  const limits = [
    row("Timeout", config.timeout_seconds, resolve, duration),
    addedByCli ? undefined : row("Runs at once", config.max_concurrent_runs, resolve),
  ].filter(
    (entry): entry is SettingRow => entry !== undefined,
  );
  if (limits.length > 0) sections.push({ title: "Limits", rows: limits });

  const emails = (Array.isArray(record(config.email_notifications).on_failure) ? (record(config.email_notifications).on_failure as unknown[]) : [])
    .filter(isSet)
    .map((email) => resolve(String(email)));
  const webhooks = Array.isArray(record(config.webhook_notifications).on_failure) ? (record(config.webhook_notifications).on_failure as unknown[]).length : 0;
  const failure: SettingRow[] = [
    ...(emails.length > 0 ? [{ label: emails.length === 1 ? "Email" : "Emails", value: emails.join(", "), lines: emails }] : []),
    ...(webhooks > 0 ? [{ label: "Webhooks", value: `${webhooks} webhook${webhooks === 1 ? "" : "s"}` }] : []),
  ];
  if (failure.length > 0) sections.push({ title: "On failure, tells", rows: failure });

  return { sections, alsoSet: [] };
}
