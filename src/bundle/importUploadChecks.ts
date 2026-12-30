/**
 * Imports of local modules that `bundle deploy` doesn't upload (#480). `bundle validate` and
 * deploy pass, and the run then fails with "No module named 'helpers'", unless something else
 * brings the module. What could bring one has no end: a package, the cluster, another job, code
 * that runs first. So nothing here tries to tell, and the finding is a note, not a warning (#1435).
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { issueLocation } from "./issueParts.js";
import type { InspectorIssue } from "./issues.js";
import type { LocalImports } from "./localImports.js";
import type { SyncExclusion } from "./syncRules.js";
import { notDeployedWords, syncExclusionIssue } from "./uploadChecks.js";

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
  exclusionOf: (file: string) => SyncExclusion | undefined,
  bundleRoot: string,
): InspectorIssue[] {
  if (!found) return [];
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
          severity: "info",
          kind: issue.kind,
          title: `${notDeployedWords(shown, missing, bundleRoot)}. Unless something else brings it to the run, this import may fail.`,
          fixHint: `${issue.fixHint} Nothing to do if the run gets it another way, such as from an installed package.`,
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
