import type { InspectorIssue } from "./issues.js";

/**
 * A finding's one-line message: the title, then the detail after ": ", as VS Code's Problems
 * panel and the command-line tool show it. A title that ends a sentence drops its full stop, so
 * the line never reads "deploy may fail.: ./src/etl".
 */
export function issueMessage(issue: Pick<InspectorIssue, "title"> & { detail?: string | undefined }, title = issue.title): string {
  return issue.detail ? `${title.replace(/\.$/, "")}: ${issue.detail}` : title;
}

/**
 * The same two parts for a list, where the second line is small and cut at the edge. A title that
 * is a sentence says what is wrong, so it comes first. One that is only a label, such as "File not
 * found", comes after what it is about.
 */
export function issueLines(issue: { title?: string | undefined; detail?: string | undefined }): { main: string | undefined; other?: string } {
  const { title, detail } = issue;
  if (!title || !detail || title === detail) return { main: detail || title };
  return /[.?]$/.test(title) ? { main: title, other: detail } : { main: detail, other: title };
}

/** The hint on a Databricks CLI diagnostic the inspector has no advice for: it adds nothing to the message. */
export const GENERIC_FIX_HINT = "Review the Databricks CLI validation diagnostic.";

/** What to do about a finding, or `undefined` when there is no advice for it. */
export function issueFix(issue: { fixHint?: string | undefined }): string | undefined {
  const fix = issue.fixHint?.trim();
  return fix && fix !== GENERIC_FIX_HINT ? fix : undefined;
}

/**
 * A finding as the editor shows it, on the underlined line and in the Problems panel: its message,
 * then how to fix it on a line of its own (#1189). The panel cuts a long line at its edge, so a fix
 * says what to do before it says why (fixHints.test.ts).
 */
export function messageWithFix(issue: Pick<InspectorIssue, "title"> & { detail?: string | undefined; fixHint?: string | undefined }): string {
  const fix = issueFix(issue);
  return fix ? `${issueMessage(issue)}\nFix: ${fix}` : issueMessage(issue);
}
