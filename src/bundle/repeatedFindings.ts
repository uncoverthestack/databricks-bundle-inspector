/**
 * One mistake in a notebook that several tasks use, listed once (#935). The checks give one
 * finding per task, which the graph needs to mark each task that would fail. A list of problems
 * would repeat the same words on the same line, so the Problems panel and the command line
 * use this first.
 *
 * Only findings about the notebook itself, whichever task runs it. Others, such as a widget a
 * task doesn't pass, are about each task and stay apart.
 */

import type { InspectorIssue } from "./issues.js";

/** Id prefixes of the findings about a path written in a notebook: `%run` and `%pip install -r`. */
const ABOUT_THE_NOTEBOOK = ["run-target:", "pip-requirements:"];

/** A finding as a list shows it. With several tasks it names them all in `tasks`, and no single one. */
export type ListedFinding = InspectorIssue & { tasks?: string[] };

export function oncePerNotebookLine(issues: readonly InspectorIssue[]): ListedFinding[] {
  const listed: ListedFinding[] = [];
  const places = new Map<string, number>();
  for (const issue of issues) {
    const place = issue.file && ABOUT_THE_NOTEBOOK.some((prefix) => issue.id.startsWith(prefix))
      ? JSON.stringify([issue.file, issue.line, issue.column, issue.severity, issue.kind, issue.title])
      : undefined;
    const at = place === undefined ? undefined : places.get(place);
    if (at === undefined) {
      if (place !== undefined) places.set(place, listed.length);
      listed.push(issue);
      continue;
    }
    const { taskId: _taskId, taskName, tasks, ...first } = listed[at]!;
    const names = tasks ?? (taskName ? [taskName] : []);
    listed[at] = { ...first, tasks: issue.taskName ? [...names, issue.taskName] : names };
  }
  return listed;
}
