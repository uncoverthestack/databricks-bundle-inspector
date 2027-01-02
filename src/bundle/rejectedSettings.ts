/**
 * Settings Databricks rejects when `bundle deploy` creates the resource, though `bundle validate`
 * passes (#238): app, schema and volume names it doesn't accept, a pipeline with both `schema`
 * and `target`, a serverless pipeline with `clusters` or a lower `edition` (#1416), and a value of
 * a job's run, such as `${job.run_id}`, in a pipeline's `configuration` (#1531). Each is by the bundle's own files, and each was deployed broken and working (live, serverless, CLI
 * v1.33.0, 2026-12-24, the edition on v1.34.0, 2026-12-30, `configuration` on v1.34.0,
 * 2027-01-02, 2 runs per case).
 *
 * With no target picked, each target's own settings and variables are worked out, and the finding
 * names the targets it holds for. A value the files don't settle is not judged.
 */
import type { InspectorIssue, InspectorIssueKind } from "./analysis/findings.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation, replacementFix } from "./issueParts.js";
import { DOLLAR_RUN_TIME_REFERENCE } from "./jobSettings.js";
import type { SourceFile } from "./jobStructure.js";
import { hasOwnKey } from "./ownKeys.js";
import type { YamlLocation } from "./sourceLocations.js";
import { keyLocator } from "./targetChecks.js";
import { withBundleBrackets } from "./referenceBrackets.js";
import { resolveExpressionForTarget } from "./targetResolution.js";

export interface RejectedSetting {
  kind: Extract<InspectorIssueKind,
    "invalid_app_name" | "invalid_schema_name" | "invalid_volume_name" | "pipeline_schema_and_target" | "serverless_pipeline_clusters"
    | "serverless_pipeline_edition" | "invalid_schedule" | "dollar_job_parameter_reference">;
  /** `resources.<group>.<key>`. */
  resourceId: string;
  field: string;
  title: string;
  fixHint: string;
  /** The value as the file writes it, and one that deploys. */
  rename?: { from: string; to: string };
  location?: YamlLocation;
}

type Settings = Record<string, unknown>;

const record = (value: unknown): Settings | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Settings) : undefined;
/** A setting, or nothing when what should hold it isn't a mapping or doesn't have it. */
export const entry = (value: unknown, key: string): unknown => {
  const fields = record(value);
  return fields && hasOwnKey(fields, key) ? fields[key] : undefined;
};

/** What is wrong with one resource: `App name` `my_app` `has characters Databricks doesn't accept`. */
interface Problem {
  subject: string;
  name: string;
  what: string;
  rule: string;
  suggestion?: string;
}

const REFERENCE = /\$\{[^}]*\}/g;
/** Part of a reference, right or wrong: cleaned up, `{{var.sales}}` would become the name `sales}}`. */
const LOOKS_LIKE_REFERENCE = /[{}$]/;

/** What to do about `{{...}}` in a name: it stays as text, so changing its characters is no fix. */
function jobBracketsRule(name: string, bundle: ParsedBundleConfig): string | undefined {
  const written = /\$?\{\{[^{}]*\}\}/.exec(name)?.[0];
  if (written === undefined) return undefined;
  const corrected = withBundleBrackets(written, bundle);
  return corrected === written
    ? `Use the name itself, or a bundle variable written \${var.<name>}: ${written} isn't filled in here.`
    : `Write ${corrected} instead of ${written}, which isn't filled in here.`;
}

/**
 * An app's name. With a reference in it that the files don't fill, such as
 * `my_app_${workspace.current_user.short_name}`, only what is written around it is judged.
 */
function appNameProblem(name: string): Problem | undefined {
  const known = !name.includes("${");
  const written = name.replace(REFERENCE, "");
  const suggestion = !LOOKS_LIKE_REFERENCE.test(name)
    ? name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "")
    : "";
  // A longer one would have to be cut, which gives a name nobody wants.
  const fits = suggestion.length >= 2 && suggestion.length <= 30;
  const problem = (what: string, rule: string): Problem => ({ subject: "App name", name, what, rule, ...(fits ? { suggestion } : {}) });
  if (/[^a-z0-9-]/.test(written)) return problem("has characters Databricks doesn't accept", "Use only lowercase letters, numbers and dashes.");
  if (written.length > 30) return problem("is longer than 30 characters", "Use 2 to 30 characters.");
  if (name.startsWith("-") || name.endsWith("-")) return problem("starts or ends with a dash", "Start and end it with a letter or number.");
  if (known && name.length < 2) return problem("is shorter than 2 characters", "Use 2 to 30 characters.");
  return undefined;
}

/** Characters Databricks names in its error, in words. */
const NOT_IN_CATALOG_NAMES: ReadonlyArray<[RegExp, string]> = [
  [/ /, "a space"],
  [/\./, "a dot"],
  [/\//, "a slash"],
  [/[\u0000-\u001f\u007f]/, "a control character"],
];

/** A schema's or volume's name: Unity Catalog has one rule for both. */
function catalogNameProblem(what: "Schema" | "Volume", name: string): Problem | undefined {
  const written = name.replace(REFERENCE, "");
  const found = NOT_IN_CATALOG_NAMES.filter(([pattern]) => pattern.test(written)).map(([, words]) => words);
  if (found.length === 0) return undefined;
  const parents = what === "Schema" ? "the catalog in catalog_name" : "the catalog and schema in catalog_name and schema_name";
  // `main.sales` is most likely the full name: what is after the last dot is the schema's own.
  const ownName = written.includes(".") ? name.split(".").at(-1)! : name;
  const suggestion = LOOKS_LIKE_REFERENCE.test(name) ? "" : ownName.replace(/[ ./\u0000-\u001f\u007f]+/g, "_").replace(/^_+|_+$/g, "");
  const rule = written.includes(".")
    ? `Write only the ${what.toLowerCase()}'s own name here, and ${parents}.`
    : `Use a name without spaces, dots or slashes.`;
  return { subject: `${what} name`, name, what: `has ${found.join(" and ")}`, rule, ...(suggestion ? { suggestion } : {}) };
}

const NAME_CHECKS = [
  { group: "apps", kind: "invalid_app_name", problem: appNameProblem },
  { group: "schemas", kind: "invalid_schema_name", problem: (name: string) => catalogNameProblem("Schema", name) },
  { group: "volumes", kind: "invalid_volume_name", problem: (name: string) => catalogNameProblem("Volume", name) },
] as const;

/** One resource as one target deploys it. */
export interface Deployed {
  target: string | undefined;
  own: Settings | undefined;
  override: Settings | undefined;
  /** A field's value there: the target's own, else the resource's. Text has its variables filled in. */
  value: (field: string) => unknown;
}

/** What each target deploys of a group's resources, with its variables filled in. */
export function deployedResources(cliOutput: unknown, activeTarget?: string | null) {
  const bundle = cliOutput as ParsedBundleConfig;
  const targets = record(entry(cliOutput, "targets")) ?? {};
  // With a target picked, the CLI prints that target's settings filled in, and no `targets`.
  const resolved = Object.keys(targets).length === 0;
  const names: Array<string | undefined> = resolved ? [activeTarget ?? undefined] : Object.keys(targets);

  /** Each resource of a group, with what every target that has it deploys. */
  const resourcesOf = (group: string): Array<{ key: string; deployed: Deployed[] }> => {
    const base = record(entry(entry(cliOutput, "resources"), group)) ?? {};
    const inTarget = (target: string | undefined) =>
      target === undefined ? undefined : record(entry(entry(entry(targets, target), "resources"), group));
    const keys = new Set([...Object.keys(base), ...names.flatMap((target) => Object.keys(inTarget(target) ?? {}))]);
    return [...keys].map((key) => ({
      key,
      deployed: names.flatMap((target): Deployed[] => {
        const own = record(entry(base, key));
        const override = record(entry(inTarget(target), key));
        if (!own && !override) return [];
        const value = (field: string) => {
          const written = entry(override, field) ?? entry(own, field);
          return typeof written === "string" ? resolveExpressionForTarget(written, bundle, target).value : written;
        };
        return [{ target, own, override, value }];
      }),
    }));
  };
  return { resolved, resourcesOf };
}

/**
 * The ids of the resources whose name is judged below. A name that is only a reference the files
 * don't fill, on any target, is not one of them.
 */
export function resourcesWithJudgedName(cliOutput: unknown, activeTarget?: string | null): Set<string> {
  const { resourcesOf } = deployedResources(cliOutput, activeTarget);
  const judged = (name: unknown) => typeof name === "string" && name.replace(REFERENCE, "") !== "";
  return new Set(
    NAME_CHECKS.flatMap(({ group }) =>
      resourcesOf(group)
        .filter(({ deployed }) => deployed.length > 0 && deployed.every((at) => judged(at.value("name"))))
        .map(({ key }) => `resources.${group}.${key}`)),
  );
}

/**
 * @param cliOutput What `bundle validate -o json` prints, before any path in it is changed.
 * @param activeTarget The target the CLI resolved, if any.
 */
export function findRejectedSettings(cliOutput: unknown, files: SourceFile[], activeTarget?: string | null): RejectedSetting[] {
  const { resolved, resourcesOf } = deployedResources(cliOutput, activeTarget);
  const bundle = cliOutput as ParsedBundleConfig;
  // With a target picked, the CLI puts its prefix (`dev_ana_`) in front of a schema's name, which the file doesn't have.
  const prefixed = resolved && Boolean(entry(entry(cliOutput, "presets"), "name_prefix"));
  const locate = keyLocator(files);
  const findings: RejectedSetting[] = [];

  /**
   * One finding per mistake in each place that writes the field, however many targets it is wrong
   * on. A place that some targets deploy without the problem names the ones that have it.
   *
   * @param within The setting that holds the field, when the resource doesn't itself.
   */
  const report = (
    kind: RejectedSetting["kind"], group: string, key: string, field: string, deployed: Deployed[],
    problemOf: (deployed: Deployed) => Problem | undefined, within: string[] = [],
  ) => {
    const isName = field === "name" && within.length === 0;
    const fieldPath = [...within, field];
    const mistakes = new Map<string, Array<{ problem: Problem; at: Deployed; inOverride: boolean }>>();
    for (const at of deployed) {
      const problem = problemOf(at);
      if (!problem) continue;
      const inOverride = (entry(at.override, field) ?? undefined) !== undefined;
      const mistake = `${inOverride ? `target:${at.target}` : "own"} ${problem.what}`;
      mistakes.set(mistake, [...(mistakes.get(mistake) ?? []), { problem, at, inOverride }]);
    }
    const everywhere = [...mistakes.values()].flat().length === deployed.length;
    const ownMistakes = [...mistakes.values()].filter(([first]) => !first!.inOverride).length;
    let ownReported = false;
    for (const on of mistakes.values()) {
      const { problem, at, inOverride } = on[0]!;
      const written = entry(inOverride ? at.override : at.own, field);
      // A variable can give each target its own wrong value: the line's own text names them all.
      const values = [...new Set(on.map((each) => each.problem.name))];
      const same = values.length === 1;
      const suggestion = same ? problem.suggestion : undefined;
      const text = typeof written === "string" ? written : "";
      const refilled = isName ? withBundleBrackets(text, bundle) : text;
      const rename = suggestion && !text.includes("${") ? suggestion : refilled !== text && !refilled.includes("{{") ? refilled : undefined;
      const quoted = (list: Array<string | undefined>) => list.map((text) => `"${text}"`).join(", ");
      // A target's own line says which target it is. Two mistakes on one line need telling apart.
      const where = resolved || (everywhere && (inOverride || ownMistakes === 1))
        ? ""
        : ` on ${on.length === 1 ? "target" : "targets"} ${quoted(on.map((each) => each.at.target))}`;
      const inTarget = inOverride ? at.target : resolved ? (activeTarget ?? undefined) : undefined;
      const locateField = (path: string[]) =>
        // A wrong name is the value itself, which is also the only place a quick fix may edit.
        (isName ? locate(path, "value") : undefined) ?? locate(path);
      const location =
        (inTarget ? locateField(["targets", inTarget, "resources", group, key, ...fieldPath]) : undefined) ??
        locateField(["resources", group, key, ...fieldPath]) ?? locate(["resources", group, key]) ??
        (inTarget ? locate(["targets", inTarget, "resources", group, key]) : undefined);
      findings.push({
        kind,
        resourceId: `resources.${group}.${key}`,
        field: inOverride || ownReported ? `${fieldPath.join(".")}@${at.target}` : fieldPath.join("."),
        title: `${problem.subject} "${same ? problem.name : String(written)}" ${problem.what}${where}, so deploy may fail.`,
        fixHint: suggestion ? `${problem.rule} Try "${suggestion}".` : same ? problem.rule : `${problem.rule} It is ${quoted(values)} there.`,
        ...(rename ? { rename: { from: text, to: rename } } : {}),
        ...(location ? { location } : {}),
      });
      ownReported ||= !inOverride;
    }
  };

  for (const { group, kind, problem } of NAME_CHECKS) {
    for (const { key, deployed } of resourcesOf(group)) {
      report(kind, group, key, "name", deployed, (at) => {
        const name = at.value("name");
        if (typeof name !== "string" || name === "") return undefined;
        const found = problem(name);
        const rule = jobBracketsRule(name, bundle);
        if (found && rule) return { ...found, rule };
        if (found && prefixed && group === "schemas" && !name.includes(".")) delete found.suggestion;
        return found;
      });
    }
  }

  // A value from a variable nothing fills may be empty, which is the same as not set.
  const isSet = (value: unknown) => typeof value === "string" && value !== "" && !value.includes("${var.");
  const isServerless = (at: Deployed) => [true, "true"].includes(at.value("serverless") as boolean | string);
  for (const { key, deployed } of resourcesOf("pipelines")) {
    report("pipeline_schema_and_target", "pipelines", key, "target", deployed, (at) =>
      isSet(at.value("schema")) && isSet(at.value("target"))
        ? { subject: "Pipeline", name: key, what: "sets both schema and target", rule: "Keep schema and remove target, which is the older name for the same setting." }
        : undefined);
    report("serverless_pipeline_clusters", "pipelines", key, "clusters", deployed, (at) => {
      // The CLI adds a target's clusters to the pipeline's own.
      const clusters = [entry(at.own, "clusters"), entry(at.override, "clusters")].some((list) => Array.isArray(list) && list.length > 0);
      return clusters && isServerless(at)
        ? {
            subject: "Pipeline",
            name: key,
            what: "is serverless and also sets clusters",
            rule: "Remove clusters: Databricks manages a serverless pipeline's compute. To use your own clusters, remove serverless: true.",
          }
        : undefined;
    });
    report("serverless_pipeline_edition", "pipelines", key, "edition", deployed, (at) => {
      const edition = at.value("edition");
      // CORE, PRO and ADVANCED are all there is, in capitals or not.
      return typeof edition === "string" && /^(core|pro)$/i.test(edition) && isServerless(at)
        ? {
            subject: "Pipeline",
            name: key,
            what: `is serverless and sets edition ${edition}`,
            rule: "Remove edition, or set it to ADVANCED: a serverless pipeline takes no other. To keep this edition, remove serverless: true.",
          }
        : undefined;
    });
    // The same pipelines, as if their `configuration` were all there is.
    const settings = deployed.map((at): Deployed => {
      const own = record(entry(at.own, "configuration"));
      const override = record(entry(at.override, "configuration"));
      return {
        target: at.target, own, override,
        value: (name) => {
          const written = entry(override, name) ?? entry(own, name);
          return typeof written === "string" ? resolveExpressionForTarget(written, bundle, at.target).value : written;
        },
      };
    });
    for (const name of new Set(settings.flatMap(({ own, override }) => [...Object.keys(own ?? {}), ...Object.keys(override ?? {})]))) {
      report("dollar_job_parameter_reference", "pipelines", key, name, settings, (at) => {
        const value = at.value(name);
        const found = typeof value === "string" ? [...value.matchAll(DOLLAR_RUN_TIME_REFERENCE)][0] : undefined;
        return found
          ? {
              subject: "Pipeline",
              name: key,
              what: `has ${found[0]} in configuration "${name}"`,
              rule: `Write the value itself, or remove "${name}". Only a job's own settings can use a value of its run: here, {{${found[1]}}} stays as text.`,
            }
          : undefined;
      }, ["configuration"]);
    }
  }
  return findings;
}

/** The findings as the issue list shows them. */
export function rejectedSettingIssues(findings: readonly RejectedSetting[]): InspectorIssue[] {
  return findings.map(({ kind, resourceId, field, title, fixHint, rename, location }) => ({
    id: `rejected-setting:${kind}:${resourceId}.${field}`,
    severity: "error",
    kind,
    title,
    resourceId,
    yamlPath: `${resourceId}.${field.split("@")[0]}`,
    fixHint,
    ...(rename && location ? { fix: replacementFix(rename.from, rename.to) } : {}),
    ...issueLocation(location?.file, location?.line, location?.column),
  }));
}
