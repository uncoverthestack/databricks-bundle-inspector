import { environmentLocation, keyOf, locator, type SourceFile } from "./jobStructure.js";
import { own } from "./ownKeys.js";
import type { YamlLocation } from "./sourceLocations.js";

/**
 * Clusters on a Databricks Runtime, and jobs on a serverless environment version, near or past
 * end of support (issues 485 and 1345).
 *
 * `bundle validate` and `bundle deploy` don't read `spark_version`. Past end of support a
 * cluster still starts (live, CLI v1.27.0, 2026-11-23: 12.2 LTS and 13.3 LTS job clusters ran),
 * but Databricks no longer fixes the version, security included. Past end of life it is removed
 * and workloads on it fail; Databricks says 10.4 LTS and earlier have reached end of life, and
 * has announced no end-of-life date for any later version.
 *
 * The dates come from the Databricks docs, not from an API: `clusters/spark-versions` has no
 * dates, and a version it still lists may already be past end of support (13.3 LTS was).
 *
 * A serverless environment version goes the same way, in Databricks' words (docs, 2026-12-29):
 * past end of support existing jobs "will continue to run", and Databricks can remove the version
 * "at any time after support ends, without prior notice". Jobs on a removed version fail.
 */

/** When the table below was read from the docs. */
export const RUNTIME_DATES_CHECKED = "2026-11-24";

/** The docs pages the table comes from. */
export const RUNTIME_DATES_SOURCES = [
  "https://docs.databricks.com/aws/en/release-notes/runtime/",
  "https://docs.databricks.com/aws/en/release-notes/runtime/eos",
] as const;

export interface RuntimeRelease {
  lts: boolean;
  /** End of support, as YYYY-MM-DD. Not set while Databricks hasn't given one (19). */
  endOfSupport?: string;
  /** End of life, as YYYY-MM-DD, once Databricks announces it. None is announced for 10.5 and later. */
  endOfLife?: string;
}

/** By version as Databricks writes it: "18" is 18 LTS (`18.x-scala2.13`), "15.4" is 15.4 LTS (`15.4.x-...`). */
export const RUNTIME_RELEASES: Readonly<Record<string, RuntimeRelease>> = {
  "19": { lts: false },
  "18": { lts: true, endOfSupport: "2029-06-10" },
  "18.2": { lts: false, endOfSupport: "2026-11-05" },
  "18.1": { lts: false, endOfSupport: "2026-09-11" },
  "18.0": { lts: false, endOfSupport: "2026-07-15" },
  "17.3": { lts: true, endOfSupport: "2028-10-22" },
  "17.2": { lts: false, endOfSupport: "2026-03-16" },
  "17.1": { lts: false, endOfSupport: "2026-02-01" },
  "17.0": { lts: false, endOfSupport: "2025-12-23" },
  "16.4": { lts: true, endOfSupport: "2028-05-09" },
  "16.3": { lts: false, endOfSupport: "2025-09-30" },
  "16.2": { lts: false, endOfSupport: "2025-08-05" },
  "16.1": { lts: false, endOfSupport: "2025-06-20" },
  "16.0": { lts: false, endOfSupport: "2025-05-11" },
  "15.4": { lts: true, endOfSupport: "2027-08-19" },
  "15.3": { lts: false, endOfSupport: "2025-01-07" },
  "15.2": { lts: false, endOfSupport: "2025-01-07" },
  "15.1": { lts: false, endOfSupport: "2024-10-30" },
  "15.0": { lts: false, endOfSupport: "2024-05-31" },
  "14.3": { lts: true, endOfSupport: "2027-02-01" },
  "14.2": { lts: false, endOfSupport: "2024-11-05" },
  "14.1": { lts: false, endOfSupport: "2025-02-12" },
  "14.0": { lts: false, endOfSupport: "2024-03-11" },
  "13.3": { lts: true, endOfSupport: "2026-08-22" },
  "13.2": { lts: false, endOfSupport: "2024-01-06" },
  "13.1": { lts: false, endOfSupport: "2023-12-01" },
  "13.0": { lts: false, endOfSupport: "2023-10-14" },
  "12.2": { lts: true, endOfSupport: "2026-03-01" },
  "12.1": { lts: false, endOfSupport: "2023-07-18" },
  "12.0": { lts: false, endOfSupport: "2023-06-15" },
  "11.3": { lts: true, endOfSupport: "2025-10-19" },
  "11.2": { lts: false, endOfSupport: "2023-03-07" },
  "11.1": { lts: false, endOfSupport: "2023-01-27" },
  "11.0": { lts: false, endOfSupport: "2022-12-16" },
  "10.5": { lts: false, endOfSupport: "2022-11-04" },
};

/** When the table below was read from the docs. */
export const ENVIRONMENT_DATES_CHECKED = "2026-12-29";

/** End of support, as YYYY-MM-DD, by serverless environment version. The docs page is in runtimeDocs.ts. */
export const ENVIRONMENT_VERSIONS: Readonly<Record<string, string>> = {
  "6": "2029-09-03",
  "5": "2029-02-25",
  "4": "2028-08-13",
  "3": "2028-06-13",
  "2": "2027-11-21",
  "1": "2027-03-12",
};

/** A hint starts this many days before end of support: a month, so a far-off date is not shown. */
export const HINT_DAYS_BEFORE = 30;

const DAY = 24 * 60 * 60 * 1000;

/** The version a `spark_version` names: `15.4.x-photon-scala2.12` is "15.4", `18.x-scala2.13` is "18". */
export function runtimeVersionOf(sparkVersion: string): string | undefined {
  const match = /^(\d+)\.(?:(\d+)\.)?x(?:-|$)/.exec(sparkVersion.trim());
  if (!match) return undefined;
  return match[2] === undefined ? match[1] : `${match[1]}.${match[2]}`;
}

/** "15.4 LTS", "18 LTS", "18.2", or the bare version when it isn't in the table. */
export function runtimeName(version: string): string {
  return RUNTIME_RELEASES[version]?.lts ? `${version} LTS` : version;
}

/** Databricks: "Databricks Runtime 10.4 LTS and earlier have reached end-of-life." */
function pastDocumentedEndOfLife(version: string): boolean {
  const [major = NaN, minor = 0] = version.split(".").map(Number);
  return major < 10 || (major === 10 && minor <= 4);
}

/** The newest LTS in the table, the one to move to. */
export function newestLts(): { version: string; endOfSupport: string } {
  const lts = Object.entries(RUNTIME_RELEASES)
    .filter(([, release]) => release.lts && release.endOfSupport)
    .sort(([, a], [, b]) => (a.endOfSupport! < b.endOfSupport! ? 1 : -1));
  const [version, release] = lts[0]!;
  return { version, endOfSupport: release.endOfSupport! };
}

export type RuntimeSupport =
  | { state: "end_of_life"; version: string; date?: string }
  | { state: "past_end_of_support"; version: string; date: string }
  | { state: "ends_soon"; version: string; date: string }
  | { state: "supported" | "unknown"; version: string; date?: string };

/** Where a version stands on `today` (YYYY-MM-DD). A version not in the table is "unknown": never guessed. */
export function runtimeSupport(version: string, today: string): RuntimeSupport {
  const release = RUNTIME_RELEASES[version];
  if (release?.endOfLife && release.endOfLife <= today) return { state: "end_of_life", version, date: release.endOfLife };
  if (!release && pastDocumentedEndOfLife(version)) return { state: "end_of_life", version };
  if (!release?.endOfSupport) return { state: release ? "supported" : "unknown", version };
  return { state: standing(release.endOfSupport, today), version, date: release.endOfSupport };
}

/** Where a version with this end of support stands on `today`. The day itself counts as past. */
function standing(endOfSupport: string, today: string): "past_end_of_support" | "ends_soon" | "supported" {
  if (endOfSupport <= today) return "past_end_of_support";
  const daysLeft = (Date.parse(endOfSupport) - Date.parse(today)) / DAY;
  return daysLeft <= HINT_DAYS_BEFORE ? "ends_soon" : "supported";
}

/**
 * Today as YYYY-MM-DD. The test runners set DATABRICKS_BUNDLE_INSPECTOR_TODAY to a fixed day,
 * so fixtures give the same findings every day; a value that isn't a date is ignored.
 */
export function todayForChecks(): string {
  const fixed = typeof process !== "undefined" ? process.env?.DATABRICKS_BUNDLE_INSPECTOR_TODAY : undefined;
  return fixed && /^\d{4}-\d{2}-\d{2}$/.test(fixed) ? fixed : new Date().toISOString().slice(0, 10);
}

export interface RuntimeSupportFinding {
  severity: "warning" | "info";
  /** `resources.clusters.x`, or `resources.jobs.x` with a task or job cluster. */
  resourceId: string;
  taskKey?: string;
  /** The job cluster's key, the task's, or the environment's, that tells two findings in a job apart. */
  subject: string;
  title: string;
  fixHint: string;
  location?: YamlLocation;
}

export interface RuntimeSupportOptions {
  /** Today as YYYY-MM-DD; the unit tests pass a fixed day. */
  today?: string;
  activeTarget?: string;
  /** The bundle's targets as written: with none picked, each one's own version is judged. */
  targets?: Record<string, unknown>;
  /** A value with `${...}` in it as the CLI would read it, or undefined when that can't be told offline. */
  resolve?: (value: string, target: string | undefined) => string | undefined;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function wording(support: RuntimeSupport): Pick<RuntimeSupportFinding, "severity" | "title" | "fixHint"> | undefined {
  const name = `Databricks Runtime ${runtimeName(support.version)}`;
  const next = newestLts();
  const moveTo = `Move to a newer runtime. The newest LTS is ${runtimeName(next.version)}, supported until ${next.endOfSupport}.`;
  switch (support.state) {
    case "end_of_life":
      return {
        severity: "warning",
        title: `${name} may be past end of life. Runs on it may fail to start.`,
        fixHint: `${moveTo} Databricks removes a version at end of life, and workloads on it fail. It lists 10.4 LTS and earlier as past end of life.`,
      };
    case "past_end_of_support":
      return {
        severity: "warning",
        title: `${name} may be past end of support and no longer gets security fixes.`,
        fixHint: `${moveTo} Support ended on ${support.date}. Clusters on it still start, but Databricks no longer fixes it.`,
      };
    case "ends_soon":
      return {
        severity: "info",
        title: `${name} is supported until ${support.date}.`,
        fixHint: `${moveTo} After ${support.date} this one gets no security fixes.`,
      };
    default:
      return undefined;
  }
}

/** What to say about a job's serverless environment, or undefined for a version with time left or not in the table. */
function environmentWording(key: string, version: string, today: string): Pick<RuntimeSupportFinding, "severity" | "title" | "fixHint"> | undefined {
  const date = own(ENVIRONMENT_VERSIONS, version);
  if (!date) return undefined;
  const state = standing(date, today);
  if (state === "supported") return undefined;
  const [newest, newestDate] = Object.entries(ENVIRONMENT_VERSIONS).sort(([, a], [, b]) => (a < b ? 1 : -1))[0]!;
  const moveTo = `Move to a newer environment_version and test the job, as its Python and packages change. The newest is ${newest}, supported until ${newestDate}.`;
  return state === "past_end_of_support"
    ? {
        severity: "warning",
        title: `Environment "${key}": serverless environment version ${version} may be past end of support. Databricks can remove it without notice.`,
        fixHint: `${moveTo} Support ended on ${date}. Jobs on it still run until Databricks removes it, and then fail.`,
      }
    : {
        severity: "info",
        title: `Environment "${key}": serverless environment version ${version} is supported until ${date}.`,
        fixHint: `${moveTo} After ${date} Databricks no longer fixes this one and can remove it.`,
      };
}

/** A resource's place in a file: `resources.<kind>.<key>`, or the same under `targets.<target>`. */
function resourceRoot(doc: unknown, kind: string, key: string, target: string | undefined) {
  const root = target ? record(record(record(doc).targets)[target]) : record(doc);
  const resource = record(record(root.resources)[kind])[key];
  const path = target ? ["targets", target, "resources", kind, key] : ["resources", kind, key];
  return resource === undefined ? undefined : { resource: record(resource), path };
}

/** A place that can hold a cluster: `resources.clusters`, a job cluster, a task, or a for-each task's inner task. */
interface ClusterPlace {
  finding: Pick<RuntimeSupportFinding, "resourceId" | "subject" | "taskKey">;
  /** The `spark_version` written here; undefined when it isn't. */
  version: unknown;
  /** The task's `job_cluster_key`; beside one, the task's own cluster is never made (#752). */
  jobClusterKey?: unknown;
  kind: "clusters" | "jobs";
  key: string;
  /** The entry of the job's list, by its key. */
  entry?: { list: "job_clusters" | "tasks"; keyField: string; key: string };
  /** From the resource or the entry to the cluster. */
  toCluster: string[];
}

/** A cluster's `spark_version`; for a variable that holds the whole cluster, a reference to that field of it. */
function sparkVersion(cluster: unknown): unknown {
  const variable = typeof cluster === "string" ? /^\s*\$\{(var\.[^${}]+)\}\s*$/.exec(cluster)?.[1] : undefined;
  return variable ? `\${${variable}.spark_version}` : record(cluster).spark_version;
}

/** Every place for a cluster in one `resources` section, the bundle's own or a target's. */
function clusterPlaces(resources: Record<string, unknown>): Map<string, ClusterPlace> {
  const places = new Map<string, ClusterPlace>();
  const add = (place: ClusterPlace) => places.set(`${place.finding.resourceId}:${place.finding.subject}`, place);
  for (const [key, cluster] of Object.entries(record(resources.clusters))) {
    add({ finding: { resourceId: `resources.clusters.${key}`, subject: key }, version: sparkVersion(cluster), kind: "clusters", key, toCluster: [] });
  }
  for (const [key, job] of Object.entries(record(resources.jobs))) {
    const resourceId = `resources.jobs.${key}`;
    for (const jobCluster of list(record(job).job_clusters)) {
      const clusterKey = record(jobCluster).job_cluster_key;
      if (typeof clusterKey !== "string") continue;
      add({
        finding: { resourceId, subject: `job_cluster:${clusterKey}` },
        version: sparkVersion(record(jobCluster).new_cluster),
        kind: "jobs",
        key,
        entry: { list: "job_clusters", keyField: "job_cluster_key", key: clusterKey },
        toCluster: ["new_cluster"],
      });
    }
    for (const task of list(record(job).tasks)) {
      const taskKey = record(task).task_key;
      if (typeof taskKey !== "string") continue;
      const entry = { list: "tasks", keyField: "task_key", key: taskKey } as const;
      add({
        finding: { resourceId, taskKey, subject: `task:${taskKey}` },
        version: sparkVersion(record(task).new_cluster),
        jobClusterKey: record(task).job_cluster_key,
        kind: "jobs",
        key,
        entry,
        toCluster: ["new_cluster"],
      });
      add({
        finding: { resourceId, taskKey, subject: `for_each:${taskKey}` },
        version: sparkVersion(record(record(record(task).for_each_task).task).new_cluster),
        kind: "jobs",
        key,
        entry,
        toCluster: ["for_each_task", "task", "new_cluster"],
      });
    }
  }
  return places;
}

/** `Target "dev": ` or `Targets "dev" and "test": `, before a sentence that isn't about the bundle's own setting. */
function targetPrefix(targets: string[]): string {
  const shown = targets.slice(0, 3).map((target) => `"${target}"`);
  if (targets.length > 3) shown.push(`${targets.length - 3} more`);
  const last = shown.pop()!;
  return shown.length === 0 ? `Target ${last}: ` : `Targets ${shown.join(", ")} and ${last}: `;
}

/**
 * Every `spark_version` in the bundle as the CLI resolved it: all-purpose clusters, job clusters,
 * and a task's own `new_cluster` (also a for-each task's inner task). Pipelines use `channel`,
 * not `spark_version`, and `existing_cluster_id` doesn't say its version, so neither is checked.
 * Also the version of each job environment that a task uses.
 *
 * With no target picked, a cluster is judged as each target deploys it (#1407): the CLI merges a
 * target's cluster into the bundle's by key, so the target's version wins where it writes one.
 */
export function findRuntimeSupportProblems(
  resources: Record<string, unknown>,
  files: SourceFile[],
  options: RuntimeSupportOptions = {},
): RuntimeSupportFinding[] {
  const today = options.today ?? todayForChecks();
  const locate = new Map(files.map((file) => [file, locator(file)]));
  const findings: RuntimeSupportFinding[] = [];

  /** The line of a place's version, or of the cluster when a variable holds all of it, in the first of these sections that writes it. */
  const locationOf = (place: ClusterPlace, sections: (string | undefined)[]): YamlLocation | undefined => {
    for (const field of [["spark_version"], []]) {
      for (const section of sections) {
        for (const file of files) {
          const at = resourceRoot(file.doc, place.kind, place.key, section);
          if (!at) continue;
          const { entry } = place;
          const index = entry ? list(at.resource[entry.list]).findIndex((one) => record(one)[entry.keyField] === entry.key) : 0;
          if (index < 0) continue;
          const found = locate.get(file)?.([...at.path, ...(entry ? [entry.list, index] : []), ...place.toCluster, ...field]);
          if (found) return found;
        }
      }
    }
    return undefined;
  };
  const versionOf = (raw: unknown, target: string | undefined): string | undefined => {
    if (typeof raw !== "string") return undefined;
    const value = raw.includes("${") ? options.resolve?.(raw, target) : raw;
    return value && !value.includes("${") ? runtimeVersionOf(value) : undefined;
  };
  const dropped = (jobClusterKey: unknown) => typeof jobClusterKey === "string" && jobClusterKey !== "";

  const bundles = clusterPlaces(resources);
  const targets = options.activeTarget ? [] : Object.entries(options.targets ?? {});
  const inTargets = new Map(targets.map(([target, settings]) => [target, clusterPlaces(record(record(settings).resources))]));
  // The bundle's own places first, in their order, then those only a target has.
  const places = new Map(bundles);
  for (const found of inTargets.values()) for (const [id, place] of found) if (!places.has(id)) places.set(id, place);
  for (const [id, place] of places) {
    const written = bundles.get(id);
    const ownVersion = dropped(written?.jobClusterKey) ? undefined : versionOf(written?.version, options.activeTarget);
    /** Each version, with the targets that deploy it; with no targets to ask, the bundle's own. */
    const versions = new Map<string, string[]>();
    if (inTargets.size === 0 && ownVersion) versions.set(ownVersion, []);
    for (const [target, found] of inTargets) {
      const change = found.get(id);
      if (dropped(change?.jobClusterKey ?? written?.jobClusterKey)) continue;
      const version = versionOf(change?.version ?? written?.version, target);
      if (version) versions.set(version, [...(versions.get(version) ?? []), target]);
    }
    let reported = 0;
    for (const [version, deployedBy] of versions) {
      const words = wording(runtimeSupport(version, today));
      if (!words) continue;
      const isOwn = version === ownVersion;
      const location = locationOf(place, isOwn ? [options.activeTarget, undefined] : [...deployedBy, undefined]);
      findings.push({
        ...place.finding,
        ...words,
        // Two old versions in two targets are two findings, so each needs a name of its own.
        ...(reported++ > 0 ? { subject: `${place.finding.subject}:${version}` } : {}),
        ...(isOwn ? {} : { title: `${targetPrefix(deployedBy)}${words.title}` }),
        ...(location ? { location } : {}),
      });
    }
  }

  for (const [jobKey, job] of Object.entries(record(resources.jobs))) {
    const resourceId = `resources.jobs.${jobKey}`;
    const keyIn = (raw: unknown) => keyOf(raw, options.activeTarget, options);
    const used = new Set(
      list(record(job).tasks).flatMap((task) => [task, record(record(task).for_each_task).task].map((one) => keyIn(record(one).environment_key))),
    );
    const environments = list(record(job).environments);
    const keys = environments.map((environment) => keyIn(record(environment).environment_key));
    for (const [index, environment] of environments.entries()) {
      const key = keys[index];
      if (key === undefined || !used.has(key)) continue;
      // The CLI doesn't merge a target's environment into the job's: both stay, under one key
      // (v1.33.0). Which one the job runs on isn't known, so neither is judged.
      if (keys.indexOf(key) !== keys.lastIndexOf(key)) continue;
      const spec = record(record(environment).spec);
      // `client` is the older name of `environment_version`.
      const field = keyIn(spec.environment_version) ? "environment_version" : "client";
      const words = environmentWording(key, keyIn(spec[field])?.trim() ?? "", today);
      if (!words) continue;
      const location = environmentLocation(files, locate, jobKey, key, ["spec", field], options);
      findings.push({ resourceId, subject: `environment:${key}`, ...words, ...(location ? { location } : {}) });
    }
  }
  return findings;
}
