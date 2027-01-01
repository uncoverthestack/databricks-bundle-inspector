/**
 * Names a resource uses for something in its own list, such as a task's `environment_variables_key`
 * (#1525). `bundle validate` passes a name the list doesn't have and deploy is refused (Databricks
 * CLI v1.34.0, 2027-01-01, two runs each). Other names of this kind have checks of their own:
 * tasks, job environments, job parameters and pipeline tables.
 */
import type { InspectorIssue } from "./analysis/findings.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import type { SourceFile } from "./jobStructure.js";
import { suggestName } from "./nameSuggestion.js";
import { findWritten, joinPath, writtenPaths, type Path } from "./settingVariables.js";
import type { YamlLocation } from "./sourceLocations.js";
import { resolveExpressionForTarget, valueAtPath } from "./targetResolution.js";
import { textsAt } from "./settingPaths.js";

type Kind = "unknown_environment_variables_key" | "unknown_served_entity";

interface NameRule {
  group: string;
  kind: Kind;
  /** Where the name is used, with `[]` for a list item. */
  uses: readonly string[];
  /** The lists that have the names, and the setting that holds the name in each. */
  lists: readonly string[];
  name: string;
  /** What the name is of, as in "environment variables". */
  what: string;
  deploySays: string;
}

const RULES: readonly NameRule[] = [
  {
    group: "jobs", kind: "unknown_environment_variables_key",
    uses: ["tasks.[].environment_variables_key", "tasks.[].for_each_task.task.environment_variables_key"],
    lists: ["environment_variables"], name: "environment_variables_key",
    what: "environment variables", deploySays: "no entry with that key is defined in the job's 'environment_variables'",
  },
  {
    group: "model_serving_endpoints", kind: "unknown_served_entity",
    uses: ["config.traffic_config.routes.[].served_entity_name", "config.traffic_config.routes.[].served_model_name"],
    lists: ["config.served_entities", "config.served_models"], name: "name",
    what: "served entity", deploySays: "Traffic Config needs to include traffic for all served entities",
  },
];

export interface ResourceNameFinding {
  kind: Kind | "not_checked";
  rule: NameRule;
  name: string;
  known: string[];
  suggestion?: string;
  resourceId: string;
  taskKey?: string;
  setting: string;
  location?: YamlLocation;
}

type Block = Record<string, unknown>;
const isBlock = (value: unknown): value is Block => typeof value === "object" && value !== null && !Array.isArray(value);
const hasReference = (text: string) => text.includes("${");

/** @param target The target the configuration is for; none when the bundle has none. */
export function findResourceNameProblems(config: ParsedBundleConfig, files: SourceFile[], target: string | undefined): ResourceNameFinding[] {
  const findings: ResourceNameFinding[] = [];
  const filled = (text: string) => resolveExpressionForTarget(text, config, target).value;
  for (const rule of RULES) {
    const resources = (config.resources as Block | undefined)?.[rule.group];
    for (const [key, resource] of Object.entries(isBlock(resources) ? resources : {})) {
      if (!isBlock(resource)) continue;
      const lists = rule.lists.map((list) => valueAtPath(resource, list.split(".")).value).filter((list) => list !== undefined && list !== null);
      const names = lists.flatMap((list) => (Array.isArray(list) ? list.map((item): unknown => (isBlock(item) ? item[rule.name] : undefined)) : [undefined]));
      // An entry without a name gets one from Databricks.
      const unnamed = lists.some((list) => Array.isArray(list) && list.some((item) => isBlock(item) && (item[rule.name] ?? "") === ""));
      if (unnamed) continue;
      const known = names.map((name) => (typeof name === "string" ? filled(name) : undefined));
      for (const use of rule.uses) {
        for (const { at, text } of textsAt(resource, use.split("."), [])) {
          const name = filled(text);
          if (known.includes(name)) continue;
          // Deploy was tested with a wrong letter, not with another letter case.
          if (known.some((other) => other?.toLowerCase() === name.toLowerCase())) continue;
          const inDoubt = hasReference(name) || known.some((other) => other === undefined || hasReference(other));
          const path: Path = ["resources", rule.group, key, ...at];
          const task = at[0] === "tasks" ? valueAtPath(resource, at.slice(0, 2)).value : undefined;
          const location = findWritten(files, writtenPaths(path, target), (written) => filled(written) === name)?.location
            ?? files.map((file) => file.locations?.get(`resources.${rule.group}.${key}`)).find(Boolean);
          const named = known.filter((other) => other !== undefined);
          const suggestion = inDoubt ? undefined : suggestName(name, named);
          findings.push({
            kind: inDoubt ? "not_checked" : rule.kind, rule, name, known: named,
            ...(suggestion ? { suggestion } : {}),
            resourceId: `resources.${rule.group}.${key}`,
            ...(isBlock(task) && typeof task.task_key === "string" ? { taskKey: task.task_key } : {}),
            setting: joinPath(at),
            ...(location ? { location } : {}),
          });
        }
      }
    }
  }
  return findings;
}

export function resourceNameIssues(findings: readonly ResourceNameFinding[]): InspectorIssue[] {
  return findings.map(({ kind, rule, name, known, suggestion, resourceId, taskKey, setting, location }) => {
    const owner = rule.group === "jobs" ? "job" : "endpoint";
    const field = setting.split(".").at(-1)!;
    const where = {
      ...(taskKey === undefined ? { resourceId } : { taskId: `${resourceId}.tasks.${taskKey}`, taskName: taskKey }),
      yamlPath: `${resourceId}.${setting}`,
      ...issueLocation(location?.file, location?.line, location?.column),
    };
    if (kind === "not_checked") {
      return {
        id: `check-incomplete:${resourceId}:${setting}`,
        severity: "info",
        kind: "check_incomplete",
        title: `Not checked: whether the ${owner} has the ${rule.what} "${name}", as a name uses a variable that isn't known yet.`,
        fixHint: "Pick a target to check it, or give the variable a value in the bundle.",
        ...where,
      };
    }
    const names = known.length > 0 ? `: ${known.map((other) => `"${other}"`).join(", ")}` : ", or add one";
    return {
      id: `${kind}:${resourceId}:${setting}`,
      severity: "error",
      kind,
      title: `${rule.what[0]!.toUpperCase()}${rule.what.slice(1)} "${name}" may not exist.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
      fixHint: `Use a ${field} the ${owner} has${names}. Deploy fails with "${rule.deploySays}".`,
      ...where,
    };
  });
}
