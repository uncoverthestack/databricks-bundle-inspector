/**
 * Local files a dashboard, alert or app points to (#960). With a real target, `bundle validate`
 * stops when one is missing (CLI mutators translate_paths_dashboards.go, load_dbalert_files.go,
 * translate_paths_apps.go); the structural preview stops before those run, so without this it
 * says nothing for a bundle that can't deploy.
 */

import { statSync } from "node:fs";
import path from "node:path";
import type { BundleGraph, BundleGraphNode } from "./graph/bundleGraph.js";
import type { InspectorIssue } from "./analysis/findings.js";
import { issueLocation } from "./issueParts.js";

const FIELDS: ReadonlyArray<{ group: string; field: string; folder: boolean; what: string }> = [
  { group: "dashboards", field: "file_path", folder: false, what: "dashboard" },
  { group: "alerts", field: "file_path", folder: false, what: "alert" },
  { group: "apps", field: "source_code_path", folder: true, what: "app" },
];

/** The setting that holds a resource type's local path: `file_path` for a dashboard. */
export function resourcePathField(group: string): string | undefined {
  return FIELDS.find((entry) => entry.group === group)?.field;
}

/**
 * The local file or folder a dashboard, alert or app names, whether or not it is there. The path is
 * counted from the YAML file it is written in. The preview prints it as written. With a target the
 * CLI prints it counted from the bundle folder, or from the sync root for a dashboard (live, CLI
 * v1.33.0, #1184), so there the YAML's own value is used, and none when it isn't known.
 */
export function resourcePath(node: BundleGraphNode) {
  const spec = FIELDS.find((entry) => entry.group === node.resourceGroup);
  if (!spec || node.writtenPath === null) return undefined;
  const written = node.writtenPath?.value ?? (node.data as Record<string, unknown> | undefined)?.[spec.field];
  // A path from `/` is a workspace path, and `${...}` can't be filled in here.
  if (typeof written !== "string" || !written || written.includes("${") || written.startsWith("/") || path.isAbsolute(written)) return undefined;
  const yamlFile = node.writtenPath?.file ?? node.fieldFiles?.[spec.field] ?? node.sourceFile;
  return yamlFile ? { spec, written, yamlFile, resolvedPath: path.resolve(path.dirname(yamlFile), written) } : undefined;
}

export function resourcePathIssues(graph: BundleGraph): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  for (const node of graph.nodes) {
    const own = resourcePath(node);
    if (!own) continue;
    const { spec, written, yamlFile } = own;
    const stat = statSync(own.resolvedPath, { throwIfNoEntry: false });
    const wrongKind = stat && (spec.folder ? !stat.isDirectory() : !stat.isFile());
    if (stat && !wrongKind) continue;
    issues.push({
      id: `missing-file:${node.id}:${spec.field}`,
      severity: "error",
      kind: "missing_file",
      title: !stat
        ? spec.folder ? "Folder not found" : "File not found"
        : spec.folder ? "Not a folder" : "Not a file",
      detail: written,
      resourceId: node.id,
      yamlPath: `${node.id}.${spec.field}`,
      fixHint: spec.folder
        ? `Create the folder or update the ${spec.what}'s ${spec.field}.`
        : `Create the file or update the ${spec.what}'s ${spec.field}.`,
      ...issueLocation(yamlFile, node.fieldLines?.[spec.field] ?? node.sourceLine),
    });
  }
  return issues;
}
