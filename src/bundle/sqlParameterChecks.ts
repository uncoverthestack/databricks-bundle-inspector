/** Parameter checks for SQL file tasks. SQL syntax and workspace objects are outside this family's scope. */
import type { FileReference } from "./resources/task.js";
import type { SqlTextParameter } from "./taskFileDetections.js";
import type { InspectorIssue } from "./analysis/findings.js";
import { suggestName } from "./nameSuggestion.js";
import type { EffectiveParameter } from "./parameterValues.js";
import { isReferenceName } from "./sqlPreview.js";
import { issueLocation } from "./issueParts.js";

/** The facts this rule family needs; it does not construct or inspect a visual graph. */
export interface SqlParameterContext {
  taskId: string;
  taskName: string;
  parameters: ReadonlyMap<string, EffectiveParameter>;
  files: ReadonlyArray<{
    reference: FileReference;
    markers: ReadonlyArray<{ name: string; line: number }>;
    textParameters: readonly SqlTextParameter[];
  }>;
}

/**
 * A SQL file task's file reads a `:name` parameter that neither the task's
 * `sql_task.parameters` nor the job's parameters pass. Deploy succeeds and the run fails
 * with UNBOUND_SQL_PARAMETER; job parameters do reach SQL file tasks (both tested on a
 * serverless SQL warehouse, CLI v1.24.0, issue 234). A parameter passed but not read is
 * fine, so nothing is said about it.
 */
export function sqlParameterIssues(context: SqlParameterContext): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  const { parameters } = context;
  for (const { reference: ref, markers, textParameters } of context.files) {
    if (ref.referenceType !== "sql" || ref.source === "GIT" || !ref.exists) continue;
    const passed = new Set(parameters.keys());
    const read = new Set([...markers.map((marker) => marker.name), ...textParameters.map((use) => use.name)]);
    const unread = [...passed].filter((name) => !read.has(name));
    const reported = new Set<string>();
    for (const marker of markers) {
      if (passed.has(marker.name) || reported.has(marker.name)) continue;
      reported.add(marker.name);
      const suggestion = suggestName(marker.name, unread);
      issues.push({
        id: `sql-parameter-not-passed:${context.taskId}:${ref.resolvedPath}:${marker.name}`,
        severity: "warning",
        kind: "sql_parameter_not_set",
        title: suggestion
          ? `Pass "${marker.name}" to this task: the SQL file reads ":${marker.name}", so without it the run may fail. Did you mean "${suggestion}"?`
          : `Pass "${marker.name}" to this task: the SQL file reads ":${marker.name}", so without it the run may fail.`,
        taskId: context.taskId,
        taskName: context.taskName,
        yamlPath: ref.yamlPath,
        fixHint: `Pass "${marker.name}" in the task's sql_task.parameters or the job's parameters.`,
        ...issueLocation(ref.resolvedPath, marker.line),
      });
    }

    // {{name}} text parameters (#484): the value is pasted in already quoted, and an
    // unpassed one stays as written. In quotes the query still runs, on that text.
    const reportedText = new Set<string>();
    const values = parameters;
    for (const use of textParameters) {
      const where = { ...issueLocation(ref.resolvedPath, use.line, use.column), endColumn: use.endColumn };
      // A reference such as {{job.id}} written in the file, with no parameter of that name:
      // Databricks leaves it as text, so IDENTIFIER() would not help.
      const unfilledReference = !passed.has(use.name) && isReferenceName(use.name);
      // Where SQL needs a name, the quoted value breaks the query whether or not it's passed
      // (#707, checked with job runs on Databricks CLI v1.28.0).
      if (use.asName && !unfilledReference) {
        issues.push({
          id: `sql-parameter-as-name:${context.taskId}:${ref.resolvedPath}:${use.line}:${use.column}`,
          severity: "warning",
          kind: "sql_parameter_as_name",
          title: `Wrap "{{${use.name}}}" in IDENTIFIER(): it is used as a name, and Databricks puts the value in quotes, so the run may fail.`,
          taskId: context.taskId,
          taskName: context.taskName,
          yamlPath: ref.yamlPath,
          fixHint: `Write the name with IDENTIFIER(), which takes a quoted name: FROM IDENTIFIER({{${use.name}}} || '.schema.table'), or USE IDENTIFIER({{${use.name}}}) for a schema. USE CATALOG {{${use.name}}} works as written.`,
          ...where,
        });
      }
      if (passed.has(use.name)) {
        if (!use.wholeString) {
          // Part of a longer string: the added quotes break it, unless the value is empty.
          const value = values.get(use.name)?.value;
          if (!use.inQuotes || (value?.state === "known" && value.value === "")) continue;
          issues.push({
            id: `sql-parameter-quoted:${context.taskId}:${ref.resolvedPath}:${use.line}:${use.column}`,
            severity: "warning",
            kind: "sql_parameter_quoted",
            title: `Take "{{${use.name}}}" out of the quotes: Databricks adds its own, so the run may fail or give wrong results.`,
            taskId: context.taskId,
            taskName: context.taskName,
            yamlPath: ref.yamlPath,
            fixHint: `Join it to the text with ||, such as 'text ' || {{${use.name}}}.`,
            ...where,
          });
          continue;
        }
        // The quotes are the problem, so they are highlighted too.
        where.column = use.column - 1;
        where.endColumn = use.endColumn + 1;
        issues.push({
          id: `sql-parameter-quoted:${context.taskId}:${ref.resolvedPath}:${use.line}:${use.column}`,
          severity: "warning",
          kind: "sql_parameter_quoted",
          title: `Remove the quotes around "{{${use.name}}}": Databricks already adds quotes, so the run may fail.`,
          taskId: context.taskId,
          taskName: context.taskName,
          yamlPath: ref.yamlPath,
          fixHint: `Write {{${use.name}}} without quotes.`,
          ...where,
        });
        continue;
      }
      const key = `${use.name}:${use.inString}`;
      if (reportedText.has(key)) continue;
      reportedText.add(key);
      const suggestion = suggestName(use.name, unread);
      const outcome = use.inString ? "the query may succeed with wrong results" : "the run may fail";
      // A reference such as {{job.id}} is filled only when it comes through a parameter.
      const title = unfilledReference
        ? `Pass "{{${use.name}}}" through a task parameter: written in a SQL file it isn't filled, so ${outcome}.`
        : `Pass "${use.name}" to this task: without it, ${outcome}.`;
      // Passed but still in quotes, the run fails: sql_parameter_quoted. Said here, so it's one fix, not two.
      const unquote = (what: string) => (use.inQuotes ? `${what} outside the quotes: Databricks adds its own` : "");
      issues.push({
        id: `sql-text-parameter-not-passed:${context.taskId}:${ref.resolvedPath}:${use.name}:${use.inString ? "string" : "code"}`,
        severity: "warning",
        kind: "sql_parameter_not_set",
        title: suggestion && !unfilledReference ? `${title} Did you mean "${suggestion}"?` : title,
        taskId: context.taskId,
        taskName: context.taskName,
        yamlPath: ref.yamlPath,
        fixHint: unfilledReference
          ? `Add a task parameter whose value is {{${use.name}}}, and write that parameter's name in the file${unquote(",")}.`
          : `Pass "${use.name}" in the task's sql_task.parameters or the job's parameters${unquote(`, and write {{${use.name}}}`)}.`,
        ...where,
      });
    }
  }
  return issues;
}

