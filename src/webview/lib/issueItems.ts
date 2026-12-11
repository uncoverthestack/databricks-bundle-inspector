/**
 * The list under Issues for a job, or for the whole bundle when there is no job.
 */
import { issueGroupName } from "../../bundle/issueLabels.js";
import { issueMessage } from "../../bundle/issueMessage.js";
import type { ParsedBundleConfig } from "../../bundle/graph/bundleGraph.js";
import { isVariableResolvedForTarget } from "../../bundle/targetResolution.js";
import { getCurrentJobTaskNodes, getFileStatus, type GraphLike, type TaskIssue } from "./taskIssues.js";

export interface ValidationIssue {
  message?: string;
  diagnostics?: Array<{ message?: string; path?: string; line?: number; severity?: string }>;
}

export interface IssueItem {
  id: string;
  group: string;
  title: string | undefined;
  subtitle: string | undefined;
  taskId?: string | undefined;
  severity: string | undefined;
  kind?: string;
  file?: string | undefined;
  line?: number | undefined;
  column?: number | undefined;
  fixHint?: string | undefined;
  /** The whole finding on one line, for the copied review: the list splits it in two. */
  message?: string | undefined;
  taskName?: string | undefined;
}

export function buildIssueItems(
  graph: GraphLike,
  jobNode: { id: string } | null | undefined,
  parsedBundle: ParsedBundleConfig | null | undefined,
  targetName: string | null | undefined,
  validationIssues: readonly ValidationIssue[] | null | undefined,
  inspectorIssues: readonly TaskIssue[] = [],
  // The copied review also lists the findings that belong to the whole bundle.
  { withBundleWide = false } = {},
): IssueItem[] {
  const jobTaskIds = new Set(getCurrentJobTaskNodes(graph, jobNode).map((task) => task.id));
  if (inspectorIssues.length > 0) {
    return (
      inspectorIssues
        // A job lists its own tasks' findings and its own: one that belongs to the whole bundle
        // would make every job look broken (#955). With no job this is the bundle's list.
        .filter((issue) =>
          !jobNode
            ? true
            : issue.taskId
              ? jobTaskIds.has(issue.taskId)
              : issue.resourceId === jobNode.id || (withBundleWide && !issue.resourceId),
        )
        .map((issue) => ({
          id: issue.id,
          group: issueGroupName(issue.kind),
          title: issue.detail ?? issue.title,
          // The note names its job in the title, so a second line would only repeat it.
          // A bundle-wide finding has no task name; repeating its title as the subtitle printed the message twice (#953).
          subtitle:
            issue.kind === "job_only_in_target"
              ? undefined
              : (issue.taskName ?? (issue.title !== (issue.detail ?? issue.title) ? issue.title : undefined)),
          taskId: issue.taskId,
          severity: issue.severity,
          kind: "file",
          file: issue.file,
          line: issue.line,
          column: issue.column,
          fixHint: issue.fixHint,
          message: issue.title ? issueMessage({ title: issue.title, ...(issue.detail ? { detail: issue.detail } : {}) }) : issue.detail,
          taskName: issue.taskName,
        }))
    );
  }

  const tasks = getCurrentJobTaskNodes(graph, jobNode);
  const items: IssueItem[] = [];

  for (const task of tasks) {
    for (const ref of task.taskData?.fileReferences ?? []) {
      const status = getFileStatus(ref);
      if (status.key !== "missing") continue;
      items.push({
        id: `missing-file:${task.id}:${ref.yamlPath}:${ref.path}`,
        group: "Missing Files",
        title: ref.path,
        subtitle: task.displayName,
        taskId: task.id,
        severity: "error",
      });
    }

    for (const ref of task.taskData?.libraryReferences ?? []) {
      if (!ref.isLocal || ref.exists !== false) continue;
      items.push({
        id: `missing-library:${task.id}:${ref.yamlPath}:${ref.identifier}`,
        group: "Missing Libraries",
        title: ref.identifier,
        subtitle: task.displayName,
        taskId: task.id,
        severity: "error",
      });
    }

    for (const ref of task.taskData?.variableReferences ?? []) {
      if (isVariableResolvedForTarget(parsedBundle, ref.variableName, targetName)) continue;
      items.push({
        id: `unresolved-var:${task.id}:${ref.yamlPath}:${ref.variableName}`,
        group: "Unresolved Variables",
        title: ref.variableName,
        subtitle: task.displayName,
        taskId: task.id,
        severity: "error",
      });
    }
  }

  for (const [issueIndex, issue] of (validationIssues ?? []).entries()) {
    for (const [diagnosticIndex, diagnostic] of (issue.diagnostics ?? []).entries()) {
      items.push({
        id: `validation:${issueIndex}:${diagnosticIndex}`,
        group: "Validation Diagnostics",
        title: diagnostic.message ?? issue.message ?? "Validation diagnostic",
        subtitle: diagnostic.path ? `${diagnostic.path}${diagnostic.line ? `:${diagnostic.line}` : ""}` : issue.message,
        severity: diagnostic.severity ?? "warning",
      });
    }
  }

  return items;
}
