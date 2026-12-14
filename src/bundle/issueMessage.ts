import type { InspectorIssue } from "./issues.js";

/**
 * A finding's one-line message: the title, then the detail after ": ", as VS Code's Problems
 * panel and the command-line tool show it. A title that ends a sentence drops its full stop, so
 * the line never reads "deploy may fail.: ./src/etl".
 */
export function issueMessage(issue: Pick<InspectorIssue, "title"> & { detail?: string | undefined }, title = issue.title): string {
  return issue.detail ? `${title.replace(/\.$/, "")}: ${issue.detail}` : title;
}
