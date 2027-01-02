/**
 * `${var.*}` references in settings outside a job's tasks whose variable the bundle doesn't
 * declare (#229). Tasks have their own check in issues.ts.
 *
 * With a target, `bundle validate` stops at one of them ("reference does not exist") and names
 * no line. The structural preview stops before the CLI fills variables in, so it says nothing.
 * Each rule was checked on Databricks CLI v1.33.0, one bundle per case:
 *
 * - The CLI fills in every value in the merged configuration, whether or not it is used: any
 *   resource setting, `workspace`, `run_as`, `permissions`, `presets`, `artifacts`, `sync`,
 *   `scripts` env, `definitions`, and a variable's own default, description and lookup. Keys
 *   are left as written.
 * - A target's own value replaces the bundle's before that, so it can remove a reference: only
 *   a plain value reached through mappings does. Lists are joined first and merged by their
 *   keys later, an empty mapping adds nothing, and `null` is ignored.
 * - That is why `${resources...}` differs: deploy fills it in, after the lists are merged. So a
 *   target's own task, parameter or cluster replaces such a reference in the bundle's one of the
 *   same name (v1.34.0, 2026-12-31, #1453).
 * - A target's `run_as` replaces the bundle's whole.
 * - A target can only set a variable the bundle declares, in any of its files. Another name under
 *   its `variables` stops that target ("is not defined but is assigned a value"), used or not and
 *   whatever it is set to, `null` too.
 */
import type { SourceFile } from "./jobStructure.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { isAtLeastVersion } from "../databricksCli/parsing.js";
import { itemId, joinedList, VariableFiller } from "./diff/resolvedResources.js";
import { suggestName } from "./nameSuggestion.js";
import { hasOwnKey, own } from "./ownKeys.js";
import type { YamlLocation } from "./sourceLocations.js";
import { AUTH_FIELDS, ESCAPED_REFERENCE_CLI_VERSION, variableReferences } from "./targetChecks.js";
import { isFullFormOverride, splitVariableReference, unresolvedVariableForTarget, valueAtPath, writtenVariable } from "./targetResolution.js";

export type Path = (string | number)[];

export interface UnresolvedSettingVariable {
  /** As written after `var.`: `cluster.node_type_id`. Empty for a bare `${var}`. */
  variable: string;
  /** The variable that has no value, when the one written is declared and its value uses it. */
  missing?: string;
  /** `resources.jobs.nightly.tags.owner`, or `targets.prod.resources...` for a target's own. */
  yamlPath: string;
  /** The resource it belongs to, e.g. `resources.jobs.nightly`. */
  resourceId?: string;
  /** The targets it fails, when that isn't all of them. */
  targets: string[];
  /** Written in a variable's own definition. Reported only when nothing that uses it is. */
  inVariable: boolean;
  /** Not a reference: a target gives this variable a value. Once per variable, at the first target. */
  assigned?: true;
  location?: YamlLocation;
  /** Written once and used here through a YAML alias, so `location` is the alias's line. */
  throughAlias?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `resources.jobs.a.tasks[0]`, as the YAML location maps write a path. */
export function joinPath(path: Path): string {
  return path.reduce<string>((text, part) => (typeof part === "number" ? `${text}[${part}]` : text ? `${text}.${part}` : part), "");
}

/** Settings whose `${...}` has a finding of its own (see targetChecks.ts), by path from the bundle's or target's top. */
function hasOwnFinding(path: Path): boolean {
  const [section, key, field] = path;
  return (section === "bundle" && key === "name" && path.length === 2) ||
    (section === "workspace" && path.length === 2 && (AUTH_FIELDS as readonly string[]).includes(String(key))) ||
    (section === "scripts" && field === "content" && path.length === 3);
}

/** The CLI also fails on a bare `${var}`: it crashes, up to v1.33.0 at least (#1163). */
function hasBareVariable(value: string, honourEscapes: boolean): boolean {
  return [...value.matchAll(/\$\{var\}/g)].some((match) => !(honourEscapes && match.index > 0 && value[match.index - 1] === "$"));
}

/** Whether a target's own settings replace the value the bundle has at a path. */
function replacedByTarget(target: unknown, path: Path): boolean {
  if (path[0] === "run_as") return isRecord(target) && target.run_as !== undefined && target.run_as !== null;
  if (path[0] === "variables" && typeof path[1] === "string" && (path[2] === "default" || path[2] === "value")) {
    const overrides = isRecord(target) ? target.variables : undefined;
    if (!isRecord(overrides) || !hasOwnKey(overrides, path[1])) return false;
    const override = overrides[path[1]];
    if (!isFullFormOverride(override)) return override !== null && override !== undefined;
    return [override.default, override.value, override.lookup].some((value) => value !== undefined && value !== null);
  }
  return replaces(target, path);
}

/** Whether `override` has a plain value where the bundle has the one at a path, reached through mappings only. */
function replaces(override: unknown, path: Path): boolean {
  let value = override;
  for (const part of path) {
    if (value === undefined || value === null || Array.isArray(value)) return false;
    // A plain value where the bundle has a mapping or a list: the CLI stops there with its own
    // error ("cannot merge map with string"), before it reads the variables.
    if (!isRecord(value)) return true;
    value = typeof part === "string" && hasOwnKey(value, part) ? value[part] : undefined;
  }
  return value !== undefined && value !== null && typeof value !== "object";
}

/**
 * Whether a target's own item replaces the value at a path in a list the CLI merges by name, such
 * as `resources.jobs.nightly.tasks[0].pipeline_task.pipeline_id`. Names are compared with their
 * variables filled in, as the CLI does.
 */
function replacedInItem(bundle: ParsedBundleConfig, target: string, path: Path): boolean {
  const [section, type, , list, index, ...inItem] = path;
  const joining = section === "resources" && typeof index === "number" ? joinedList(String(type), String(list)) : undefined;
  if (!joining) return false;
  const filler = new VariableFiller(bundle, target);
  const idOf = (item: Record<string, unknown>) => {
    const name = item[joining.name];
    return itemId({ [joining.name]: typeof name === "string" ? filler.text(name) : name }, joining);
  };
  const item = valueAtPath(bundle, path.slice(0, 5)).value;
  const items = valueAtPath(own(bundle.targets, target), path.slice(0, 4)).value;
  return isRecord(item) && Array.isArray(items) &&
    items.some((other) => isRecord(other) && (joining.replace === true || replaces(other, inItem)) && idOf(other) === idOf(item));
}

/** Every string under a value, with its path. */
function* stringsIn(value: unknown, path: Path, skip: (path: Path) => boolean): Generator<{ path: Path; text: string }> {
  if (skip(path)) return;
  if (typeof value === "string") yield { path, text: value };
  else if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* stringsIn(item, [...path, index], skip);
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) yield* stringsIn(item, [...path, key], skip);
}

/** The paths a setting may be written at, given its path in the CLI's output. */
export function writtenPaths(path: Path, target: string | undefined): Path[] {
  // With a target, the CLI's output has the target's own settings merged in.
  const places: Path[] = path[0] === "targets" || !target ? [path] : [["targets", target, ...path], path];
  return places.flatMap((place) => {
    const at = place[0] === "targets" ? 2 : 0;
    if (place[at] !== "variables" || (place[at + 2] !== "default" && place[at + 2] !== "value")) return [place];
    // The CLI prints a target's `name: value` as `name: {default: value}`, and the value it uses as `value`.
    const [variable, inside] = [place.slice(0, at + 2), place.slice(at + 3)];
    return [[...variable, "default", ...inside], [...variable, "value", ...inside], ...(at > 0 ? [[...variable, ...inside]] : [])];
  });
}

/**
 * Where a reference is written, given its setting's path in the CLI's output. The text itself can
 * differ from the file's: with a target, the CLI has filled some of its variables in.
 */
export function findWritten(files: SourceFile[], places: Path[], reference: string | ((text: string) => boolean)): { path: Path; text: string; location: YamlLocation; throughAlias: boolean } | undefined {
  const at = (file: SourceFile, path: Path, text: unknown) => {
    if (typeof text !== "string" || !(typeof reference === "string" ? text.includes(reference) : reference(text))) return undefined;
    // What an alias brings in has no lines of its own: the nearest setting above it has one.
    for (let length = path.length; length > 0; length--) {
      const location = file.locations?.get(joinPath(path.slice(0, length)));
      if (location) return { path, text, location, throughAlias: length < path.length };
    }
    return undefined;
  };
  for (const place of places) {
    for (const file of files) {
      const found = at(file, place, valueAtPath(file.doc, place).value);
      if (found) return found;
    }
  }
  // The CLI joins and sorts some lists, so an item can have moved.
  const anyIndex = (path: Path) => path.map((part) => (typeof part === "number" ? "[]" : part)).join("\u0000");
  for (const place of places) {
    const listAt = place.findIndex((part) => typeof part === "number");
    if (listAt < 0) continue;
    const list = place.slice(0, listAt);
    for (const file of files) {
      for (const { path, text } of stringsIn(valueAtPath(file.doc, list).value, list, () => false)) {
        const found = anyIndex(path) === anyIndex(place) ? at(file, path, text) : undefined;
        if (found) return found;
      }
    }
  }
  return undefined;
}

/** A setting's text, where the CLI's output has it. */
export interface ReachedSetting {
  path: Path;
  text: string;
  /** The path from the bundle's top, or from the target's for one a target writes. */
  local: Path;
  inTarget: boolean;
  /** The targets that deploy this text, so not one that replaces it; `undefined` stands for none picked. */
  reaching: (string | undefined)[];
  /** How many targets `reaching` has when it is all of them. */
  everywhere: number;
}

/**
 * Every text with a reference in it that at least one target has as it is written.
 *
 * @param target The target picked; none in the structural preview.
 * @param when `"variables"`: as the CLI fills in `${var.*}`, with a target's list items only added
 *   to the bundle's. `"deploy"`: as it deploys, with the items of one name merged.
 */
export function* settingsReached(cliOutput: ParsedBundleConfig, target: string | undefined, when: "variables" | "deploy"): Generator<ReachedSetting> {
  const bundleTargets = target ? {} : isRecord(cliOutput.targets) ? cliOutput.targets : {};
  const names = Object.keys(bundleTargets);
  function* read(config: unknown, prefix: Path, among: (string | undefined)[], everywhere: number): Generator<ReachedSetting> {
    const inTarget = prefix.length > 0;
    const skip = (path: Path) => {
      const local = path.slice(prefix.length);
      return local[0] === "include" || (!inTarget && local[0] === "targets") || hasOwnFinding(local);
    };
    for (const { path, text } of stringsIn(config, prefix, skip)) {
      if (!text.includes("{")) continue;
      const local = path.slice(prefix.length);
      const reaching = inTarget ? among : among.filter((name) => name === undefined ||
        !(replacedByTarget(own(bundleTargets, name), local) || (when === "deploy" && replacedInItem(cliOutput, name, local))));
      if (reaching.length > 0) yield { path, text, local, inTarget, reaching, everywhere };
    }
  }
  if (target) return yield* read(cliOutput, [], [target], 1);
  yield* read(cliOutput, [], names.length > 0 ? names : [undefined], Math.max(1, names.length));
  for (const [name, config] of Object.entries(bundleTargets)) yield* read(config, ["targets", name], [name], Infinity);
}

/**
 * The references outside tasks that no value can be found for, one per setting and variable.
 *
 * @param cliOutput The CLI's own output: the structural preview's, or a target's.
 * @param target The target picked; none in the structural preview.
 */
export function findUnresolvedSettingVariables(
  cliOutput: ParsedBundleConfig,
  files: SourceFile[],
  target: string | undefined,
  cliVersion?: string,
): UnresolvedSettingVariable[] {
  const honourEscapes = !cliVersion || isAtLeastVersion(cliVersion, ESCAPED_REFERENCE_CLI_VERSION) !== false;
  const found: UnresolvedSettingVariable[] = [];

  /** The targets among `among` in which the variable has no value; `undefined` stands for none picked. */
  const failing = (variable: string, among: (string | undefined)[], inResource: boolean) => among.flatMap((name) => {
    const unresolved = unresolvedVariableForTarget(cliOutput, variable, name ?? null, inResource);
    // Values that refer to each other have variable_reference_loop.
    if (!unresolved || unresolved.cause?.kind === "loop") return [];
    const missing = unresolved.cause?.kind === "missing" ? unresolved.cause.variable : variable;
    // Declared with no value: the CLI says so itself with a target, and the preview can't know.
    const declared = splitVariableReference(missing).name;
    if (own(cliOutput.variables, declared) !== undefined && !writtenVariable(cliOutput, declared, name)) return [];
    return [{ name, missing }];
  });

  for (const { path, text, local, inTarget, reaching, everywhere } of settingsReached(cliOutput, target, "variables")) {
    if (!text.includes("${var")) continue;
    // A task's own references are checked with the task, except where only a target writes them.
    const checkedWithTask = !inTarget && local[0] === "resources" && local[1] === "jobs" && local[3] === "tasks";
    const add = (variable: string, affected: (string | undefined)[], missing?: string) => {
      const written = findWritten(files, writtenPaths(path, target), variable ? `\${var.${variable}}` : "${var}");
      // With a target, the CLI builds some settings from others (`file_path` from `root_path`):
      // only what the files write is listed.
      if (target && !written) return;
      found.push({
        variable,
        ...(missing !== undefined && missing !== variable ? { missing } : {}),
        yamlPath: joinPath(written?.path ?? path),
        ...(local[0] === "resources" && local.length > 2 ? { resourceId: joinPath(local.slice(0, 3)) } : {}),
        targets: affected.length < everywhere ? affected.filter((name): name is string => name !== undefined) : [],
        inVariable: local[0] === "variables",
        ...(written ? { location: written.location, throughAlias: written.throughAlias } : {}),
      });
    };
    if (hasBareVariable(text, honourEscapes)) add("", reaching);
    if (checkedWithTask) continue;
    const variables = variableReferences(text, honourEscapes).filter((name) => name.startsWith("var.")).map((name) => name.slice(4));
    for (const variable of new Set(variables)) {
      const failures = failing(variable, reaching, local[0] === "resources");
      if (failures.length > 0) add(variable, failures.map(({ name }) => name), failures[0]!.missing);
    }
  }
  return target ? onePerPlace(found) : withUndeclared(onePerPlace(found), cliOutput, files);
}

/** Adds the variables that targets set and the bundle doesn't declare, and those targets to the findings on their uses. */
function withUndeclared(found: UnresolvedSettingVariable[], cliOutput: ParsedBundleConfig, files: SourceFile[]): UnresolvedSettingVariable[] {
  const targets = Object.entries(isRecord(cliOutput.targets) ? cliOutput.targets : {});
  const setBy = new Map<string, string[]>();
  for (const [target, config] of targets) {
    for (const variable of Object.keys(isRecord(config) && isRecord(config.variables) ? config.variables : {})) {
      if (own(cliOutput.variables, variable) === undefined) setBy.set(variable, [...(setBy.get(variable) ?? []), target]);
    }
  }
  if (setBy.size === 0) return found;
  const unlessAll = (names: string[]) => (names.length < targets.length ? names : []);
  const uses = found.map((finding) => {
    const setting = setBy.get(splitVariableReference(finding.missing ?? finding.variable).name);
    return setting && finding.targets.length > 0 ? { ...finding, targets: unlessAll([...new Set([...finding.targets, ...setting])]) } : finding;
  });
  const assigned = [...setBy].map(([variable, names]): UnresolvedSettingVariable => {
    const path: Path = ["targets", names[0]!, "variables", variable];
    const location = files.map((file) => file.locations?.get(joinPath(path))).find((at) => at !== undefined);
    return { variable, yamlPath: joinPath(path), targets: unlessAll(names), inVariable: true, assigned: true, ...(location ? { location } : {}) };
  });
  return [...uses, ...assigned];
}

/** Settings an anchor writes once for several places have one mistake: listed once, with every target it fails. */
function onePerPlace(found: UnresolvedSettingVariable[]): UnresolvedSettingVariable[] {
  const kept = new Map<string, UnresolvedSettingVariable>();
  for (const finding of found) {
    const { file, line, column } = finding.location ?? {};
    const place = finding.location && !finding.throughAlias
      ? [file, line, column]
      : [finding.yamlPath.replace(/^targets\.[^.]+\./, "")];
    const key = [...place, finding.variable, finding.missing].join("\u0000");
    const first = kept.get(key);
    // No targets means all of them.
    if (first) first.targets = first.targets.length > 0 && finding.targets.length > 0 ? [...new Set([...first.targets, ...finding.targets])] : [];
    else kept.set(key, { ...finding });
  }
  return [...kept.values()];
}

/**
 * The reference a misspelled one is likely meant to be: one name in it corrected, and only when
 * the bundle has a value there. `clustr.node_type_id` gives `cluster.node_type_id`.
 */
export function suggestReference(bundle: ParsedBundleConfig, reference: string): string | undefined {
  const { name, path } = splitVariableReference(reference);
  const variables = isRecord(bundle.variables) ? bundle.variables : {};
  if (!hasOwnKey(variables, name)) {
    const variable = suggestName(name, Object.keys(variables));
    return variable && valueAtPath(writtenVariable(bundle, variable, undefined)?.value, path).found
      ? joinPath([variable, ...path])
      : undefined;
  }
  const value = writtenVariable(bundle, name, undefined)?.value;
  const wrong = path.findIndex((_, index) => !valueAtPath(value, path.slice(0, index + 1)).found);
  const fields = valueAtPath(value, path.slice(0, wrong)).value;
  const part = path[wrong];
  const field = typeof part === "string" && isRecord(fields) ? suggestName(part, Object.keys(fields)) : undefined;
  if (!field) return undefined;
  const corrected = [...path.slice(0, wrong), field, ...path.slice(wrong + 1)];
  return valueAtPath(value, corrected).found ? joinPath([name, ...corrected]) : undefined;
}

/** The variable in the CLI's "reference does not exist: ${var.x}", when that is what a message says. */
export function rejectedVariable(message: string): string | undefined {
  return /reference does not exist: \$\{var\.([^}]+)\}/.exec(message)?.[1];
}
