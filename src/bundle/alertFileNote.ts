/**
 * A note where an alert step names an alert file of the bundle (#1175). Validate and deploy pass
 * and the file is uploaded, but the run fails with "Alert with id or folder node internal name
 * '<id>' not found" until something has read that alert once. Defining the same file under
 * `resources.alerts` changes nothing while the step still names the file; using the ID of the
 * defined alert works (live, CLI v1.33.0, serverless, 2026-12-24, 4 fresh deploys of each). The
 * bundle doesn't say whether the alert has been read before, so this is a note, not a warning.
 */
import path from "node:path";
import type { InspectorIssue } from "./analysis/findings.js";
import type { BundleGraph, BundleGraphNode, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import { relativeFrom, type AlertFile } from "./resources/task.js";

/** The bundle's own alert made from this file. The CLI counts `file_path` from the bundle folder once a target is picked. */
function definedFrom(graph: BundleGraph, file: string, bundleRoot: string): BundleGraphNode | undefined {
  return graph.nodes.find((node) => {
    const written = node.resourceGroup === "alerts" ? (node.data as { file_path?: unknown } | undefined)?.file_path : undefined;
    if (typeof written !== "string" || !written) return false;
    const yamlFile = node.fieldFiles?.file_path ?? node.sourceFile;
    return [bundleRoot, ...(yamlFile ? [path.dirname(yamlFile)] : [])].some((folder) => path.resolve(folder, written) === file);
  });
}

/** A key for the alert from its file's name. The CLI wants a key used once across all resource types. */
function freeKey(graph: BundleGraph, parsedBundle: ParsedBundleConfig, file: string): string {
  const taken = new Set(graph.nodes.flatMap((node) => /^resources\.[^.]+\.([^.]+)$/.exec(node.id)?.[1] ?? []));
  for (const target of Object.values(parsedBundle.targets ?? {})) {
    for (const group of Object.values((target as { resources?: Record<string, unknown> } | null)?.resources ?? {})) {
      for (const key of Object.keys(group ?? {})) taken.add(key);
    }
  }
  const base = path.basename(file).replace(/(\.dbalert)?\.json$/i, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "alert";
  if (!taken.has(base)) return base;
  let key = `${base}_alert`;
  for (let n = 2; taken.has(key); n++) key = `${base}_alert_${n}`;
  return key;
}

export function alertFileNote(
  graph: BundleGraph,
  parsedBundle: ParsedBundleConfig,
  task: BundleGraphNode,
  file: AlertFile,
  bundleRoot: string,
): InspectorIssue {
  const defined = definedFrom(graph, file.resolvedPath, bundleRoot);
  const key = defined ? defined.id.split(".").pop()! : freeKey(graph, parsedBundle, file.resolvedPath);
  const use = `alert_id: \${resources.alerts.${key}.id} on this task, in place of workspace_path.`;
  return {
    id: `alert-file:${task.id}:${file.yamlPath}`,
    severity: "info",
    kind: "alert_file_in_job",
    title: defined
      ? `Use the ID of alert "${key}" here: the job may not find the file.`
      : `Define "${path.basename(file.resolvedPath)}" under resources.alerts and use its ID: the job may not find the file.`,
    taskId: task.id,
    taskName: task.displayName,
    yamlPath: file.yamlPath,
    fixHint: defined
      ? `Set ${use}`
      : `Add an alert "${key}" under resources.alerts in this file, with display_name, warehouse_id and file_path: ` +
        `${relativeFrom(path.dirname(file.sourceFile), file.resolvedPath)}. Then set ${use}`,
    ...issueLocation(file.sourceFile, file.sourceLine || undefined, file.sourceColumn),
  };
}
