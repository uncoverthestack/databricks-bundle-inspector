/**
 * Files a bundle's `preinit` script may write (#1537). The Databricks CLI runs that script before
 * it reads anything else (CLI v1.34.0, bundle/config/mutator/mutator.go), so a file that isn't there
 * yet can be there when it looks. The inspector never runs the script, so it can't know: the finding
 * turns into a "Not checked" note. The other hooks run after the CLI has looked for these files.
 */
import type { InspectorIssue, InspectorIssueKind } from "./analysis/findings.js";
import { isRecord } from "./diff/resolvedResources.js";

const MISSING: ReadonlySet<InspectorIssueKind> = new Set<InspectorIssueKind>(["missing_file", "missing_pipeline_source"]);
/** Nothing is at the path. Something of the wrong kind there, such as a folder, is a mistake the script doesn't explain. */
const NOTHING_THERE = /(?: not found| has no files)$/;

function hasPreinit(bundle: object): boolean {
  const { experimental } = bundle as { experimental?: unknown };
  const scripts = isRecord(experimental) ? experimental.scripts : undefined;
  return isRecord(scripts) && typeof scripts.preinit === "string" && scripts.preinit.trim() !== "";
}

/** The findings, with a note in place of each missing file the script may write. */
export function withPreinitFiles(issues: InspectorIssue[], bundle: object): InspectorIssue[] {
  if (!hasPreinit(bundle)) return issues;
  return issues.map((issue) => {
    if (!MISSING.has(issue.kind) || !NOTHING_THERE.test(issue.title)) return issue;
    const { detail, fix: _fix, ...rest } = issue;
    return {
      ...rest,
      kind: "check_incomplete",
      severity: "info",
      title: `Not checked: ${detail ? `"${detail.replace(/\. Did you mean .*$/, "")}"` : "a file"} isn't there, but this bundle's preinit script may write it.`,
      fixHint: "Nothing to do if the script writes it. If not, create it or correct the path.",
    };
  });
}
