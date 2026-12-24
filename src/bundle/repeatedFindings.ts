/**
 * One mistake in a notebook that several tasks use, listed once (#935). The checks give one
 * finding per task, which the graph needs to mark each task that would fail. A list of problems
 * would repeat the same words on the same line, so the Problems panel and the command line
 * use this first.
 *
 * Only findings about the notebook itself, whichever task runs it. Others, such as a widget a
 * task doesn't pass, are about each task and stay apart.
 *
 * A module that isn't uploaded (#480) is one mistake however many files import it, with one
 * fix, so it is listed at the first import only.
 */

import type { InspectorIssue } from "./issues.js";

/** The id prefix of findings about a path written in a notebook, in `%run` or `dbutils.notebook.run`. */
const ABOUT_THE_NOTEBOOK = "run-target:";
/** The id prefix of findings about a module that isn't uploaded. */
const ABOUT_A_MODULE = "import-not-uploaded:";

/** What findings about one module that isn't uploaded share, wherever it is imported; `undefined` for any other finding. */
export function sameModuleKey(issue: { id: string; kind?: string; title?: string }): string | undefined {
  return issue.id.startsWith(ABOUT_A_MODULE) ? JSON.stringify([issue.kind, issue.title]) : undefined;
}

/** What makes two findings the same mistake; `undefined` for one that is always listed. */
function mistakeOf(issue: InspectorIssue): string | undefined {
  const module = sameModuleKey(issue);
  if (module !== undefined) return module;
  if (!issue.file || !issue.id.startsWith(ABOUT_THE_NOTEBOOK)) return undefined;
  return JSON.stringify([issue.file, issue.line, issue.column, issue.severity, issue.kind, issue.title]);
}

/** A finding as a list shows it. With several tasks it names them all in `tasks`, and no single one. */
export type ListedFinding = InspectorIssue & { tasks?: string[] };

export function oncePerNotebookLine(issues: readonly InspectorIssue[]): ListedFinding[] {
  const listed: ListedFinding[] = [];
  const places = new Map<string, number>();
  for (const issue of issues) {
    const place = mistakeOf(issue);
    const at = place === undefined ? undefined : places.get(place);
    if (at === undefined) {
      if (place !== undefined) places.set(place, listed.length);
      listed.push(issue);
      continue;
    }
    const { taskId: _taskId, taskHint: _taskHint, taskName, tasks, ...first } = listed[at]!;
    const names = tasks ?? (taskName ? [taskName] : []);
    const all = issue.taskName ? [...names, issue.taskName] : names;
    // A pipeline has no task to name.
    listed[at] = { ...first, ...(all.length > 0 ? { tasks: all } : {}) };
  }
  return listed;
}
