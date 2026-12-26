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
import { sameModuleKey } from "../../bundle/repeatedFindings.js";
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

/**
 * The list for a job, or for the whole bundle when there is no job: the same rule as Issues. A
 * module that a deploy leaves out has one line, however many tasks import it (#1234): it opens
 * the first import, and each task's details have what is true for that task.
 */
export function buildNotCheckedItems(
  graph: GraphLike,
  jobNode: { id: string } | null | undefined,
  findings: readonly TaskIssue[],
  targetPicked: boolean,
): NotCheckedItem[] {
  const jobTaskIds = new Set(getCurrentJobTaskNodes(graph, jobNode).map((task) => task.id));
  const listed = findings.filter((issue) =>
    !jobNode ? true : issue.taskId ? jobTaskIds.has(issue.taskId) : !issue.resourceId || issue.resourceId === jobNode.id,
  );
  const groups = new Map<unknown, TaskIssue[]>();
  for (const issue of listed) {
    const key = sameModuleKey(issue) ?? issue;
    groups.set(key, [...(groups.get(key) ?? []), issue]);
  }
  return [...groups.values()]
    .map((alike) => ({ issue: alike[0]!, tasks: alike.filter(({ taskId }) => taskId).length, isJoined: alike.length > 1 }))
    .map(({ issue, tasks, isJoined }) => ({
      id: issue.id,
      group: issueGroupName(issue.kind),
      title: withoutPickTarget(issueLines(issue).main ?? ""),
      subtitle: isJoined && tasks > 1 ? `${tasks} tasks` : issue.taskName,
      taskId: isJoined ? undefined : issue.taskId,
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
      fixHint: [issue.taskHint, issue.fixHint].filter(Boolean).join(" ") || undefined,
      step: stepText(issue.kind, targetPicked, issue.id),
      file: issue.file,
      line: issue.line,
      column: issue.column,
      location: formatSourceLocation(issue.file, issue.line),
    }));
}
