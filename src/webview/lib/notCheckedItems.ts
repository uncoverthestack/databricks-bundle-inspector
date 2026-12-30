/**
 * The graph's Not checked list and a task's Not checked rows (#979): what the inspector
 * couldn't look at, apart from Issues, with no severity, each with what the user can do.
 */
import { issueGroupName } from "../../bundle/issueLabels.js";
import { issueLines } from "../../bundle/issueMessage.js";
import {
  NOT_CHECKED_STEP_TEXT,
  notCheckedStep,
  notCheckedSubject,
  withoutPickTarget,
} from "../../bundle/notCheckedFindings.js";
import type { IssueItem } from "./issueItems.js";
import { formatSourceLocation, getCurrentJobTaskNodes, type GraphLike, type TaskIssue } from "./taskIssues.js";

export interface NotCheckedItem extends IssueItem {
  /** What the user can do, when a step is confirmed to work. */
  step?: string | undefined;
}

const stepText = (kind: string | undefined, targetPicked: boolean, id?: string): string | undefined => {
  const step = notCheckedStep(kind, targetPicked, id);
  return step ? NOT_CHECKED_STEP_TEXT[step] : undefined;
};

/** The list for a job, or for the whole bundle when there is no job: the same rule as Issues. */
export function buildNotCheckedItems(
  graph: GraphLike,
  jobNode: { id: string } | null | undefined,
  findings: readonly TaskIssue[],
  targetPicked: boolean,
): NotCheckedItem[] {
  const jobTaskIds = new Set(getCurrentJobTaskNodes(graph, jobNode).map((task) => task.id));
  return findings
    .filter((issue) =>
      !jobNode ? true : issue.taskId ? jobTaskIds.has(issue.taskId) : !issue.resourceId || issue.resourceId === jobNode.id,
    )
    .map((issue) => ({
      id: issue.id,
      group: issueGroupName(issue.kind),
      title: withoutPickTarget(issueLines(issue).main ?? ""),
      subtitle: issue.taskName,
      taskId: issue.taskId,
      severity: undefined,
      kind: "notChecked",
      file: issue.file,
      line: issue.line,
      column: issue.column,
      step: stepText(issue.kind, targetPicked, issue.id),
    }));
}

export interface TaskNotChecked {
  id: string;
  /** What wasn't checked, named: `Parameters not checked`. */
  subject: string;
  title: string;
  fixHint?: string | undefined;
  step?: string | undefined;
  file: string | undefined;
  line: number | undefined;
  column: number | undefined;
  location: string | null;
}

/** What wasn't checked on one task, for its details. */
export function taskNotChecked(
  taskId: string,
  findings: readonly TaskIssue[],
  targetPicked: boolean,
): TaskNotChecked[] {
  return findings
    .filter((issue) => issue.taskId === taskId)
    .map((issue) => ({
      id: issue.id,
      subject: notCheckedSubject(issue.kind),
      title: withoutPickTarget(issue.title ?? ""),
      fixHint: issue.fixHint,
      step: stepText(issue.kind, targetPicked, issue.id),
      file: issue.file,
      line: issue.line,
      column: issue.column,
      location: formatSourceLocation(issue.file, issue.line),
    }));
}
