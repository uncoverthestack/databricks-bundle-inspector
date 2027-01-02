/**
 * With no target picked, nothing is deployed as the bundle writes it: each target changes it first.
 * So every check runs on each target's own version of the bundle, and a finding stays if a target
 * has it. One that only some have names them. Before, the checks read the bundle as written, and a
 * list of finding kinds was checked again per target (#1291, #1436): any kind not on it was wrong.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { InspectorIssue, InspectorIssueKind } from "./analysis/findings.js";
import { resourcesOnTarget } from "./diff/drawnVersion.js";
import { isRecord, VariableFiller, withOverride } from "./diff/resolvedResources.js";
import { WrittenBundle } from "./diff/writtenBundle.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { BUNDLE_FILE_NAMES, rootIncludedFiles } from "./includeFiles.js";
import type { NotChecked } from "./notChecked.js";
import { own } from "./ownKeys.js";
import { outsideReportVariables } from "./reportVariableSources.js";
import { TARGET_CHECK_KINDS } from "./targetChecks.js";
import { writtenVariable } from "./targetResolution.js";

/** The settings outside `resources` that a target can add to and the checks read. */
const SECTIONS = ["artifacts", "sync", "workspace", "presets", "permissions"] as const;

/**
 * The checks that look at each target themselves, and name it in their own words where only some
 * have the mistake. They run once, on the bundle as written.
 */
const LOOKS_AT_EACH_TARGET: ReadonlySet<InspectorIssueKind> = new Set<InspectorIssueKind>([
  ...TARGET_CHECK_KINDS,
  "continuous_pipeline_in_job",
  "empty_bundle_name_in_root_path",
  "missing_bundle_name",
  "unresolved_variable",
  "variable_reference_loop",
  "wheel_artifact_without_build",
]);

/** A resource written without any settings stays empty, unless the target gives it some: merged, it would look filled in. */
function withEmptyOnes(resources: Record<string, Record<string, unknown>>, shared: unknown, overrides: unknown): Record<string, unknown> {
  const out: Record<string, Record<string, unknown>> = { ...resources };
  for (const [type, group] of Object.entries(isRecord(shared) ? shared : {})) {
    for (const [key, body] of Object.entries(isRecord(group) ? group : {})) {
      const inTarget = isRecord(overrides) ? own(overrides, type) : undefined;
      if (body === null && !(isRecord(inTarget) && own(inTarget, key))) out[type] = { ...out[type], [key]: null };
    }
  }
  return out;
}

/**
 * The bundle with only the variables whose value its files settle for one target. Left out, and so
 * not filled in: one set outside the files, such as by `BUNDLE_VAR_region`, as that value wins, and
 * a `lookup`, which only a sign-in answers.
 */
function withSettledVariables(config: ParsedBundleConfig, bundleRoot: string, name: string): ParsedBundleConfig {
  const outside = new Set(outsideReportVariables(bundleRoot, name).map((variable) => variable.name));
  const target = own(config.targets, name);
  // "*": the file that sets them can't be read, so any variable may be in it.
  const isSettled = (variable: string) => !outside.has("*") && !outside.has(variable) && !writtenVariable(config, variable, name)?.lookup;
  const kept = (variables: unknown) => Object.fromEntries(Object.entries(isRecord(variables) ? variables : {}).filter(([variable]) => isSettled(variable)));
  return {
    ...config,
    variables: kept(config.variables),
    targets: { ...config.targets, [name]: isRecord(target) ? { ...target, variables: kept(target.variables) } : target },
  } as unknown as ParsedBundleConfig;
}

/** The bundle as if `target` were its only one, with what it sets merged in. */
function onlyTarget(config: ParsedBundleConfig, known: { config: ParsedBundleConfig; written: WrittenBundle }, name: string): ParsedBundleConfig {
  const target = own(config.targets, name);
  const body: Record<string, unknown> = isRecord(target) ? target : {};
  const merged = Object.fromEntries(
    SECTIONS.flatMap((section) => {
      const value = withOverride((config as unknown as Record<string, unknown>)[section], body[section]);
      return value === undefined || value === null ? [] : [[section, value]];
    }),
  );
  const { resources: overrides, ...rest } = body;
  return { ...config, ...merged, resources: withEmptyOnes(resourcesOnTarget(known, name), config.resources, overrides), targets: { [name]: rest } } as unknown as ParsedBundleConfig;
}

/** Such as `Targets "dev" and "prod": `. */
function targetWords(names: readonly string[]): string {
  const quoted = names.map((name) => `"${name}"`);
  const listed = quoted.length < 2 ? quoted.join() : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
  return `Target${names.length > 1 ? "s" : ""} ${listed}: `;
}

/** Says which targets a finding is about, when the others don't have it. */
function inTargets(issue: InspectorIssue, names: readonly string[]): InspectorIssue {
  // Some already say it themselves: `Target "prod" lists environment "e" again`.
  if (/\btargets?\b/i.test(issue.title) && names.every((name) => issue.title.includes(`"${name}"`))) return issue;
  return { ...issue, id: `${issue.id}:in:${names.join()}`, title: `${targetWords(names)}${issue.title}` };
}

/**
 * What the checks couldn't look at in a target's version and the bundle as written doesn't say: a job
 * only a target has, or a path that is a workspace one once its variable is filled in (#1535).
 */
function notCheckedOnTargets(asWritten: readonly NotChecked[], found: ReadonlyMap<string, readonly NotChecked[]>): NotChecked[] {
  const said = new Set(asWritten.map(({ text }) => text));
  const kept = new Map<string, { item: NotChecked; names: string[] }>();
  for (const [target, items] of found) {
    for (const item of items) {
      if (said.has(item.text)) continue;
      const same = kept.get(item.text);
      if (same) same.names.push(target);
      else kept.set(item.text, { item, names: [target] });
    }
  }
  return [...kept.values()].map(({ item, names }) => (names.length === found.size ? item : { ...item, text: `${targetWords(names)}${item.text}` }));
}

/** The findings on one version of the bundle, and what the checks couldn't look at in it. */
export interface Checked {
  issues: InspectorIssue[];
  notChecked: NotChecked[];
}

/**
 * What at least one target has, and in `notChecked` only what the bundle as written doesn't say
 * already. If a target's version can't be worked out, the findings on the bundle as written stay: an
 * extra warning is better than a silent gap. `targetsChecked` is false then, as a job that only a
 * target writes was not checked.
 *
 * @param asWritten The findings on the bundle as written.
 * @param findingsOf The findings for one target's version, made the same way.
 */
export async function findingsOnTargets(
  asWritten: Checked,
  config: ParsedBundleConfig,
  bundleRoot: string,
  findingsOf: (config: ParsedBundleConfig, target: string) => Promise<Checked>,
): Promise<Checked & { targetsChecked: boolean }> {
  const targets = Object.keys(config.targets ?? {});
  const unchanged = { issues: asWritten.issues, notChecked: [], targetsChecked: false };
  if (targets.length === 0) return unchanged;
  const found = new Map<string, Checked>();
  try {
    const files = [BUNDLE_FILE_NAMES.find((name) => existsSync(path.join(bundleRoot, name))) ?? BUNDLE_FILE_NAMES[0]!, ...rootIncludedFiles(bundleRoot, config.include)];
    const texts = await Promise.all(files.map(async (file) => ({ file: file.split(path.sep).join("/"), text: await readFile(path.join(bundleRoot, file), "utf8") })));
    for (const target of targets) {
      const known = withSettledVariables(config, bundleRoot, target);
      const written = new WrittenBundle("new", texts, (text, name) => String(new VariableFiller(known, name).text(text)));
      found.set(target, await findingsOf(onlyTarget(config, { config: known, written }, target), target));
    }
  } catch {
    return unchanged;
  }

  const kept = new Map<string, { issue: InspectorIssue; names: string[] }>();
  for (const [target, { issues }] of found) {
    for (const issue of issues) {
      if (LOOKS_AT_EACH_TARGET.has(issue.kind)) continue;
      // A finding's id holds its line, so the same mistake in two places is two findings.
      const mistake = JSON.stringify([issue.id, issue.title, issue.line]);
      const same = kept.get(mistake);
      if (!same) kept.set(mistake, { issue, names: [target] });
      else if (same.names.at(-1) !== target) same.names.push(target);
    }
  }
  const issues = [
    ...asWritten.issues.filter(({ kind }) => LOOKS_AT_EACH_TARGET.has(kind)),
    ...[...kept.values()].map(({ issue, names }) => (names.length === targets.length ? issue : inTargets(issue, names))),
  ];
  const notChecked = notCheckedOnTargets(asWritten.notChecked, new Map([...found].map(([target, checked]) => [target, checked.notChecked])));
  return { issues, notChecked, targetsChecked: true };
}
