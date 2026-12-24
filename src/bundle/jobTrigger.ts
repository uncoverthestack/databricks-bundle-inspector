import { describeCronExpression } from "./graph/cronDescription.js";

/**
 * What starts a job, in words (issue 733). `short` is the few words on the overview box: never a
 * table name, a path or a raw cron. `full` and `detail` are for the job's details.
 */
export interface JobTriggerWords {
  /** "Schedule" for `schedule`, else "Trigger"; "Stored in" for a secret scope's backend (issue 571), "Secrets" for a schema's (issue 1097). */
  label: "Schedule" | "Trigger" | "Sync" | "Stored in" | "Secrets";
  short: string;
  full: string;
  /** The raw cron, tables, wait settings, or one description per trigger in a list. */
  detail?: string[];
  /** A job's SQL condition in words (issue 737): what must be true before the run goes ahead. */
  condition?: string[];
}

interface JobTriggerFields {
  schedule?: unknown;
  continuous?: unknown;
  /** A list of trigger settings; see triggerListWords. */
  triggers?: unknown;
  /** One trigger: periodic, table_update, file_arrival, model or job_completion. */
  trigger?: unknown;
}

/** Longer than this, a schedule's words leave the box and it says "Scheduled". */
const SHORT_MAX = 32;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

const paused = (value: unknown) => value === "PAUSED";
const isReference = (value: unknown) => typeof value === "string" && /^\$\{[^}]+\}$/.test(value);

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string" && name.trim() !== "") : [];
}

function withPause(words: Omit<JobTriggerWords, "short" | "full"> & { short: string; full: string }, isPaused: boolean): JobTriggerWords {
  return isPaused ? { ...words, short: `${words.short} · Paused`, full: `${words.full} (paused)` } : words;
}

/**
 * A Quartz schedule in words, for a job, an alert or a monitor (issues 733, 541). Too long for the
 * box, it keeps its first part ("Every hour" of "Every hour at 19 minutes 44 seconds past"); the
 * details keep it all.
 */
export function scheduleWords(cron: string, timezone: string | undefined, isPaused: boolean): JobTriggerWords {
  const words = describeCronExpression(cron);
  const described = words !== cron;
  const plain = described ? words.replace(/^Runs e/, "E") : "";
  const head = plain.split(/ at |, /)[0] ?? "";
  const short = !described ? "Scheduled" : plain.length <= SHORT_MAX ? plain : head.startsWith("Every") && head.length <= SHORT_MAX ? head : "Scheduled";
  return withPause(
    {
      label: "Schedule",
      short,
      full: described ? `${plain}${timezone ? ` (${timezone})` : ""}` : `Cron schedule${timezone ? ` (${timezone})` : ""}`,
      detail: [cron],
    },
    isPaused,
  );
}

/**
 * A schedule's or a trigger's `sql_condition` (beta, issue 737) in words: after the cron or trigger
 * fires, a saved query decides if the run goes ahead. Undefined when none is set.
 */
function conditionWords(value: unknown): string[] | undefined {
  if (!isObject(value)) return undefined;
  const query = text(value.sql_query_id);
  const file = isObject(value.file) ? text(value.file.path) : undefined;
  const source = query ? `query ${query}` : file ? `SQL file ${file}` : undefined;
  const mode = value.trigger_mode;
  const when = !source
    ? "Runs only when its SQL condition is met"
    : mode === "RESULT_VALUE_CHANGES"
      ? `Runs only when ${source}'s value changes`
      : mode === undefined || mode === "QUERY_RETURNS_ROWS"
        ? `Runs only when ${source} returns rows`
        : `Runs only when ${source} meets the configured SQL condition`;
  const warehouse = text(value.warehouse_id);
  return [when, ...(warehouse ? [`On warehouse ${warehouse}`] : [])];
}

/**
 * The job's schedule or trigger in words, with its SQL condition, or undefined when it sets none.
 * The legacy fields win over `triggers`, as before; a job with both fails deploy (issue 261).
 */
export function jobTriggerWords(job: JobTriggerFields): JobTriggerWords | undefined {
  const cron = isObject(job.schedule) ? text(job.schedule.quartz_cron_expression) : undefined;
  if (cron && isObject(job.schedule)) return oneTrigger({ schedule: job.schedule, pause_status: job.schedule.pause_status, sql_condition: job.schedule.sql_condition });
  if (isReference(job.schedule)) return { label: "Schedule", short: "Schedule unresolved", full: "Schedule is set by an unresolved reference" };
  // `continuous: {}` is still continuous: the job runs again as soon as a run ends.
  if (isObject(job.continuous)) return oneTrigger({ continuous: job.continuous, pause_status: job.continuous.pause_status });
  if (isReference(job.continuous)) return { label: "Trigger", short: "Continuous setting unresolved", full: "Continuous setting is set by an unresolved reference" };
  if (isReference(job.trigger)) return { label: "Trigger", short: "Trigger unresolved", full: "Trigger is set by an unresolved reference" };
  if (isObject(job.trigger)) {
    const words = oneTrigger(job.trigger);
    if (words) return words;
  }
  return triggerListWords(job.triggers);
}

/**
 * The `triggers` list (beta, CLI 1.13.0 and later, issue 261): a run starts when any active one
 * fires. One entry reads as that trigger; several keep their own descriptions in the details.
 */
function triggerListWords(list: unknown): JobTriggerWords | undefined {
  if (isReference(list)) {
    return { label: "Trigger", short: "Triggers unresolved", full: "Triggers are set by an unresolved reference" };
  }
  if (!Array.isArray(list) || list.length === 0) return undefined;

  const entries = list.map((entry) => isObject(entry) ? oneTrigger(entry) : undefined);
  if (entries.length === 1 && entries[0]) return entries[0];

  const allPaused = entries.every((entry) => entry?.short.endsWith(PAUSED_TAIL));
  const count = entries.length === 1 ? "1 trigger" : `${entries.length} triggers`;
  return {
    label: "Trigger",
    short: `${count}${allPaused ? PAUSED_TAIL : ""}`,
    full: allPaused ? `All ${count} are paused` : entries.length === 1 ? "1 trigger configured" : `Runs on any of ${count}`,
    detail: entries.map((entry, index) => entry
      ? [entry.full, ...(entry.detail ?? []), ...(entry.condition ?? [])].join(" · ")
      : `Trigger ${index + 1}: details unavailable`),
  };
}

const PAUSED_TAIL = " · Paused";

/** One trigger, from `trigger`, a `triggers` entry, or the job's schedule or continuous. */
function oneTrigger(trigger: Record<string, unknown>): JobTriggerWords | undefined {
  const words = triggerKindWords(trigger);
  if (!words) return undefined;
  const condition = conditionWords(trigger.sql_condition);
  if (!condition) return words;
  const head = words.short.endsWith(PAUSED_TAIL) ? words.short.slice(0, -PAUSED_TAIL.length) : words.short;
  const tail = words.short.endsWith(PAUSED_TAIL) ? PAUSED_TAIL : "";
  return { ...words, short: `${head} · if SQL condition${tail}`, condition };
}

/** "30 seconds", "5 minutes", "2 hours": whole units only, else seconds. */
function seconds(value: number): string {
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? "" : "s"}`;
  if (value >= 3600 && value % 3600 === 0) return unit(value / 3600, "hour");
  if (value >= 60 && value % 60 === 0) return unit(value / 60, "minute");
  return unit(value, "second");
}

/** The wait settings a file arrival, table update or model trigger can have, as detail lines. */
function waitLines(config: Record<string, unknown>, what: string): string[] {
  const lines: string[] = [];
  const quiet = config.wait_after_last_change_seconds;
  const gap = config.min_time_between_triggers_seconds;
  if (typeof quiet === "number" && quiet > 0) lines.push(`Waits until no ${what} for ${seconds(quiet)}`);
  if (typeof gap === "number" && gap > 0) lines.push(`At least ${seconds(gap)} between trigger firings`);
  return lines;
}

function withDetail(words: JobTriggerWords, detail: string[]): JobTriggerWords {
  return detail.length > 0 ? { ...words, detail } : words;
}

const MODEL_CONDITIONS = new Map<unknown, string>([
  ["MODEL_CREATED", "When a model is created"],
  ["MODEL_VERSION_READY", "When a model version is ready"],
  ["MODEL_ALIAS_SET", "When an alias is set on a model version"],
]);

const JOB_COMPLETION_STATUS = new Map<unknown, [string, string]>([
  ["SUCCESS", ["succeeds", "succeed"]],
  ["FAILED", ["fails", "fail"]],
  ["DONE", ["finishes", "finish"]],
]);

// The CLI's enum validation compares values exactly.
const PERIODIC_UNITS = new Set(["MINUTES", "HOURS", "DAYS", "WEEKS"]);

function triggerKindWords(trigger: Record<string, unknown>): JobTriggerWords | undefined {
  const isPaused = paused(trigger.pause_status);

  if (isObject(trigger.schedule)) {
    const cron = text(trigger.schedule.quartz_cron_expression);
    if (cron) return scheduleWords(cron, text(trigger.schedule.timezone_id), isPaused);
  }
  if (isObject(trigger.continuous)) {
    return withPause({ label: "Trigger", short: "Continuous", full: "Runs continuously" }, isPaused);
  }
  if (isObject(trigger.periodic)) {
    const interval = trigger.periodic.interval;
    const unit = trigger.periodic.unit;
    if (typeof interval === "number" && Number.isInteger(interval) && interval > 0 && typeof unit === "string" && PERIODIC_UNITS.has(unit)) {
      const lower = unit.toLowerCase();
      const words = `Every ${interval === 1 ? lower.replace(/s$/, "") : `${interval} ${lower}`}`;
      return withPause({ label: "Trigger", short: words, full: words }, isPaused);
    }
    return withPause({ label: "Trigger", short: "Periodic trigger", full: "Periodic trigger (interval or unit unavailable)" }, isPaused);
  }
  if (isObject(trigger.table_update) || isObject(trigger.table)) {
    const config = isObject(trigger.table_update) ? trigger.table_update : (trigger.table as Record<string, unknown>);
    const tables = names(isObject(trigger.table_update) ? trigger.table_update.table_names : undefined);
    const list = tables.length > 0 ? tables : names(isObject(trigger.table) ? trigger.table.table_names : undefined);
    const condition = config.condition;
    const full =
      list.length === 0
        ? "When a table is updated"
        : list.length === 1
          ? "When 1 table is updated"
          : condition === "ALL_UPDATED"
            ? `When all ${list.length} tables are updated`
            : condition === "ANY_UPDATED"
              ? `When any of ${list.length} tables is updated`
              : `When ${list.length} tables are updated`;
    return withPause(withDetail({ label: "Trigger", short: "On table update", full }, [...list, ...waitLines(config, "table updates")]), isPaused);
  }
  if (isObject(trigger.file_arrival)) {
    const url = text(trigger.file_arrival.url);
    return withPause(
      withDetail({ label: "Trigger", short: "On file arrival", full: "When new files arrive" }, [...(url ? [url] : []), ...waitLines(trigger.file_arrival, "file activity")]),
      isPaused,
    );
  }
  if (isObject(trigger.model)) {
    const model = trigger.model;
    const full = MODEL_CONDITIONS.get(model.condition) ?? "When a model changes";
    const name = text(model.securable_name);
    const aliases = names(model.aliases);
    const detail = [...(name ? [name] : []), ...(aliases.length > 0 ? [`Aliases: ${aliases.join(", ")}`] : []), ...waitLines(model, "model updates")];
    return withPause(withDetail({ label: "Trigger", short: "On model update", full }, detail), isPaused);
  }
  if (isObject(trigger.job_completion)) {
    const jobs = (Array.isArray(trigger.job_completion.jobs) ? trigger.job_completion.jobs : []).filter(isObject);
    // The CLI schema: "Defaults to SUCCESS."
    const status = trigger.job_completion.if_status;
    const [one, many] = JOB_COMPLETION_STATUS.get(status === undefined ? "SUCCESS" : status)
      ?? ["completes with the configured status", "complete with the configured status"];
    const full = jobs.length === 1 ? `When 1 other job ${one}` : jobs.length > 1 ? `When all ${jobs.length} other jobs ${many}` : `When other jobs ${many}`;
    const ids = jobs.flatMap((entry) => {
      const id = text(entry.job_id);
      const workspace = text(entry.workspace_id);
      if (!id) return [];
      return [`Job ${id}${workspace ? ` (workspace ${workspace})` : ""}`];
    });
    return withPause(withDetail({ label: "Trigger", short: "After other jobs", full }, ids), isPaused);
  }
  if (["periodic", "schedule", "continuous", "file_arrival", "table_update", "table", "model", "job_completion"].some((kind) => isReference(trigger[kind]))) {
    return withPause({ label: "Trigger", short: "Trigger unresolved", full: "Trigger settings are set by an unresolved reference" }, isPaused);
  }
  return undefined;
}

/**
 * The bundle's own jobs a job waits for with `job_completion`, in `trigger` or in the `triggers`
 * list, by key and once each (issue 1215). Only a `${resources.jobs.<key>.id}` reference says which.
 */
export function jobsWaitedFor(job: Record<string, unknown> | undefined): string[] {
  const triggers = [job?.trigger, ...(Array.isArray(job?.triggers) ? job.triggers : [])].filter(isObject);
  const keys = triggers.flatMap(({ job_completion: completion }) => {
    const jobs = isObject(completion) && Array.isArray(completion.jobs) ? completion.jobs.filter(isObject) : [];
    return jobs.flatMap(({ job_id: id }) => (typeof id === "string" ? (/^\$\{resources\.jobs\.([^.}]+)\.id\}$/.exec(id.trim())?.[1] ?? []) : []));
  });
  return [...new Set(keys)];
}

/**
 * Names for a secret scope's `backend_type`; the CLI schema allows DATABRICKS and AZURE_KEYVAULT.
 * A Map, so a value such as `__proto__` or `constructor` finds nothing.
 */
const SCOPE_BACKENDS = new Map<string, string>([["AZURE_KEYVAULT", "Azure Key Vault"]]);

/**
 * Where a bundle secret scope keeps its secrets (issue 571), when not in Databricks. A value
 * without a name here shows as written, in quotes, so a new backend still gets a label and an
 * invalid one doesn't look valid: `"Azure Key Vault"` or `" DATABRICKS"` is not read as a real
 * backend. Matched exactly, as the CLI's enum check does: `azure_keyvault` gets a CLI warning.
 * A value the preview leaves as a variable says nothing.
 */
export function scopeBackendWords(scope: { backend_type?: unknown; keyvault_metadata?: unknown }): JobTriggerWords | undefined {
  const written = typeof scope.backend_type === "string" ? scope.backend_type : "";
  if (!written || written.includes("${") || written === "DATABRICKS") return undefined;
  const name = SCOPE_BACKENDS.get(written) ?? JSON.stringify(written);
  const dns = isObject(scope.keyvault_metadata) ? text(scope.keyvault_metadata.dns_name) : undefined;
  return { label: "Stored in", short: name, full: name, ...(dns && !dns.includes("${") ? { detail: [dns] } : {}) };
}

/**
 * A schema that keeps its secrets in an outside secret store (issue 1097). Which store it is, the
 * bundle can't say: it only names a connection, and connections aren't a bundle resource. Only the
 * CLI schema's exact value counts; any other one, or a variable, says nothing.
 */
export function schemaSecretWords(schema: { secret_storage?: unknown }): JobTriggerWords | undefined {
  const storage = schema.secret_storage;
  if (!isObject(storage) || storage.storage_type !== "STORAGE_TYPE_EXTERNAL") return undefined;
  const connection = text(storage.connection_name);
  return {
    label: "Secrets",
    short: "outside secret store",
    full: "Kept in an outside secret store",
    ...(connection && !connection.includes("${") ? { detail: [`Connection: ${connection}`] } : {}),
  };
}

/** A synced table's sync mode (issue 737), from the CLI schema's description of scheduling_policy. */
const SYNC_MODES: Record<string, { short: string; full: string }> = {
  CONTINUOUS: { short: "Continuous", full: "Keeps running and applies source changes as they happen" },
  TRIGGERED: { short: "Triggered", full: "Applies source changes each time its pipeline is run" },
  SNAPSHOT: { short: "Snapshot", full: "Copies the whole source table each time its pipeline is run" },
};

export function syncModeWords(policy: unknown): JobTriggerWords | undefined {
  const mode = typeof policy === "string" ? SYNC_MODES[policy.trim().toUpperCase()] : undefined;
  return mode && { label: "Sync", ...mode };
}

/**
 * A materialization set's schedules (issue 737), one per feature. The cron's format isn't stated
 * (the schema's example has 5 fields, Quartz has 6 or 7), so it is shown as written, never in words.
 */
export function featureScheduleWords(features: unknown): JobTriggerWords | undefined {
  const rows = (Array.isArray(features) ? features : []).flatMap((entry) => {
    if (!isObject(entry)) return [];
    const name = text(entry.feature_name) ?? "feature";
    const cron = isObject(entry.cron_schedule_trigger) ? entry.cron_schedule_trigger : undefined;
    if (cron) {
      const derived = text(cron.mode)?.toUpperCase() === "DERIVED";
      const expression = text(cron.cron_expression);
      const zone = text(cron.timezone_id);
      const when = derived ? "schedule set by Databricks" : expression ? `${expression}${zone ? ` (${zone})` : ""}` : undefined;
      if (!when) return [];
      return [{ line: `${name}: ${when}${cron.paused === true ? " (paused)" : ""}`, short: "Scheduled", paused: cron.paused === true }];
    }
    if (isObject(entry.table_trigger)) return [{ line: `${name}: when its source table changes`, short: "On table update", paused: false }];
    return [];
  });
  if (rows.length === 0) return undefined;
  const shorts = new Set(rows.map((row) => row.short));
  const allPaused = rows.every((row) => row.paused);
  return {
    label: "Schedule",
    short: `${shorts.size === 1 ? rows[0]!.short : "Scheduled"}${allPaused ? " · Paused" : ""}`,
    full: rows.length === 1 ? "1 feature with a schedule" : `${rows.length} features with a schedule`,
    detail: rows.map((row) => row.line),
  };
}
