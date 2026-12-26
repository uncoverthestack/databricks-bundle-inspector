/**
 * The list under Issues for a job, or for the whole bundle when there is no job.
 */
import { issueGroupName } from "../../bundle/issueLabels.js";
import { issueLines, issueMessage } from "../../bundle/issueMessage.js";
import type { ParsedBundleConfig } from "../../bundle/graph/bundleGraph.js";
import { getCurrentJobTaskNodes, type GraphLike, type TaskIssue } from "./taskIssues.js";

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
        .map((issue) => ({ issue, lines: issueLines(issue) }))
        .map(({ issue, lines }) => ({
          id: issue.id,
          group: issueGroupName(issue.kind),
          title: lines.main,
          // The note names its job in the title, so a second line would only repeat it.
          // A bundle-wide finding has no task name; repeating its title as the subtitle printed the message twice (#953).
          subtitle:
            issue.kind === "job_only_in_target"
              ? undefined
              : issue.taskName === undefined
                ? lines.other
                : // The group's name says what a label says, so only a detail goes after the task.
                  [issue.taskName, lines.other === issue.detail ? lines.other : undefined].filter(Boolean).join(" · "),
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

  // No finding from the inspector: the bundle is clean, so no recount of files, libraries
  // or variables, which the checks may have ruled fine (#1066).
  const items: IssueItem[] = [];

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
