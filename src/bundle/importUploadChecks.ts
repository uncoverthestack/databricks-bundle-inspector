/**
 * Imports of local modules that `bundle deploy` doesn't upload (#480). `bundle validate` and
 * deploy pass, and the run then fails with "No module named 'helpers'". What an installed
 * package holds can't be told from the files, so when there is one the finding is a note that
 * says so, and not a warning: see {@link mayInstall}.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { issueLocation } from "./issueParts.js";
import type { InspectorIssue } from "./issues.js";
import type { LocalImports } from "./localImports.js";
import type { SyncExclusion } from "./syncRules.js";
import { syncExclusionIssue } from "./uploadChecks.js";

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Whether a list has anything in it. A variable that isn't filled in may. */
const hasItems = (value: unknown): boolean => value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);

/**
 * Whether a task's compute may have modules the bundle's files don't show: from a package, a
 * wheel or a requirements file, an existing cluster, a cluster policy, an init script or an image.
 */
export function mayInstall(rawTask: unknown, rawJob: unknown): boolean {
  const task = record(rawTask);
  const job = record(rawJob);
  if (task.existing_cluster_id !== undefined) return true;
  const clusterKey = task.job_cluster_key;
  const cluster = clusterKey === undefined
    ? task.new_cluster
    : record(list(job.job_clusters).find((each) => record(each).job_cluster_key === clusterKey)).new_cluster;
  if (clusterKey !== undefined && cluster === undefined) return true;
  if (["init_scripts", "docker_image", "policy_id"].some((field) => record(cluster)[field] !== undefined)) return true;
  // A Maven, JAR or CRAN library holds no Python modules.
  const isForPython = (library: unknown) => !["maven", "jar", "cran"].some((kind) => record(library)[kind] !== undefined);
  if (Array.isArray(task.libraries) ? task.libraries.some(isForPython) : hasItems(task.libraries)) return true;
  if (task.environment_key === undefined) return false;
  const environment = list(job.environments).map(record).find((each) => each.environment_key === task.environment_key);
  if (!environment) return true;
  const spec = record(environment.spec);
  return ["project_environment", "base_environment", "image_uri"].some((field) => spec[field] !== undefined) || hasItems(spec.dependencies);
}

/** {@link mayInstall} for a pipeline: its own clusters weren't tested. */
export function pipelineMayInstall(rawPipeline: unknown): boolean {
  const pipeline = record(rawPipeline);
  return hasItems(pipeline.clusters)
    || list(pipeline.libraries).some((library) => ["whl", "jar", "maven"].some((kind) => record(library)[kind] !== undefined))
    || hasItems(record(pipeline.environment).dependencies);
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

/** The finding for each local module a task or pipeline imports that deploy leaves out, one per file or package. `installs`: see {@link mayInstall}. */
export function importUploadIssues(
  owner: Pick<InspectorIssue, "taskId" | "taskName" | "resourceId" | "yamlPath">,
  found: LocalImports | undefined,
  installs: boolean,
  exclusionOf: (file: string) => SyncExclusion | undefined,
  bundleRoot: string,
): InspectorIssue[] {
  if (!found) return [];
  const isKnown = !installs && !found.mayComeFromElsewhere;
  const issues = new Map<string, InspectorIssue>();
  for (const { file, line, needs } of found.imports) {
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
          severity: isKnown ? "warning" : "info",
          ...(isKnown ? issue : {
            kind: "check_incomplete",
            title: `Not checked: "${shown}" isn't deployed, and the run may get it another way, such as from a package.`,
            fixHint: `If nothing else brings it, the run may fail. ${issue.fixHint}`,
          }),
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
