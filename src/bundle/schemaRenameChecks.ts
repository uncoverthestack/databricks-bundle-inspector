/**
 * Schema rename checks (#648): extracted from `issues.ts` preserving exact finding IDs,
 * ordering, severity, and locations.
 */
import type { InspectorIssue } from "./analysis/findings.js";
import type { BundleGraph, BundleGraphNode, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation, sourceFileForTask } from "./issueParts.js";
import { FILE_EXTENSIONS } from "./taskFileDetections.js";
import { jobParameterReferences } from "./jobSettings.js";
import { isRecord, VariableFiller } from "./diff/resolvedResources.js";
import { hasOwnKey, own } from "./ownKeys.js";
import { resolveExpressionForTarget } from "./targetResolution.js";

function parentJobHasGitSource(graph: BundleGraph, task: BundleGraphNode): boolean {
  const parentId = task.parentId ?? task.taskData?.parentJobId;
  if (!parentId) return false;
  const parent = graph.nodes.find((n) => n.id === parentId);
  const gitSource = parent?.data.git_source;
  return Boolean(gitSource && typeof gitSource === "object");
}

function nodeWithId(graph: BundleGraph, id: string): BundleGraphNode | undefined {
  return graph.nodes.find((node) => node.id === id);
}

/**
 * Targets that rename schemas: a target's `presets.name_prefix`, else the bundle's, and in
 * development mode `[dev <user>] ` when there is none, shown as `dev_<user>_`. Not when
 * `experimental.skip_name_prefix_for_schema` is set, which targets can't change, or when the
 * files don't say what the prefix comes to: a check with that target does.
 */
function targetsRenamingSchemas(parsedBundle: ParsedBundleConfig): Array<{ name: string; development: boolean; prefix: string }> {
  const root = parsedBundle as unknown as {
    presets?: { name_prefix?: unknown };
    experimental?: { skip_name_prefix_for_schema?: unknown };
    targets?: Record<string, { mode?: unknown; presets?: { name_prefix?: unknown } } | null>;
  };
  if (root.experimental?.skip_name_prefix_for_schema === true) return [];
  const renaming: Array<{ name: string; development: boolean; prefix: string }> = [];
  for (const [name, target] of Object.entries(root.targets ?? {})) {
    const own = target?.presets?.name_prefix;
    const written = typeof own === "string" ? own : typeof root.presets?.name_prefix === "string" ? root.presets.name_prefix : "";
    // Who signs in always has a name; no other reference left here is known to add anything.
    const prefix = resolveExpressionForTarget(written, parsedBundle, name).value.replace(/\$\{workspace\.current_user\.[^}]+\}/g, "user");
    const known = prefix.replace(/\$\{(?:[^{}]|\$\{[^{}]*\})*\}/g, "");
    if (known !== prefix && !/[\p{L}\p{N}]/u.test(known)) continue;
    const development = target?.mode === "development";
    // The CLI keeps letters and numbers of the prefix; one with neither adds nothing.
    if ((development && prefix === "") || /[\p{L}\p{N}]/u.test(known)) renaming.push({ name, development: development && prefix === "", prefix });
  }
  return renaming;
}

/** A bundle schema whose written name a target deploys under another one. */
export interface RenamedSchema {
  key: string;
  /** The name as written in the bundle's files. */
  name: string;
  /** The schema's catalog; undefined when it can't be known from here. */
  catalog?: string;
  /** The targets that rename it. */
  targets: string[];
  /** "is created as ...", in these targets. */
  becomes: (targets: string[]) => string;
}

type SchemaMap = Record<string, { name?: unknown; catalog_name?: unknown } | null> | undefined;

function renamedSchema(key: string, name: string, catalog: unknown, targets: string[], becomes: RenamedSchema["becomes"]): RenamedSchema {
  const known = typeof catalog === "string" && !catalog.includes("${");
  return { key, name, ...(known ? { catalog } : {}), targets, becomes };
}

/** In the structural preview names are as written: the schemas that some target would rename. */
export function schemasRenamedBySomeTarget(parsedBundle: ParsedBundleConfig): RenamedSchema[] {
  const renaming = targetsRenamingSchemas(parsedBundle);
  const usesUserName = (targets: string[]) => targets.length === 1 && renaming.some(({ name, development }) => name === targets[0] && development);
  return Object.entries((parsedBundle.resources?.schemas ?? {}) as NonNullable<SchemaMap>).flatMap(([key, schema]) => {
    const name = schema?.name;
    if (typeof name !== "string" || name === "" || name.includes("${")) return [];
    // A target that gives the schema another name itself doesn't deploy the written one.
    const targets = renaming.map((target) => target.name).filter((target) => {
      const set = (own(parsedBundle.targets, target)?.resources as { schemas?: SchemaMap } | undefined)?.schemas;
      return (own(set ?? {}, key)?.name ?? name) === name;
    });
    if (targets.length === 0) return [];
    return [renamedSchema(key, name, schema?.catalog_name, targets, (among) => (usesUserName(among) ? `is created as "dev_<you>_${name}"` : "gets a name prefix"))];
  });
}

/**
 * With a target the CLI has already renamed the schemas, so the written names come from the
 * structural preview (#603). A schema counts when the target deploys it with something in
 * front of its written name. The CLI's own result is compared: its prefix rules aren't copied.
 */
export function schemasRenamedByTarget(parsedBundle: ParsedBundleConfig, preview: ParsedBundleConfig, target: string): RenamedSchema[] {
  const inTarget = (preview as unknown as { targets?: Record<string, { resources?: { schemas?: SchemaMap } } | null> })
    .targets?.[target]?.resources?.schemas;
  const everywhere = preview.resources?.schemas as SchemaMap;
  return Object.entries((parsedBundle.resources?.schemas ?? {}) as NonNullable<SchemaMap>).flatMap(([key, schema]) => {
    const written = inTarget?.[key]?.name ?? everywhere?.[key]?.name;
    const deployed = schema?.name;
    if (typeof written !== "string" || written === "" || written.includes("${") || typeof deployed !== "string") return [];
    if (deployed === written || !deployed.endsWith(written)) return [];
    return [renamedSchema(key, written, schema?.catalog_name, [target], () => `is created as "${deployed}"`)];
  });
}

/** What a target writes for one of a job's parameters in place of the bundle's value; undefined when it leaves it as it is. */
function jobParameterIn(bundle: ParsedBundleConfig, target: string, jobId: string, name: string): string | undefined {
  const parameter = jobItemIn(bundle, target, jobId, "parameters", "name", name);
  return parameter?.default === undefined || parameter.default === null ? undefined : String(parameter.default);
}

/** The same for a parameter of a task, or of the task a `for_each_task` repeats. */
function taskParameterIn(bundle: ParsedBundleConfig, target: string, task: BundleGraphNode, nested: boolean, name: string): string | undefined {
  const { task_key: key } = task.data as { task_key?: unknown };
  const item = jobItemIn(bundle, target, task.taskData?.parentJobId ?? "", "tasks", "task_key", String(key));
  const settings = nested ? (item?.for_each_task as { task?: unknown } | undefined)?.task : item;
  for (const payload of isRecord(settings) ? Object.values(settings) : []) {
    for (const field of ["base_parameters", "parameters", "named_parameters"]) {
      const values = isRecord(payload) ? payload[field] : undefined;
      if (isRecord(values) && hasOwnKey(values, name) && values[name] !== null) return String(values[name]);
    }
  }
  return undefined;
}

/** A target's own version of an item in a job's list. The CLI merges these by name, with the variables in it filled in. */
function jobItemIn(bundle: ParsedBundleConfig, target: string, jobId: string, list: "parameters" | "tasks", by: string, name: string): Record<string, unknown> | undefined {
  const jobs = (own(bundle.targets, target)?.resources as { jobs?: Record<string, unknown> } | undefined)?.jobs;
  const job = own(jobs ?? {}, jobId.replace(/^resources\.jobs\./, ""));
  const items = isRecord(job) ? job[list] : undefined;
  if (!Array.isArray(items)) return undefined;
  const filler = new VariableFiller(bundle, target);
  // The last one wins when a target has the same item twice.
  return items.findLast((item): item is Record<string, unknown> => isRecord(item) && filler.text(String(item[by])) === filler.text(name));
}

/** A value with no dot outside `${...}` and `{{...}}`: a schema's name alone, or a label. */
function isBare(value: string): boolean {
  return !value.replace(/\$\{[^}]*\}|\{\{[^}]*\}\}/g, "_").includes(".");
}

const DOMAIN_TLDS = new Set(["com", "org", "net", "edu", "gov"]);
const PYTHON_SDK_ROOTS = new Set([
  "spark",
  "pyspark",
  "databricks",
  "dbutils",
  "mlflow",
  "delta",
  "sys",
  "os",
  "logging",
  "importlib",
]);

/**
 * The bundle schema a written name points at. Only the schema's place is compared: the middle
 * of `catalog.schema.table` (when its catalog matches or is unknown), or the first of `schema.table`.
 * Two parts can also be `catalog.schema`, so the second counts after the schema's own catalog.
 */
function schemaNamedIn(
  text: string,
  schemas: RenamedSchema[],
  options?: { nonSqlString?: boolean },
): RenamedSchema | undefined {
  if (/[/\\?#@]/.test(text)) return undefined;
  // A reference such as `${var.catalog}` is one part, whatever dots it holds.
  const parts = text.replace(/\$\{[^}]*\}|\{\{[^}]*\}\}/g, "_").split(".").map((part) => part.replace(/`/g, "").toLowerCase());
  const lastPart = parts[parts.length - 1] ?? "";
  const tld = lastPart.replace(/:\d+$/, "");
  if (parts.length >= 2 && DOMAIN_TLDS.has(tld) && (parts[0] === "www" || /:\d+/.test(text) || /:\/\/|[/?#]/.test(text))) {
    return undefined;
  }
  if (options?.nonSqlString && parts.length >= 2 && FILE_EXTENSIONS.has(lastPart)) {
    return undefined;
  }
  return schemas.find((schema) => {
    if (options?.nonSqlString && schema.catalog === undefined && parts.length >= 2 && PYTHON_SDK_ROOTS.has(parts[0]!)) {
      return false;
    }
    const name = schema.name.toLowerCase();
    if (parts.length > 2) {
      return parts[1] === name && (schema.catalog === undefined || parts[0] === "_" || schema.catalog.toLowerCase() === parts[0]);
    }
    if (parts[0] === name) return true;
    return parts[1] === name && (schema.catalog === undefined || schema.catalog.toLowerCase() === parts[0]);
  });
}

/**
 * Code or task parameters that write the name of a schema this bundle defines, when a
 * target deploys that schema under a prefixed name: deploy succeeds and the run fails
 * with SCHEMA_NOT_FOUND, because only `${resources.schemas.<key>.name}` follows the rename
 * (tested on a serverless workspace, CLI v1.24.0, issue 235).
 */
export function schemaRenameIssues(
  graph: BundleGraph,
  parsedBundle: ParsedBundleConfig,
  schemas: RenamedSchema[],
  tasks: BundleGraphNode[],
): InspectorIssue[] {
  if (schemas.length === 0) return [];

  // With one target there is nothing to tell apart. Its name is added where others don't have the mistake (perTarget.ts).
  const onlyTarget = Object.keys(parsedBundle.targets ?? {}).length === 1;
  const list = (names: string[]) => (names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
  const renamed = (reader: string, schema: RenamedSchema, targets = schema.targets) =>
    `${reader} reads "${schema.name}", but ${onlyTarget ? "" : `in ${list(targets)}, `}the bundle's "${schema.name}" schema ${schema.becomes(targets)}.`;
  const matching = (text: string, options?: { nonSqlString?: boolean }) => schemaNamedIn(text, schemas, options);
  const issues: InspectorIssue[] = [];
  const add = (issue: InspectorIssue) => {
    if (!issues.some((existing) => existing.id === issue.id)) issues.push(issue);
  };

  for (const task of tasks) {
    const taskData = task.taskData;
    if (!taskData || parentJobHasGitSource(graph, task)) continue;
    // A bare value such as `bronze` may be a label or a folder as much as a schema (#1000): it
    // counts only when this task's SQL uses the parameter in a schema's place. A dotted value
    // such as `bronze.orders` is in the shape of a schema reference and always counts.
    const schemaParameters = new Set(
      (taskData.nestedTask ? [taskData, taskData.nestedTask] : [taskData]).flatMap((data) => data.fileReferences)
        .filter((ref) => ref.source !== "GIT" && ref.exists)
        .flatMap((ref) => nodeWithId(graph, `file:${ref.resolvedPath ?? ref.path}`)?.codeFacts?.schemaParameters ?? []),
    );
    const parameterMatching = (name: string, value: string) =>
      isBare(value) && !schemaParameters.has(name) ? undefined : matching(value, { nonSqlString: true });
    /** The schema a parameter names, with the targets that rename it and don't give the parameter another value. */
    const stillWritten = (name: string, value: string | undefined, valueIn: (target: string) => string | undefined) => {
      const schema = value ? parameterMatching(name, value) : undefined;
      if (!schema) return undefined;
      const targets = schema.targets.filter((target) => {
        const own = valueIn(target);
        return own === undefined || parameterMatching(name, resolveExpressionForTarget(own, parsedBundle, target).value)?.key === schema.key;
      });
      return targets.length > 0 ? { schema, targets } : undefined;
    };
    for (const data of taskData.nestedTask ? [taskData, taskData.nestedTask] : [taskData]) {
      for (const ref of data.fileReferences) {
        if (ref.source === "GIT" || !ref.exists) continue;
        const fileNode = nodeWithId(graph, `file:${ref.resolvedPath ?? ref.path}`);
        const names = fileNode?.codeFacts?.qualifiedNames ?? [];
        for (const written of names) {
          const schema = matching(written.parts.join("."), { nonSqlString: Boolean(written.fromString) });
          if (!schema) continue;
          add({
            id: `schema-renamed:${task.id}:${ref.resolvedPath}:${schema.key}`,
            severity: "warning",
            kind: "schema_renamed_in_target",
            title: renamed("This code", schema),
            taskId: task.id,
            taskName: task.displayName,
            yamlPath: ref.yamlPath,
            fixHint: `Pass \${resources.schemas.${schema.key}.name} to the task and read it in the code, if you meant the bundle's schema.`,
            ...issueLocation(ref.resolvedPath, written.line),
          });
        }
      }
      for (const parameter of data.taskParameterReferences) {
        const found = stillWritten(parameter.name, parameter.value, (target) => taskParameterIn(parsedBundle, target, task, data !== taskData, parameter.name));
        if (!found) continue;
        const { schema, targets } = found;
        add({
          id: `schema-renamed-parameter:${task.id}:${parameter.yamlPath}`,
          severity: "warning",
          kind: "schema_renamed_in_target",
          title: renamed(`Parameter "${parameter.name}"`, schema, targets),
          taskId: task.id,
          taskName: task.displayName,
          yamlPath: parameter.yamlPath,
          fixHint: `Use \${resources.schemas.${schema.key}.name} if you meant the bundle's schema.`,
          ...issueLocation(parameter.sourceFile || sourceFileForTask(task), parameter.sourceLine || undefined, parameter.sourceColumn),
        });
      }
    }
    for (const parameter of taskData.jobParameterReferences) {
      // The job parameter may reach the code under a task parameter's name: `schema: "{{job.parameters.src}}"`.
      const passedAs = (taskData.nestedTask ? [taskData, taskData.nestedTask] : [taskData]).flatMap((data) => data.taskParameterReferences)
        .filter((taskParameter) => jobParameterReferences(taskParameter.value ?? "").includes(parameter.name))
        .map((taskParameter) => taskParameter.name);
      const usedAs = [parameter.name, ...passedAs].find((name) => schemaParameters.has(name)) ?? parameter.name;
      const found = stillWritten(usedAs, parameter.default, (target) => jobParameterIn(parsedBundle, target, taskData.parentJobId, parameter.name));
      if (!found) continue;
      const { schema, targets } = found;
      add({
        id: `schema-renamed-job-parameter:${taskData.parentJobId}:${parameter.name}`,
        severity: "warning",
        kind: "schema_renamed_in_target",
        title: renamed(`Job parameter "${parameter.name}"`, schema, targets),
        resourceId: taskData.parentJobId,
        fixHint: `Use \${resources.schemas.${schema.key}.name} as the default, if you meant the bundle's schema.`,
        ...issueLocation(parameter.sourceFile || sourceFileForTask(task), parameter.sourceLine || undefined, parameter.sourceColumn),
      });
    }
  }
  return issues;
}
