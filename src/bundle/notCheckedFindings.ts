/**
 * The findings that say what the inspector couldn't check (#979). They are not problems in
 * the bundle, so the Problems panel, the Issues list and every count leave them out, and the
 * graph, the sidebar and the status bar show them apart, each with what the user can do.
 *
 * `file_scan_failed` and `inspector_check_failed` are not here: something that should have
 * been read wasn't, and the user may be able to fix it, so they stay problems.
 *
 * No Node modules: the webview uses this too.
 */

import { isNote } from "./issueSeverity.js";

const NOT_CHECKED_KINDS: ReadonlySet<string> = new Set([
  "path_not_checked",
  "environments_not_checked",
  "parameters_not_checked",
  "check_incomplete",
  "unknown_task_type",
  "job_only_in_target",
]);

/** Whether a finding says "this wasn't looked at", not "fix this". */
export function isNotChecked(issue: { kind?: string | undefined }): boolean {
  return issue.kind !== undefined && NOT_CHECKED_KINDS.has(issue.kind);
}

/**
 * Errors and warnings, the way the Problems panel counts them: no notes, and nothing that
 * says what wasn't checked. The telemetry's issue counts use this, so they agree (#1084).
 */
export function countProblems(issues: Iterable<{ kind?: string | undefined; severity?: string | undefined }>): number {
  let count = 0;
  for (const issue of issues) if (!isNotChecked(issue) && !isNote(issue.severity)) count++;
  return count;
}

/** What the user can do about something that wasn't checked. */
export type NotCheckedStep = "pick_target" | "run_only" | "unsupported" | "fix_line";

export const NOT_CHECKED_STEP_TEXT: Record<NotCheckedStep, string> = {
  pick_target: "Pick a target",
  run_only: "Nothing to do; only a run shows this",
  unsupported: "Nothing to do; the inspector doesn't support it yet",
  fix_line: "Fix this line to check it",
};

/** The id prefix of a parameters_not_checked finding caused by a widget read that doesn't parse (#1020). */
export const UNREADABLE_READ_ID = "parameters-unreadable:";

/**
 * The next step for a finding, or `undefined` when none is confirmed to work: a variable that
 * stays unresolved with a target picked, and upload or sync rules that couldn't be checked.
 */
export function notCheckedStep(kind: string | undefined, targetPicked: boolean, id?: string): NotCheckedStep | undefined {
  switch (kind) {
    case "path_not_checked":
    case "environments_not_checked":
    case "job_only_in_target":
      return targetPicked ? undefined : "pick_target";
    case "parameters_not_checked":
      // A read whose line doesn't parse: fixing the line lets it be checked (#1020).
      return id?.startsWith(UNREADABLE_READ_ID) ? "fix_line" : "run_only";
    case "unknown_task_type":
      return "unsupported";
    default:
      return undefined;
  }
}

/** How many things weren't checked: those a target would check, and the rest. */
export interface NotCheckedCount {
  pickTarget: number;
  other: number;
}

export function countNotChecked(
  issues: Iterable<{ kind?: string | undefined }>,
  targetPicked: boolean,
): NotCheckedCount {
  const count = { pickTarget: 0, other: 0 };
  for (const issue of issues) {
    if (!isNotChecked(issue)) continue;
    if (notCheckedStep(issue.kind, targetPicked) === "pick_target") count.pickTarget++;
    else count.other++;
  }
  return count;
}

/** `Pick a target to check 2 more`, only when picking a target would help. The status bar's text. */
export function pickTargetLine(count: NotCheckedCount | undefined): string | undefined {
  return count && count.pickTarget > 0 ? `Pick a target to check ${count.pickTarget} more` : undefined;
}

/**
 * The sidebar's line: the action when there is one (the list shows the rest), else how many
 * can't be checked in the editor. Nothing when everything was checked.
 */
export function notCheckedLine(count: NotCheckedCount | undefined): string | undefined {
  if (!count) return undefined;
  return pickTargetLine(count) ?? (count.other > 0 ? `${count.other} can't be checked here` : undefined);
}

/** What wasn't checked, named, so a task that was read never looks skipped as a whole. */
const NOT_CHECKED_SUBJECT: Record<string, string> = {
  path_not_checked: "File not checked",
  environments_not_checked: "Environments not checked",
  parameters_not_checked: "Parameters not checked",
  check_incomplete: "Check incomplete",
  unknown_task_type: "Task type not recognised",
  job_only_in_target: "Job not checked",
};

export function notCheckedSubject(kind: string | undefined): string {
  return (kind !== undefined && Object.hasOwn(NOT_CHECKED_SUBJECT, kind) ? NOT_CHECKED_SUBJECT[kind] : undefined) ?? "Not checked";
}

/** The sentence a preview finding ends with; the same text as `PICK_TARGET_IN_GRAPH` in issues.ts. */
const PICK_TARGET_SENTENCE = " Pick a target in the graph to check it.";

/** A finding's text without its closing "Pick a target…", for a row that shows the next step itself. */
export function withoutPickTarget(title: string): string {
  return title.endsWith(PICK_TARGET_SENTENCE) ? title.slice(0, -PICK_TARGET_SENTENCE.length) : title;
}
