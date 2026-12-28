import type { BundleGraph, BundleGraphNode, ParsedBundleConfig } from "./graph/bundleGraph.js";
import type { InspectorIssue } from "./issues.js";
import { resolveExpressionForPreview, resolveVariableForTarget } from "./targetResolution.js";
import { outsideReportVariables, type OutsideReportVariable } from "./reportVariableSources.js";
import { reportLocation } from "./reportLocation.js";
import { ignoredText, outOfDatePart, plural, REVIEW_REPORT_MAX_CHARACTERS, REVIEW_REPORT_TASK_LIMIT, startsText, type ReviewReportContext } from "./reviewReport.js";
import { buildBundleOverview, CHECKED_RESOURCE_GROUPS, hasChecks, PARTLY_CHECKED_GROUPS } from "./bundleOverview.js";
import { listed } from "./diff/words/changeWords.js";
import { ignoredLine, REVIEW_SUMMARY_ISSUE_LIMIT } from "./bundleReviewSummary.js";
import { issueMessage } from "./issueMessage.js";
import { isNote, orderBySeverity, severityLabel } from "./issueSeverity.js";
import { definesResourcesInPython, NOT_CHECKED_SUMMARY_LIMIT, notCheckedIn, PYTHON_RESOURCES_NOT_CHECKED } from "./notChecked.js";
import { isNotChecked } from "./notCheckedFindings.js";
import { oncePerNotebookLine, type ListedFinding } from "./repeatedFindings.js";
import { targetOnlyJobNotes } from "./targetOnlyJobNotes.js";
import { countOfGroup } from "../shared/resourceGroupWords.js";
import { own } from "./ownKeys.js";
import { escapeMarkdown, withoutDevUser } from "./markdownText.js";

export interface BundleReviewContext extends ReviewReportContext {
  /** The bundle definition and loaded include files, including ones defining no resources. */
  bundleFiles?: readonly string[];
  /** Unresolved preview, retained when switching targets, for provenance and usage. */
  writtenBundle?: ParsedBundleConfig;
  resolutionBundle?: ParsedBundleConfig;
  targetName?: string;
  /** Captured with the check, so an overridden lookup cannot masquerade as a lookup value. */
  outsideVariables?: readonly OutsideReportVariable[];
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
// Escape HTML as well as Markdown: a resource name must not open a details block, a link or a mention.
const markdownText = (value: unknown): string => escapeMarkdown(text(value));
interface Row { cells: string[]; problems: boolean }
interface Table { heading: string; columns: string[]; rows: Row[] }

type BundleReviewInput = [parsed: ParsedBundleConfig, graph: BundleGraph, issues: readonly InspectorIssue[], context: BundleReviewContext];

/** A whole-bundle inventory. The selected job and the overview's filters never limit it. */
export function bundleReviewReport(...input: BundleReviewInput): string {
  return bundleReview("report", ...input);
}

/** The short text for a chat or a ticket: the bundle's problems, what it holds and what wasn't checked. */
export function bundleShortSummary(...input: BundleReviewInput): string {
  return bundleReview("summary", ...input);
}

/** Both texts are built here, so they count the same things and leave out the same private values. */
function bundleReview(format: "summary" | "report", ...[parsed, graph, issues, context]: BundleReviewInput): string {
  const written = context.writtenBundle ?? parsed;
  const resolution = context.resolutionBundle ?? parsed;
  const target = context.structuralPreview ? undefined : context.targetName ?? parsed.bundle.target;
  const variableNames = Object.keys({ ...written.variables, ...resolution.variables });
  const outsideSources = context.structuralPreview ? [] : context.outsideVariables ?? outsideReportVariables(context.bundleRoot, target);
  // CLI v1.26.0 SetVariables checks the environment before lookup, and the overrides
  // file after lookup. Both orders are exercised by the real-CLI test.
  const outsideNames = new Set(outsideSources.filter(source => source.source === "environment" || source.name === "*" || !record(own(resolution.variables, source.name)).lookup).map(source => source.name));
  const hidden: string[] = [];
  const variableResults = new Map(variableNames.map(name => {
    const definition = record(own(resolution.variables, name));
    const result = resolveVariableForTarget(resolution, name, target);
    const outside = outsideNames.has("*") || outsideNames.has(name) || result.source === "outside_files" || (result.source === "cli_resolved" && !definition.lookup && !("default" in definition));
    if (outside) {
      const leaves = (value: unknown): void => {
        if (value && typeof value === "object") Object.values(value).forEach(leaves);
        else if (value !== undefined && value !== null) hidden.push(text(value));
      };
      leaves(definition.value);
    }
    return [name, { definition, result, outside }] as const;
  }));
  const people: string[] = [];
  const host = text(record(parsed.workspace).host);
  if (host) people.push(host);
  const user = record(record(parsed.workspace).current_user);
  for (const field of ["userName", "short_name", "domain_friendly_name", "displayName"]) {
    if (typeof user[field] === "string" && user[field]) people.push(user[field] as string);
  }
  // A value of 3 characters or fewer is left out only where it stands alone, not inside a
  // longer run of letters and digits: hiding every "r" or "1" made the whole report
  // unreadable, line numbers included. Longer values are left out wherever they appear.
  const SHORT = 3;
  const patternOf = (values: readonly string[]) => values.some(Boolean)
    ? new RegExp(
        [...new Set(values)]
          .filter(Boolean)
          .sort((a, b) => b.length - a.length)
          .map((value) => (value.length <= SHORT ? `(?<![A-Za-z0-9])${escapeRegex(value)}(?![A-Za-z0-9])` : escapeRegex(value)))
          .join("|"),
        "g",
      )
    : null;
  const privatePattern = patternOf([...hidden, ...people]);
  const peoplePattern = patternOf(people);
  // Redact values before formatting, so even a one-character override cannot corrupt
  // Markdown tables, Mermaid identifiers or the report's character-budget accounting.
  const publicText = (value: unknown, pattern: RegExp | null = privatePattern) => {
    let result = withoutDevUser(text(value));
    if (pattern) result = result.replace(pattern, "[omitted]");
    return result.includes("@") ? result.replace(/\S+/g, token => token.includes("@") ? "[user omitted]" : token) : result;
  };
  const inline = (value: unknown) => markdownText(publicText(value));
  // The target is a name from the bundle: an outside value that happens to be the same, such as BUNDLE_VAR_env=dev, doesn't hide it.
  const targetText = markdownText(publicText(context.targetLabel, peoplePattern));
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const resources = graph.nodes.filter(node => node.resourceGroup && node.resourceKey && node.id === `resources.${node.resourceGroup}.${node.resourceKey}`);
  // With no target, a value no target deploys stays as written.
  const resolveLakebase = (value: string) => resolveExpressionForPreview(value, resolution, target);
  const overview = buildBundleOverview(graph, issues, undefined, resolveLakebase);
  const boxes = new Map(overview.groups.flatMap(group => group.items).map(item => [item.id, item]));
  const owner = (issue: InspectorIssue): string | undefined => {
    const task = issue.taskId ? nodes.get(issue.taskId) : undefined;
    return task?.parentId ?? issue.resourceId;
  };
  const issuesFor = (id: string) => issues.filter(issue => owner(issue) === id);
  const important = issues.filter(issue => issue.severity === "error" || issue.severity === "warning");
  const errors = important.filter(issue => issue.severity === "error");
  const warnings = important.filter(issue => issue.severity === "warning");
  // The line number is the inspector's, never a bundle value, so it is never left out.
  const where = (file?: string, line?: number) =>
    `${inline(reportLocation(file, undefined, context.bundleRoot))}${file && line && line > 0 ? `:${line}` : ""}`;
  const label = (id: string) => {
    const node = nodes.get(id);
    return node?.resourceKey ?? boxes.get(id)?.label ?? node?.taskKey ?? node?.displayName ?? id;
  };
  const subjectOf = (issue: ListedFinding) => {
    // One mistake in a notebook that several tasks run.
    if (issue.tasks?.length) return issue.tasks[0]!;
    const id = owner(issue);
    const resource = id ? label(id) : "Bundle";
    return issue.taskName ? `${resource} / ${issue.taskName}` : resource;
  };
  const links = (id: string, direction: "from" | "to") => overview.links.filter(link => link[direction] === id)
    .map(link => label(link[direction === "from" ? "to" : "from"])).join(", ");
  const summary = (list: readonly InspectorIssue[], checked: boolean) => {
    const rows = list.slice(0, 3).map(issue => `**${issue.severity === "error" ? "Error" : issue.severity === "warning" ? "Warning" : "Note"}** · ${inline(issue.taskName ? `${issue.taskName}: ${issue.title}` : issue.title)}`);
    if (list.length > 3) rows.push(`and ${list.length - 3} more`);
    if (!checked) rows.push("not checked yet");
    return rows.join("<br>") || "none";
  };
  const groups = new Map<string, BundleGraphNode[]>();
  for (const node of resources) {
    const group = node.resourceGroup!;
    const list = groups.get(group) ?? [];
    list.push(node); groups.set(group, list);
  }
  const unchecked = [...groups.keys()].filter(group => !CHECKED_RESOURCE_GROUPS.includes(group));
  const pythonNotChecked = definesResourcesInPython(parsed) ? [`- ${PYTHON_RESOURCES_NOT_CHECKED}`] : [];
  const incomplete = issues.filter(issue => issue.kind === "check_incomplete")
    .map(issue => `- ${inline(issue.title)}${issue.file ? ` (${where(issue.file, issue.line)})` : ""}`);
  const groupOrder = ["jobs", "pipelines", "catalogs", "schemas", "volumes", "sql_warehouses", "clusters", "secret_scopes", ...groups.keys()];
  const headings: Record<string, string> = { jobs: "Jobs", pipelines: "Pipelines", catalogs: "Catalogs", schemas: "Schemas", volumes: "Volumes", sql_warehouses: "SQL warehouses", clusters: "Clusters", secret_scopes: "Secret scopes" };
  if (format === "summary") {
    // As on the overview: what wasn't checked is not a problem, so it has its own part and is in no count.
    // One notebook mistake is listed once however many tasks run it, as in the status bar and the Problems panel.
    const listedOnce = oncePerNotebookLine(issues.filter(issue => !isNotChecked(issue)));
    const found = listedOnce.filter(issue => !isNote(issue.severity));
    const count = (severity: string) => found.filter(issue => issue.severity === severity).length;
    const rows = sameInManyPlaces(orderBySeverity(found));
    const notes = listedOnce.length - found.length;
    const ignored = oncePerNotebookLine(context.ignored ?? []).length;
    const at = (file?: string, line?: number) => file ? ` (${where(file, line)})` : "";
    const holds = [...new Set(groupOrder)].flatMap(group => groups.has(group) ? [markdownText(countOfGroup(groups.get(group)!.length, group))] : []);
    const gaps = [...new Set([
      ...pythonNotChecked,
      ...(context.structuralPreview ? [PREVIEW_NOT_CHECKED] : []),
      ...[...issues.filter(isNotChecked), ...targetOnlyJobNotes(graph.targetOnlyJobs)].map(issue => `- ${inline(issue.title)}${at(issue.file, issue.line)}`),
      ...(unchecked.length ? [`- Resource types with no checks yet: ${unchecked.map(group => markdownText(countOfGroup(2, group).slice(2))).join(", ")}.`] : []),
      ...sameForManyTasks(notCheckedIn(graph).map(item => item.text)).map(line => `- ${inline(line)}`),
    ])];
    const render = (limit: number) => {
      const shown = rows.slice(0, limit);
      const left = found.length - shown.reduce((sum, { more }) => sum + 1 + more, 0);
      return [
        "## Databricks Bundle Review", "",
        ...outOfDatePart(context.outOfDate),
        `Bundle: ${inline(parsed.bundle.name ?? "Unknown bundle")}`,
        `Target: ${targetText}`,
        `Holds: ${[...holds, ...(variableNames.length ? [plural(variableNames.length, "variable")] : [])].join(", ") || "no resources"}`, "",
        `### Issues${found.length ? ` (${plural(count("error"), "error")}, ${plural(count("warning"), "warning")})` : ""}`,
        ...(found.length ? [] : ["- No issues detected in this bundle."]),
        ...shown.map(({ issue, more }) => `- **${severityLabel(issue.severity)}** · ${inline(subjectOf(issue))}${more > 0 ? ` and ${more} more places` : issue.tasks && issue.tasks.length > 1 ? ` and ${plural(issue.tasks.length - 1, "more task")}` : ""}: ${inline(issueMessage(issue))}${at(issue.file, issue.line)}`),
        ...(left > 0 ? [`- ...and ${left} more.`] : []),
        ...(notes > 0 ? [`- ${plural(notes, "note")} not listed here.`] : []),
        ...(ignored > 0 ? [ignoredLine(ignored)] : []),
        ...(gaps.length ? ["", "### Not checked", ...gaps.slice(0, NOT_CHECKED_SUMMARY_LIMIT)] : []),
        ...(gaps.length > NOT_CHECKED_SUMMARY_LIMIT ? [`- ...and ${gaps.length - NOT_CHECKED_SUMMARY_LIMIT} more.`] : []),
      ].join("\n");
    };
    // Very long messages, such as a tool's output, give way so a paste fits GitHub's limit.
    let limit = REVIEW_SUMMARY_ISSUE_LIMIT;
    let short = render(limit);
    while (short.length > REVIEW_REPORT_MAX_CHARACTERS && limit > 0) short = render(--limit);
    return short;
  }
  const tables: Table[] = [];
  for (const group of new Set(groupOrder)) {
    const list = groups.get(group);
    if (!list?.length) continue;
    const columns = group === "jobs" ? ["Job", "Name", "Starts", "Tasks", "Uses", "Runs", "Defined in", "Problems"]
      : group === "pipelines" ? ["Pipeline", "Name", "Catalog", "Schema", "Sources", "Run by", "Defined in", "Problems"]
      : ["Resource", "Name", "Used by", "Defined in", "Problems"];
    const rows = list.map(node => {
      const own = issuesFor(node.id);
      const data = record(node.data);
      const name = data.name ?? data.cluster_name ?? data.display_name;
      const fullName = [data.catalog_name, data.schema_name, name].filter(value => value !== undefined).map(text).join(".");
      const common = [where(node.sourceFile, node.sourceLine), summary(own, hasChecks(node))];
      let cells: string[];
      if (group === "jobs") {
        const tasks = graph.nodes.filter(task => task.nodeType === "task" && task.parentId === node.id);
        const runs = tasks.flatMap(task => [task.taskData, task.taskData?.nestedTask].flatMap(data => data?.fileReferences.map(ref => reportLocation(ref.resolvedPath ?? ref.path, undefined, context.bundleRoot)) ?? []));
        const starts = startsText(data, node.resourceKey!, parsed);
        cells = [inline(node.resourceKey), inline(name), inline(starts.plain ?? starts.text), String(tasks.length), inline(overview.links.filter(link => link.from === node.id && link.kind === "uses").map(link => label(link.to)).join(", ")), inline([...new Set([...runs, ...overview.links.filter(link => link.from === node.id && link.kind === "runs").map(link => label(link.to))])].join(", ")), ...common];
      } else if (group === "pipelines") {
        const sources = node.pipelineLibraries?.map(source => reportLocation(source.resolvedPath ?? source.path, undefined, context.bundleRoot)) ?? [];
        cells = [inline(node.resourceKey), inline(name), inline(data.catalog), inline(data.schema ?? data.target), inline(sources.join(", ")), inline(links(node.id, "to")), ...common];
      } else cells = [inline(node.resourceKey), inline(fullName), inline(links(node.id, "to")), ...common];
      return { cells, problems: own.length > 0 };
    });
    tables.push({ heading: headings[group] ?? `Other resources: ${group}`, columns, rows });
  }

  const variableRows = variableNames.map(name => {
    const { definition, result, outside } = variableResults.get(name)!;
    const source = outside ? "outside repository; value omitted" : definition.lookup ? "lookup" : result.source === "target_override" ? "target" : result.source === "no_default" ? "not set" : result.source === "unresolved" ? "unresolved" : "default";
    const own = issues.filter(issue => issue.yamlPath?.startsWith(`variables.${name}.`) || issue.yamlPath === `variables.${name}` || issue.yamlPath === `targets.${target}.variables.${name}` || issue.resourceId === `var:${name}`);
    const users: string[] = [];
    for (const [group, values] of Object.entries(written.resources ?? {})) {
      for (const [key, value] of Object.entries(record(values))) {
        if (hasVariableReference(value, name)) users.push(`${group}.${key}`);
      }
    }
    // The preview does not apply a target's resource overrides. Label those separately
    // rather than pretending to reproduce the CLI's merge and rename rules here.
    for (const [group, values] of Object.entries(record(record(written.targets?.[target ?? ""]).resources))) {
      for (const [key, value] of Object.entries(record(values))) {
        if (hasVariableReference(value, name)) users.push(`${group}.${key} (${target} override)`);
      }
    }
    for (const [other, definition] of Object.entries(written.variables ?? {})) {
      if (hasVariableReference(definition, name)) users.push(`variable ${other}`);
    }
    const value = outside ? "omitted" : result.value ?? result.expression;
    const status = result.status === "resolved" && !/(?:^|[^$])\$\{/.test(value) ? "" : context.structuralPreview ? " (as written; unresolved)" : " (unresolved)";
    return { cells: [inline(name), inline(value + status), inline(source), inline(users.join(", ")), summary(own, true)], problems: own.length > 0 || status.length > 0 };
  });
  if (variableRows.length) tables.push({ heading: "Variables", columns: ["Variable", "Value", "Source", "Used by (as written)", "Problems"], rows: variableRows });

  const files = new Set<string>(context.bundleFiles);
  const fileProblems = new Map<string, InspectorIssue[]>();
  for (const node of graph.nodes) {
    if (node.sourceFile) files.add(node.sourceFile);
    if (node.nodeType === "file") files.add(text(node.data.resolvedPath ?? node.data.path ?? node.displayName));
    for (const ref of [...(node.taskData?.fileReferences ?? []), ...(node.taskData?.nestedTask?.fileReferences ?? []), ...(node.pipelineLibraries ?? [])]) files.add(ref.resolvedPath ?? ref.path);
  }
  for (const issue of issues) {
    if (!issue.file) continue;
    files.add(issue.file);
    const list = fileProblems.get(issue.file) ?? [];
    list.push(issue); fileProblems.set(issue.file, list);
  }
  if (fileProblems.size) tables.push({ heading: "Files with problems", columns: ["File", "Problems"], rows: [...fileProblems].map(([file, own]) => ({ cells: [where(file), summary(own, true)], problems: true })) });
  const partly = [...groups.keys()].flatMap(group => PARTLY_CHECKED_GROUPS[group] ? [`${inline(group)} (${listed(PARTLY_CHECKED_GROUPS[group])})`] : []);
  const header = [
    `## Databricks Bundle Review: ${inline(parsed.bundle.name ?? "Unknown bundle")}`, "",
    ...outOfDatePart(context.outOfDate),
    "| | |", "|---|---|",
    `| Bundle | ${inline(parsed.bundle.name)} |`,
    `| Target | ${targetText} |`,
    `| Mode | ${context.structuralPreview ? "structural preview" : inline(record(parsed.bundle).mode ?? record(record(parsed.targets)[target ?? ""]).mode ?? "target")} |`,
    `| Databricks CLI | ${inline(context.cliVersion ?? "Unknown")} |`,
    `| Databricks Bundle Inspector | ${inline(context.extensionVersion)} |`,
    `| Checked | ${inline(context.checkedAt.toISOString())} |`, "",
    `**${plural(errors.length, "error")}, ${plural(warnings.length, "warning")}**, ${plural(resources.length, "resource")}, ${plural(variableNames.length, "variable")}, ${plural(files.size, "file")}.${ignoredText(context.ignored?.length ?? 0)}`,
  ].join("\n");
  const notChecked = ["### Not checked", "",
    ...pythonNotChecked,
    ...incomplete,
    ...(context.structuralPreview ? [PREVIEW_NOT_CHECKED] : []),
    "- Whether the workspace objects named in the bundle exist.",
    "- Code that the bundle's files import.",
    ...(unchecked.length ? [`- Resource groups with no checks yet: ${unchecked.map(inline).join(", ")}.`] : []),
    ...(partly.length ? [`- Resource groups with only some settings checked: ${partly.join(", ")}.`] : []),
    "- Each job's task detail is in that job's own report.",
    "- Values supplied outside the repository, workspace hosts and user names are omitted.",
  ].join("\n");
  const detailLines = important.map(issue => {
    return { severity: issue.severity, line: `1. **${issue.severity === "error" ? "Error" : "Warning"}** · **${inline(subjectOf(issue))}**: ${inline(issue.detail && issue.detail !== issue.title ? `${issue.title} ${issue.detail}` : issue.title)}${issue.file ? ` (${where(issue.file, issue.line)})` : ""}` };
  });
  const details = (count: number) => ["error", "warning"].flatMap(severity => {
    const rows = detailLines.slice(0, count).filter(item => item.severity === severity);
    return rows.length ? [`### ${severity === "error" ? "Errors" : "Warnings"} (${severity === "error" ? errors.length : warnings.length})`, "", ...rows.map(item => item.line), ""] : [];
  }).join("\n");
  // Put errors first both in the display and in the omission order.
  detailLines.sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"));
  const diagram = resources.length <= REVIEW_REPORT_TASK_LIMIT ? bundleDiagram(resources, overview.links, issuesFor, publicText) : `### Bundle diagram\n\nThis bundle has ${resources.length} resources, more than ${REVIEW_REPORT_TASK_LIMIT}, so no diagram is drawn.`;
  const bundleSettingsSection =
    overview.bundle.settings.sections.length > 0 || overview.bundle.settings.alsoSet.length > 0
      ? [
          "### Bundle settings",
          "",
          "| Section | Setting | Value |",
          "| --- | --- | --- |",
          ...overview.bundle.settings.sections.flatMap((section) =>
            section.rows.map(
              (row) =>
                `| ${inline(section.title)} | ${inline(row.label)} | ${row.lines ? row.lines.map(inline).join("<br>") : inline(row.value)} |`,
            ),
          ),
          ...overview.bundle.settings.alsoSet.map(
            (field) =>
              `| ${inline("Also set")} | ${inline(field.field)} | ${inline(field.count !== undefined ? `${field.count} entries` : "set")} |`,
          ),
        ].join("\n")
      : "";
  let showDiagram = true;
  let showClean = true;
  let showBundleSettings = true;
  let detailCount = detailLines.length;
  let problemRowLimit = Infinity;
  const omitted = new Set<string>();
  const render = () => [header, showBundleSettings ? bundleSettingsSection : "", "### Inventory", ...tables.map(table => tableText(table, showClean, problemRowLimit)),
    `${files.size - fileProblems.size} files with no reported problems.`, details(detailCount),
    notChecked, showDiagram ? diagram : "", omitted.size ? `_Left out to stay under GitHub's comment size limit: ${[...omitted].join(", ")}. VS Code's Problems panel has every problem._` : "",
  ].filter(Boolean).join("\n\n");
  let report = render();
  if (report.length > REVIEW_REPORT_MAX_CHARACTERS) { showDiagram = false; omitted.add("the bundle diagram"); report = render(); }
  if (report.length > REVIEW_REPORT_MAX_CHARACTERS) { showClean = false; omitted.add("the folded rows with no problems"); report = render(); }
  if (showBundleSettings && bundleSettingsSection && report.length > REVIEW_REPORT_MAX_CHARACTERS) { showBundleSettings = false; omitted.add("the bundle settings"); report = render(); }
  while (report.length > REVIEW_REPORT_MAX_CHARACTERS && detailCount > 0) {
    detailCount = Math.max(0, detailCount - Math.max(1, Math.ceil(detailCount / 4)));
    omitted.add("some problem details"); report = render();
  }
  // An inventory of thousands of broken resources can itself exceed GitHub's limit.
  problemRowLimit = Math.max(0, ...tables.map(table => table.rows.length));
  while (report.length > REVIEW_REPORT_MAX_CHARACTERS && problemRowLimit > 0) {
    problemRowLimit = Math.floor(problemRowLimit / 2); omitted.add("some inventory rows"); report = render();
  }
  // Metadata can also be arbitrarily large. Keep a complete, valid report instead of slicing Markdown.
  if (report.length > REVIEW_REPORT_MAX_CHARACTERS) report = `## Databricks Bundle Review\n\n${resources.length} resources, ${errors.length} errors, ${warnings.length} warnings.\n\n_Left out to stay under GitHub's comment size limit: the inventory and problem details._\n\n${notChecked.length < 10_000 ? notChecked : "### Not checked\n\nWorkspace objects and imported code. See the inspector for coverage."}`;
  return report;
}

/** Three or more findings that say exactly the same are one row, so one mistake in every task leaves room for the others. */
function sameInManyPlaces(issues: readonly ListedFinding[]): Array<{ issue: ListedFinding; more: number }> {
  const alike = new Map<string, ListedFinding[]>();
  const key = (issue: InspectorIssue) => `${issue.severity}\n${issueMessage(issue)}`;
  for (const issue of issues) alike.set(key(issue), [...(alike.get(key(issue)) ?? []), issue]);
  return issues.flatMap(issue => {
    const same = alike.get(key(issue))!;
    if (same.length < 3) return [{ issue, more: 0 }];
    return same[0] === issue ? [{ issue, more: same.length - 1 }] : [];
  });
}
/** `Python wheel code isn't read (several tasks).` once, not a line per task. Not counted: two jobs' tasks can share a key. */
function sameForManyTasks(lines: readonly string[]): string[] {
  const withoutTask = (line: string) => {
    const at = line.lastIndexOf(" (task ");
    return at < 0 ? line : line.slice(0, at);
  };
  const alike = new Map<string, string[]>();
  for (const line of lines) alike.set(withoutTask(line), [...(alike.get(withoutTask(line)) ?? []), line]);
  return [...alike].map(([start, same]) => same.length === 1 ? same[0]! : `${start} (several tasks).`);
}

const PREVIEW_NOT_CHECKED = "- The workspace: this structural preview reads the bundle's files without a login.";

function hasVariableReference(value: unknown, name: string): boolean {
  const serialized = JSON.stringify(value);
  const pattern = new RegExp(`\\$\\{var\\.${escapeRegex(name)}(?:[.\\[]|\\})`, "g");
  for (const match of serialized.matchAll(pattern)) {
    if (match.index === 0 || serialized[match.index - 1] !== "$") return true;
  }
  return false;
}
function escapeRegex(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
/**
 * "5 jobs", "1 SQL warehouse", "2 resources": what a folded table holds. A group with no
 * heading of its own is "resources", so a name such as `postgres_branches` is never cut
 * to make it singular (#1040).
 */
function foldedRows(heading: string, count: number): string {
  const word = heading.startsWith("Other resources") ? "resource" : heading.replace(/^(?!SQL)\w/, (first) => first.toLowerCase()).replace(/s$/, "");
  return plural(count, word);
}
/** Text inside an HTML tag, such as `<summary>`, where GitHub applies no Markdown: HTML escapes only (#1040). */
function htmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function tableText(table: Table, showClean: boolean, limit: number): string {
  const render = (rows: Row[]) => [
    `| ${table.columns.join(" | ")} |`, `|${table.columns.map(() => "---").join("|")}|`,
    ...rows.map(row => `| ${row.cells.join(" | ")} |`),
  ].join("\n");
  const broken = table.rows.filter(row => row.problems).slice(0, limit);
  const clean = table.rows.filter(row => !row.problems);
  return [`#### ${markdownText(table.heading)} (${table.rows.length})`, broken.length ? render(broken) : "",
    showClean && clean.length ? `<details>\n<summary>${htmlText(foldedRows(table.heading, clean.length))} with no reported problems</summary>\n\n${render(clean)}\n\n</details>` : "",
  ].filter(Boolean).join("\n\n");
}
function bundleDiagram(resources: BundleGraphNode[], links: Array<{ from: string; to: string }>, issuesFor: (id: string) => InspectorIssue[], publicText: (value: unknown) => string): string {
  if (!resources.length) return "";
  const ids = new Map(resources.map((node, i) => [node.id, `r${i}`]));
  const lines = resources.map(node => {
    const own = issuesFor(node.id);
    const style = own.some(issue => issue.severity === "error") ? "error" : own.some(issue => issue.severity === "warning") ? "warn" : "resource";
    const label = publicText(`${node.resourceGroup}: ${node.resourceKey}`).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replace(/[\r\n]/g, " ");
    return `  ${ids.get(node.id)}["${label}"]:::${style}`;
  });
  for (const link of links) if (ids.has(link.from) && ids.has(link.to)) lines.push(`  ${ids.get(link.from)} --> ${ids.get(link.to)}`);
  return ["### Bundle diagram", "", "```mermaid", "flowchart LR", ...lines,
    "  classDef resource fill:#f4f5f7,stroke:#9aa3b4,color:#1d2330",
    "  classDef error fill:#fdeceb,stroke:#b42318,stroke-width:3px,color:#5c120c",
    "  classDef warn fill:#fdf3e1,stroke:#9a5b00,stroke-width:3px,color:#4a2c00", "```"].join("\n");
}
