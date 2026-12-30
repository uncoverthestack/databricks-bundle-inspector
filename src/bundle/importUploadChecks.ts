/**
 * Imports of local modules that `bundle deploy` doesn't upload (#480). `bundle validate` and
 * deploy pass, and the run then fails with "No module named 'helpers'". What an installed
 * package holds can't be told from the files, so when there is one the finding is a note that
 * says so, and not a warning: see {@link otherSources}.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { issueLocation } from "./issueParts.js";
import type { InspectorIssue } from "./issues.js";
import { ANOTHER_PLACE, CODE_BEFORE, installedName, SOMETHING_INSTALLED, type LocalImports } from "./localImports.js";
import type { SyncExclusion } from "./syncRules.js";
import { leftOutWords, syncExclusionIssue } from "./uploadChecks.js";

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const CLUSTER = "the cluster";

const isEmpty = (value: unknown) => value === undefined || value === null || (typeof value === "object" && Object.keys(value).length === 0);
/** Whether every setting that is given is one of these. Settings from a variable that isn't filled in may be any. */
const hasOnly = (settings: unknown, isKnown: (key: string) => boolean) =>
  isEmpty(settings) || (typeof settings === "object" && Object.entries(record(settings)).every(([key, value]) => isKnown(key) || isEmpty(value)));

/**
 * Cluster settings that say what it runs on, who may use it and what it costs. Any other may bring
 * modules or change where Python looks, as an init script, an image, a policy and
 * `spark_env_vars` can, and so may one that is new.
 */
const PLAIN_CLUSTER_SETTINGS = new Set([
  "autoscale", "autotermination_minutes", "aws_attributes", "azure_attributes", "gcp_attributes", "cluster_log_conf", "cluster_name", "custom_tags",
  "data_security_mode", "driver_instance_pool_id", "driver_node_type_flexibility", "driver_node_type_id", "enable_elastic_disk",
  "enable_local_disk_encryption", "instance_pool_id", "is_single_node", "kind", "node_type_id", "num_workers", "remote_disk_throughput",
  "runtime_engine", "single_user_name", "spark_version", "ssh_public_keys", "total_initial_remote_disk_size", "use_ml_runtime",
  "worker_node_type_flexibility", "workload_type",
]);
/** Spark settings for queries, Delta and a single node. Others can add files, such as `spark.submit.pyFiles`. */
const PLAIN_SPARK_SETTING = /^spark\.(?:sql\.|databricks\.(?:delta\.|io\.|cluster\.profile$)|master$)/;
const PLAIN_ENVIRONMENT_SETTINGS = new Set(["client", "environment_version", "dependencies", "java_dependencies"]);

const isPlainCluster = (cluster: unknown) =>
  hasOnly(cluster, (key) => key === "spark_conf" || PLAIN_CLUSTER_SETTINGS.has(key)) && hasOnly(record(cluster).spark_conf, (key) => PLAIN_SPARK_SETTING.test(key));
const isPlainEnvironment = (environment: unknown) => hasOnly(environment, (key) => PLAIN_ENVIRONMENT_SETTINGS.has(key));

/** What a list of dependencies installs, in words. One from a variable that isn't filled in may hold anything. */
const installedBy = (dependencies: unknown): string[] =>
  Array.isArray(dependencies) ? dependencies.map(installedName) : dependencies === undefined || dependencies === null ? [] : [SOMETHING_INSTALLED];

/**
 * What a task's compute may have a module from, besides the bundle's own files, in words: a
 * package, a wheel or a requirements file, or the cluster, when it is an existing one or has
 * settings that may bring one. Empty when there is nothing.
 */
export function otherSources(rawTask: unknown, rawJob: unknown): string[] {
  const task = record(rawTask);
  const job = record(rawJob);
  const clusterKey = task.job_cluster_key;
  const cluster = clusterKey === undefined
    ? task.new_cluster
    : record(list(job.job_clusters).find((each) => record(each).job_cluster_key === clusterKey)).new_cluster;
  const hasMore = task.existing_cluster_id !== undefined
    || (clusterKey !== undefined && cluster === undefined)
    || !isPlainCluster(cluster);
  // A Maven, JAR or CRAN library holds no Python modules.
  const libraries = Array.isArray(task.libraries)
    ? task.libraries.map(record).filter((library) => !["maven", "jar", "cran"].some((kind) => library[kind] !== undefined))
      .map((library) => record(library.pypi).package ?? library.whl ?? library.requirements)
    : task.libraries;
  const sources = [...installedBy(libraries), ...(hasMore ? [CLUSTER] : [])];
  if (task.environment_key === undefined) return sources;
  const environment = list(job.environments).map(record).find((each) => each.environment_key === task.environment_key);
  const spec = record(environment?.spec);
  const isElsewhere = !environment || !isPlainEnvironment(environment.spec);
  return [...sources, ...installedBy(spec.dependencies), ...(isElsewhere ? [SOMETHING_INSTALLED] : [])];
}

/** {@link otherSources} for a pipeline: its own clusters weren't tested. */
export function pipelineOtherSources(rawPipeline: unknown): string[] {
  const pipeline = record(rawPipeline);
  const libraries = list(pipeline.libraries).map(record).filter((library) => ["whl", "jar", "maven"].some((kind) => library[kind] !== undefined));
  const hasClusters = pipeline.clusters !== undefined && pipeline.clusters !== null && !(Array.isArray(pipeline.clusters) && pipeline.clusters.length === 0);
  const isElsewhere = !isPlainEnvironment(pipeline.environment) || !hasOnly(pipeline.configuration, (key) => !key.startsWith("spark.") || PLAIN_SPARK_SETTING.test(key));
  return [...installedBy(libraries.map(({ whl }) => whl)), ...installedBy(record(pipeline.environment).dependencies), ...(isElsewhere ? [SOMETHING_INSTALLED] : []), ...(hasClusters ? [CLUSTER] : [])];
}

/** `pandas, acme-mylib or the cluster`: packages by name first. */
function sourceWords(sources: readonly string[]): string {
  const places = [ANOTHER_PLACE, CLUSTER, SOMETHING_INSTALLED, CODE_BEFORE].filter((place) => sources.includes(place));
  const packages = [...new Set(sources)].filter((source) => !places.includes(source));
  const all = [...packages, ...places.map((place) => (place === SOMETHING_INSTALLED && packages.length > 0 ? "something else the run installs" : place))];
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} or ${all.at(-1)!}` : all[0]!;
}

const MAX_FOLDER_FILES = 2000;

/** Every file under a folder but Python's own cache; `undefined` when it can't all be read. */
function filesIn(folder: string): string[] | undefined {
  const files: string[] = [];
  const folders = [folder];
  try {
    for (let at = folders.pop(); at !== undefined; at = folders.pop()) {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        if (entry.name === "__pycache__") continue;
        if (entry.isDirectory()) folders.push(path.join(at, entry.name));
        else files.push(path.join(at, entry.name));
      }
      if (files.length > MAX_FOLDER_FILES) return undefined;
    }
  } catch {
    return undefined;
  }
  return files;
}

/** The finding for each local module a task or pipeline imports that deploy leaves out, one per file or package. `sources`: see {@link otherSources}. */
export function importUploadIssues(
  owner: Pick<InspectorIssue, "taskId" | "taskName" | "resourceId" | "yamlPath">,
  found: LocalImports | undefined,
  sources: readonly string[],
  exclusionOf: (file: string) => SyncExclusion | undefined,
  bundleRoot: string,
): InspectorIssue[] {
  if (!found) return [];
  const issues = new Map<string, InspectorIssue>();
  for (const { file, line, needs, afterOtherCode } of found.imports) {
    const others = [...sources, ...found.otherSources, ...(afterOtherCode ? [CODE_BEFORE] : [])];
    // A module that isn't uploaded has its own finding, at the line that imports it.
    if (exclusionOf(file)) continue;
    for (const need of needs) {
      const at = "file" in need ? need.file : need.folder;
      const missing = "file" in need ? exclusionOf(need.file) : folderExclusion(need, exclusionOf);
      if (!missing) continue;
      const shown = path.relative(bundleRoot, at).split(path.sep).join("/");
      if (!issues.has(at)) {
        const issue = syncExclusionIssue(shown, missing, bundleRoot, "file" in need ? need.file : path.join(need.folder, "**"));
        issues.set(at, {
          id: `import-not-uploaded:${owner.taskId ?? owner.resourceId}:${shown}`,
          severity: others.length > 0 ? "info" : "warning",
          ...(others.length > 0 ? {
            ...issue,
            kind: "check_incomplete",
            // The same for every task, so that a list has one line for it: what differs is in `taskHint`.
            title: `Not checked: ${leftOutWords(shown, missing, bundleRoot)}. Unless the run gets it another way, it may fail.`,
            taskHint: `It may come from ${sourceWords(others)}. To deploy the file:`,
          } : issue),
          ...owner,
          ...issueLocation(file, line),
        });
      }
      // The import fails here, before it looks for anything inside.
      break;
    }
  }
  return [...issues.values()];
}

/** Why a package's folder isn't on the workspace: none of its files is uploaded. */
function folderExclusion(need: { folder: string; init: string }, exclusionOf: (file: string) => SyncExclusion | undefined): SyncExclusion | undefined {
  const own = exclusionOf(need.init);
  if (!own) return undefined;
  const files = filesIn(need.folder);
  return files?.every((file) => exclusionOf(file)) ? own : undefined;
}
