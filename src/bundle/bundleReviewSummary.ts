/**
 * The short Copy review summary for one job: its problems, parameter flows, schedule and file
 * counts, as Markdown. Shared by the panel and the command-line tool (#348, #392). Text from the
 * bundle is escaped, so a pasted summary never shows a link, an image, HTML or a mention (#486).
 */

import { outOfDateLine, type OutOfDateReason } from "../shared/outOfDate.js";
import { fileStatusKey, type FileStatusReference } from "./fileStatus.js";
import { orderBySeverity, severityLabel } from "./issueSeverity.js";
import { getCurrentJobTaskNodes } from "./jobTasks.js";
import { parameterFlowMarkdownLabel, type ParameterFlow } from "./parameterFlows.js";
import { escapeMarkdown, markdownCode, withoutDevUser } from "./markdownText.js";
import { reportLocation } from "./reportLocation.js";
import { notCheckedForTasks, notCheckedMarkdown, type NotChecked } from "./notChecked.js";

/** How many problems the summary lists before "...and N more." */
export const REVIEW_SUMMARY_ISSUE_LIMIT = 12;

/**
 * How many parameter flows the summary lists before "...and N more." A job with many tasks
 * and parameters made a summary longer than GitHub accepts in a comment (#1040).
 */
export const REVIEW_SUMMARY_FLOW_LIMIT = 30;

/** Running text from the bundle, as the text it is, without the user name a development target adds (#1040). */
const text = (value: unknown): string => escapeMarkdown(withoutDevUser(String(value)));

export interface ReviewSummaryIssue {
  severity?: string | undefined;
  title?: string | undefined;
  subtitle?: string | undefined;
  file?: string | undefined;
  line?: number | undefined;
  /** The whole finding on one line; `title` and `subtitle` are the list's two halves of it. */
  message?: string | undefined;
  taskName?: string | undefined;
}

type ReviewSummaryTaskFiles = { fileReferences?: readonly (FileStatusReference & { path?: string | undefined })[] | undefined };

export interface ReviewSummaryTaskNode {
  id?: string | undefined;
  nodeType?: string | undefined;
  parentId?: string | undefined;
  /** A for_each task's inner task's files count as the loop's (#611). */
  taskData?: (ReviewSummaryTaskFiles & { nestedTask?: ReviewSummaryTaskFiles | undefined }) | undefined;
}

export interface BundleReviewSummaryInput {
  parsedBundle?: { bundle?: { name?: string | undefined } | undefined } | null | undefined;
  bundleRoot?: string | undefined;
  graph?: { nodes: readonly ReviewSummaryTaskNode[] } | null | undefined;
  jobNode?: { id: string; displayName?: string | undefined; trigger?: string | undefined } | null | undefined;
  targetLabel: string;
  /** The header's panels; only `issues` is read. */
  headerPanelItems: { issues?: readonly ReviewSummaryIssue[] | undefined };
  parameterFlows?: readonly ParameterFlow[] | null | undefined;
  /** What the checks couldn't look at in the bundle (see notChecked.ts); the job's own are listed. */
  notChecked?: readonly NotChecked[] | undefined;
  /** How many findings an ignore comment hides in this job (#760). */
  ignoredCount?: number | undefined;
  /** The graph shows an earlier check than the last one. */
  outOfDate?: OutOfDateReason | undefined;
}

/** What a review says when comments hide findings, so "No issues" never does so silently. */
export function ignoredLine(count: number): string {
  return `- ${count} ignored by a \`dabi-ignore\` comment.`;
}

export function buildBundleReviewSummary({
  parsedBundle,
  bundleRoot,
  graph,
  jobNode,
  targetLabel,
  headerPanelItems,
  parameterFlows,
  notChecked,
  ignoredCount = 0,
  outOfDate,
}: BundleReviewSummaryInput): string {
  const bundleName = parsedBundle?.bundle?.name ?? "Unknown bundle";
  const jobName = jobNode?.displayName ?? "Selected job";
  const lines = [
    "## Databricks Bundle Review",
    "",
    ...(outOfDate ? [outOfDateLine(outOfDate), ""] : []),
    `Bundle: ${text(bundleName)}`,
    `Target: ${text(targetLabel)}`,
    `Job: ${text(jobName)}`,
    "",
    "### Issues",
  ];

  const issues = headerPanelItems.issues ?? [];
  if (issues.length === 0) {
    lines.push("- No issues detected in this job.");
  } else {
    for (const issue of orderBySeverity(issues).slice(0, REVIEW_SUMMARY_ISSUE_LIMIT)) {
      const about = issue.message ? issue.taskName : issue.subtitle !== issue.title ? issue.subtitle : undefined;
      const taskPrefix = about ? `${text(about)}: ` : "";
      const location = reportLocation(issue.file, issue.line, bundleRoot);
      lines.push(
        `- **${severityLabel(issue.severity)}** · ${taskPrefix}${text(issue.message ?? issue.title)}${location ? ` (${text(location)})` : ""}`,
      );
    }
    if (issues.length > REVIEW_SUMMARY_ISSUE_LIMIT) {
      lines.push(`- ...and ${issues.length - REVIEW_SUMMARY_ISSUE_LIMIT} more.`);
    }
  }
  if (ignoredCount > 0) lines.push(ignoredLine(ignoredCount));

  lines.push("", "### Parameter Flow");
  const flows = parameterFlows ?? [];
  if (flows.length === 0) {
    lines.push("- No job/task parameter to notebook or SQL usage detected.");
  } else {
    const seen = new Set<string>();
    const flowLines: string[] = [];
    for (const flow of flows) {
      const chain = flow.segments.map(parameterFlowMarkdownLabel).join(" -> ");
      const key = `${flow.taskName}:${flow.name}:${chain}`;
      if (seen.has(key)) continue;
      seen.add(key);
      flowLines.push(`- ${markdownCode(flow.name)} (${text(flow.taskName)}): ${chain}`);
    }
    lines.push(...flowLines.slice(0, REVIEW_SUMMARY_FLOW_LIMIT));
    if (flowLines.length > REVIEW_SUMMARY_FLOW_LIMIT) {
      lines.push(`- ...and ${flowLines.length - REVIEW_SUMMARY_FLOW_LIMIT} more.`);
    }
  }

  if (jobNode?.trigger && jobNode.trigger !== "Not specified") {
    lines.push("", "### Schedule", `- ${text(jobNode.trigger)}`);
  }

  const tasks = getCurrentJobTaskNodes(graph, jobNode);
  const fileKeys = new Set<string | undefined>();
  let missingFileCount = 0;
  for (const task of tasks) {
    for (const ref of [...(task.taskData?.fileReferences ?? []), ...(task.taskData?.nestedTask?.fileReferences ?? [])]) {
      fileKeys.add(ref.resolvedPath ?? ref.path);
      if (fileStatusKey(ref) === "missing") {
        missingFileCount += 1;
      }
    }
  }

  lines.push(
    "",
    "### Files",
    `- ${fileKeys.size} file reference${fileKeys.size === 1 ? "" : "s"}`,
    `- ${missingFileCount} missing file${missingFileCount === 1 ? "" : "s"}`,
  );

  // So "No issues detected" never hides code the checks didn't read (#611, #647).
  const taskIds = new Set(tasks.map((task) => task.id).filter((id): id is string => typeof id === "string"));
  lines.push(...notCheckedMarkdown(notCheckedForTasks(notChecked ?? [], taskIds), text));

  return lines.join("\n");
}
