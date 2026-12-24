/**
 * Imports of local modules that `bundle deploy` doesn't upload (#480). `bundle validate` and
 * deploy pass, and the run then fails with "No module named 'helpers'". Nothing is said when
 * the module may come from somewhere else: see {@link mayInstall}.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { issueLocation } from "./issueParts.js";
import type { InspectorIssue } from "./issues.js";
import { importName, packageNames, type LocalImports } from "./localImports.js";
import type { SyncExclusion } from "./syncRules.js";
import { syncExclusionIssue } from "./uploadChecks.js";

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The packages a task's compute installs, as import names. `undefined` when something the files
 * don't show may be installed: a wheel or requirements file, which may hold the very module that
 * isn't uploaded, an existing cluster, a cluster policy, an init script or an image.
 */
export function mayInstall(rawTask: unknown, rawJob: unknown): string[] | undefined {
  const task = record(rawTask);
  const job = record(rawJob);
  if (task.existing_cluster_id !== undefined) return undefined;
  const names: string[] = [];
  const clusterKey = task.job_cluster_key;
  const cluster = clusterKey === undefined
    ? task.new_cluster
    : record(list(job.job_clusters).find((each) => record(each).job_cluster_key === clusterKey)).new_cluster;
  if (clusterKey !== undefined && cluster === undefined) return undefined;
  if (["init_scripts", "docker_image", "policy_id"].some((field) => record(cluster)[field] !== undefined)) return undefined;

  const requirements: unknown[] = [];
  for (const library of list(task.libraries)) {
    const { pypi, maven, jar, cran } = record(library);
    if (pypi !== undefined) requirements.push(record(pypi).package);
    else if (maven === undefined && jar === undefined && cran === undefined) return undefined;
  }
  if (task.environment_key !== undefined) {
    const environment = list(job.environments).map(record).find((each) => each.environment_key === task.environment_key);
    if (!environment) return undefined;
    const spec = record(environment.spec);
    if (["project_environment", "base_environment", "image_uri"].some((field) => spec[field] !== undefined)) return undefined;
    requirements.push(...list(spec.dependencies));
  }
  for (const requirement of requirements) {
    const found = typeof requirement === "string" ? packageNames(requirement) : undefined;
    if (!found) return undefined;
    names.push(...found);
  }
  return names;
}

/** {@link mayInstall} for a pipeline: its own clusters weren't tested, and a wheel may have the module. */
export function pipelineMayInstall(rawPipeline: unknown): string[] | undefined {
  const pipeline = record(rawPipeline);
  if (list(pipeline.clusters).length > 0 || list(pipeline.libraries).some((library) => ["whl", "jar", "maven"].some((kind) => record(library)[kind] !== undefined))) return undefined;
  const found = list(record(pipeline.environment).dependencies).map((dependency) => (typeof dependency === "string" ? packageNames(dependency) : undefined));
  return found.every((names) => names !== undefined) ? found.flat() : undefined;
}

/**
 * Whether one of these packages may bring the module: `acme-mylib` is often where `mylib` comes
 * from, and `PyYAML` is where `yaml` does. A package's name doesn't say what is in it, so the
 * module's name as whole words in it is enough to say nothing.
 */
function mayBring(packages: readonly string[], module: string): boolean {
  const asWords = new RegExp(`(?:^|_)(?:py)?${importName(module)}(?:_|$)`);
  return packages.some((name) => asWords.test(name));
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

/** The finding for each local module a task or pipeline imports that deploy leaves out, one per file or package. */
export function importUploadIssues(
  owner: Pick<InspectorIssue, "taskId" | "taskName" | "resourceId" | "yamlPath">,
  found: LocalImports | undefined,
  installed: readonly string[] | undefined,
  exclusionOf: (file: string) => SyncExclusion | undefined,
  bundleRoot: string,
): InspectorIssue[] {
  if (!found || !installed) return [];
  const packages = [...installed, ...found.installs];
  const issues = new Map<string, InspectorIssue>();
  for (const { file, line, topName, needs } of found.imports) {
    // A module that isn't uploaded has its own finding, at the line that imports it.
    if ((topName !== undefined && mayBring(packages, topName)) || exclusionOf(file)) continue;
    for (const need of needs) {
      const at = "file" in need ? need.file : need.folder;
      const missing = "file" in need ? exclusionOf(need.file) : folderExclusion(need, exclusionOf);
      if (!missing) continue;
      const shown = path.relative(bundleRoot, at).split(path.sep).join("/");
      if (!issues.has(at)) {
        issues.set(at, {
          id: `import-not-uploaded:${owner.taskId ?? owner.resourceId}:${shown}`,
          severity: "warning",
          ...syncExclusionIssue(shown, missing, bundleRoot, "file" in need ? need.file : path.join(need.folder, "**")),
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
