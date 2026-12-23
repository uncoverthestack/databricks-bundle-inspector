import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import type { BundleDiagnostic } from "../parseBundleDiagnostics.js";
import { own } from "../ownKeys.js";
import { splitVariableReference, writtenVariable } from "../targetResolution.js";
import type { BundleChange, DiffLocation, DiffResource, DiffVersion, FileReason, JobPart, NotAnalyzed, PathPart, Wire } from "./bundleDiff.js";
import { isCliDefault, withNewServingNames, withOldServingNames } from "./cliRewrites.js";
import { compareValues, sameValue, type SameValue, type ValueChange } from "./compareValues.js";
import { mayBeDeleted, mayBeRecreated } from "./deployWarnings.js";
import { layerOf } from "./layers.js";
import { RESOURCE_NAMES } from "../resources/resourceNames.js";
import { isRecord, resolveResources, VariableFiller, withOverride, writtenOut, type Body, type BundleVersion, type ResolvedResources } from "./resolvedResources.js";
import { joinWires, lostItsName, stillOnOldName, wiringOf, type Wiring } from "./wiring.js";

/** One version to compare, with the values the CLI hides put back (`withHiddenValues`), and what it said while loading it. */
export interface VersionToCompare extends BundleVersion {
  warnings: readonly BundleDiagnostic[];
}

export interface VersionsToCompare {
  old: VersionToCompare;
  new: VersionToCompare;
  /** Such as `v1.33.0`: two settings recreate a resource only on older releases. */
  cliVersion?: string | undefined;
  /** Files left out of both versions, and why. */
  leftOut?: readonly { file: string; reason: FileReason }[];
  /** The files that changed among the ones the `python` section names. */
  changedPythonFiles?: readonly string[];
}

/** Sections compared as resources, or listed on their own. Every other section is named when it changed (#1136). */
const HANDLED_SECTIONS = new Set(["resources", "variables", "targets", "environments", "include", "python"]);

const REFERENCED_VARIABLE = /(?<!\$)\$\{var\.([^}]+)\}/g;

function variablesIn(written: unknown): string[] {
  const text = typeof written === "string" ? written : JSON.stringify(written ?? null);
  return [...new Set([...text.matchAll(REFERENCED_VARIABLE)].map(([, reference]) => splitVariableReference(reference!).name))];
}

/** The variables a written setting uses, directly or through each other, that are set to something else now. */
function changedVariables(written: unknown, { old, new: now }: VersionsToCompare, target: string | undefined): string[] {
  const seen = new Set<string>();
  const changed: string[] = [];
  const visit = (names: string[]) => {
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      const [before, after] = [old, now].map(({ config }) => writtenVariable(config, name, target));
      if (JSON.stringify(before) !== JSON.stringify(after)) changed.push(name);
      visit(variablesIn(after?.value));
    }
  };
  visit(variablesIn(written));
  return changed;
}

/** The part of a job a setting belongs to. */
function jobPart(path: readonly PathPart[], item: unknown): JobPart {
  const [list, first, setting, dependency] = path;
  const name = typeof first === "object" ? first.value : undefined;
  if (list === "tasks" && name !== undefined) {
    const from = typeof dependency === "object" ? dependency.value : isRecord(item) ? item.task_key : undefined;
    return setting === "depends_on" && typeof from === "string" ? { kind: "edge", from, to: name } : { kind: "task", task: name };
  }
  if (list === "job_clusters" || list === "environments") return { kind: "shared", list, ...(name !== undefined ? { name } : {}) };
  return { kind: "job" };
}

/** Whether any text in a value, or a name in it, contains a secret. */
function holdsSecret(value: unknown, secrets: readonly string[]): boolean {
  if (secrets.length === 0 || value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.some((item) => holdsSecret(item, secrets));
  if (isRecord(value)) return Object.entries(value).some(([key, item]) => holdsSecret(key, secrets) || holdsSecret(item, secrets));
  return secrets.some((secret) => String(value).includes(secret));
}

/** One version as one target deploys it, with the secrets it writes down. */
interface Side extends ResolvedResources {
  /** Each secret's value as text, or nothing when it is only known at deploy. */
  secrets: Map<string, string | undefined>;
  wiring: Wiring;
}

function sideOf(version: VersionToCompare, target: string | undefined): Side {
  const resolved = resolveResources(version, target);
  const secrets = new Map<string, string | undefined>();
  for (const [key, body] of resolved.resources.get("secrets") ?? []) {
    if (body.value === undefined) continue;
    const text = typeof body.value === "object" ? JSON.stringify(body.value) : String(body.value);
    secrets.set(key, text.includes("${") ? undefined : text);
  }
  return { ...resolved, secrets, wiring: wiringOf(resolved, target) };
}

/** Every value a secret has in either version, and every variable marked sensitive, so none reaches the output. */
function secretTexts(sides: readonly Side[], versions: VersionsToCompare, targets: readonly (string | undefined)[]): string[] {
  const texts = new Set<string>();
  const add = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(add);
    else if (isRecord(value)) Object.values(value).forEach(add);
    else if (value !== undefined && value !== null && String(value) !== "" && !String(value).includes("${")) texts.add(String(value));
  };
  for (const side of sides) for (const text of side.secrets.values()) add(text);
  for (const { config } of [versions.old, versions.new]) {
    for (const [name, definition] of Object.entries(config.variables ?? {})) {
      if (!isRecord(definition) || definition.sensitive !== true) continue;
      for (const target of targets) add(new VariableFiller(config, target).text(`\${var.${name}}`));
    }
  }
  return [...texts];
}

/** Whether a target gives a preset a value of its own. Without a target in common, whether any target does. */
function hasPreset({ config }: VersionToCompare, target: string | undefined, preset: string): boolean {
  const shared = (config as { presets?: unknown }).presets;
  const scopes = target === undefined ? Object.values(config.targets ?? {}) : [own(config.targets, target)];
  const isSet = (presets: unknown) => isRecord(presets) && (own(presets, preset) ?? null) !== null;
  return (
    isSet(shared) ||
    scopes.some((scope) => {
      const { mode, presets } = (scope ?? {}) as { mode?: unknown; presets?: unknown };
      return isSet(presets) || (mode ?? "production") !== "production";
    })
  );
}

function resourceChanges(versions: VersionsToCompare, target: string | undefined, old: Side, now: Side): Omit<BundleChange, "targets">[] {
  const changes: Omit<BundleChange, "targets">[] = [];
  const add = (resource: DiffResource, change: Omit<BundleChange, "targets" | "resource" | "layer">, item?: unknown) =>
    changes.push({ resource, layer: layerOf(resource.type, change.path, item), ...change });
  const isPreset = (preset: string) => [versions.old, versions.new].some((version) => hasPreset(version, target, preset));

  for (const type of new Set([...old.resources.keys(), ...now.resources.keys()])) {
    const [before, after] = [old.resources.get(type), now.resources.get(type)];
    const same: SameValue = (a, b, setting) => writtenOut(a, type, setting, old, target) === writtenOut(b, type, setting, now, target);
    for (const key of new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])) {
      const resource = { type, key };
      const leftBehind = stillOnOldName(resource, old.wiring, now.wiring).map((place) => ({
        ...place,
        ...withLocation(versions.new.written.setting(place.resource.type, place.resource.key, place.path, target)?.location),
      }));
      const oldNameIn = leftBehind.length > 0 ? { oldNameIn: leftBehind } : {};
      const [oldBody, newBody] = [before?.get(key), after?.get(key)];
      if (!oldBody || !newBody) {
        const { written } = oldBody ? versions.old : versions.new;
        add(resource, {
          change: oldBody ? "removed" : "added",
          path: [],
          ...withLocation(written.setting(type, key, [], target)?.location),
          ...(oldBody && mayBeDeleted(type) ? { warning: "mayBeDeleted" as const } : {}),
          ...oldNameIn,
        });
        continue;
      }
      const { bodies, renamed } = withNewServingNames(type, oldBody, newBody);
      for (const value of compareValues(...bodies, same)) {
        if (isCliDefault(type, value, bodies, isPreset)) continue;
        add(
          resource,
          {
            ...settingChange(versions, target, resource, value, newBody, same, renamed),
            ...(isPartOfName(type, oldBody, newBody, value.path) ? oldNameIn : {}),
          },
          value.item ? (value.after ?? value.before) : undefined,
        );
      }
    }
  }
  return changes;
}

/** Whether a setting is part of the name others know the resource by, such as a schema's `catalog_name`. */
function isPartOfName(type: string, before: Body, after: Body, [setting, ...inside]: readonly PathPart[]): boolean {
  const nameOf = own(RESOURCE_NAMES, type);
  if (!nameOf || typeof setting !== "string" || inside.length > 0) return false;
  return nameOf(before) !== nameOf({ ...before, [setting]: after[setting] });
}

function withLocation(location: DiffLocation | undefined): { location?: DiffLocation } {
  return location ? { location } : {};
}

function settingChange(
  versions: VersionsToCompare,
  target: string | undefined,
  { type, key }: DiffResource,
  value: ValueChange,
  newBody: Body,
  same: SameValue,
  oldNamesIn: DiffVersion | undefined,
): Omit<BundleChange, "targets" | "resource" | "layer"> {
  const { change, path, before, after, item } = value;
  const version = change === "removed" ? "old" : "new";
  const side = versions[version];
  const writtenPath = version === oldNamesIn ? withOldServingNames(path) : path;
  const place = side.written.setting(type, key, writtenPath, target, item ? { value: after ?? before } : undefined);
  const variables = changedVariables(place?.written, versions, target).map((name) => ({
    name,
    ...withLocation(side.written.variableLocation(name, target)),
  }));
  return {
    change,
    path,
    ...(before !== undefined ? { before: before as BundleChange["before"] } : {}),
    ...(after !== undefined ? { after: after as BundleChange["after"] } : {}),
    ...(type === "jobs" ? { jobPart: jobPart(path, after ?? before) } : {}),
    ...withLocation(place?.location),
    ...(variables.length > 0 ? { variables } : {}),
    ...(mayBeRecreated(type, value, newBody, versions.cliVersion, same) ? { warning: "mayBeRecreated" as const } : {}),
  };
}

/** One entry for the same change in several targets. */
function joinTargets(perTarget: readonly { target: string | undefined; changes: Omit<BundleChange, "targets">[] }[]): BundleChange[] {
  const joined = new Map<string, BundleChange>();
  for (const { target, changes } of perTarget) {
    // The same item twice in one list stays two entries.
    const repeats = new Map<string, number>();
    for (const change of changes) {
      const { resource, change: kind, path, before, after, warning, oldNameIn } = change;
      const what = JSON.stringify([resource.type, resource.key, kind, path, before, after, warning, oldNameIn]);
      const repeat = repeats.get(what) ?? 0;
      repeats.set(what, repeat + 1);
      const id = `${what}${repeat}`;
      const earlier = joined.get(id);
      if (earlier) earlier.targets.push(target!);
      else joined.set(id, { ...change, targets: target === undefined ? [] : [target] });
    }
  }
  return [...joined.values()];
}

function withoutSecrets(change: BundleChange, secrets: readonly string[]): BundleChange {
  const isSecret = change.resource.type === "secrets" && change.path[0] === "value";
  if (!isSecret && !holdsSecret(change.before, secrets) && !holdsSecret(change.after, secrets)) return change;
  const { before: _before, after: _after, ...rest } = change;
  return { ...rest, valueHidden: true };
}

function droppedByCli(versions: VersionsToCompare, secrets: readonly string[]): NotAnalyzed[] {
  const found = new Map<string, Extract<NotAnalyzed, { code: "cliWarning" }>>();
  for (const version of ["old", "new"] as const) {
    for (const { severity, message, yamlPath, path, line, column } of versions[version].warnings) {
      if (severity !== "warning") continue;
      const id = JSON.stringify([message, yamlPath, path]);
      const location = path !== undefined && line ? { version, file: path.replaceAll("\\", "/"), line, column: column || 1 } : undefined;
      const earlier = found.get(id);
      found.set(id, {
        code: "cliWarning",
        message: holdsSecret(message, secrets) ? "The CLI's warning about this line contains a secret." : message,
        ...withLocation(location ?? earlier?.location),
        versions: [...new Set([...(earlier?.versions ?? []), version])],
      });
    }
  }
  return [...found.values()];
}

function experimentalSection(config: ParsedBundleConfig): Record<string, unknown> {
  const { experimental } = config as { experimental?: unknown };
  return isRecord(experimental) ? experimental : {};
}

/** The bundle's settings outside `resources` as one target has them, variables filled in. */
function sections({ config }: VersionToCompare, target: string | undefined): Record<string, unknown> {
  const inTarget = (target === undefined ? undefined : own(config.targets, target)) ?? {};
  const { python: _python, ...experimental } = experimentalSection(config);
  const filler = new VariableFiller(config, target);
  const fill = (value: unknown): unknown => {
    if (typeof value === "string") {
      const block = filler.block(value);
      return block ? block.value : filler.text(value);
    }
    if (Array.isArray(value)) return value.map(fill);
    return isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null).map(([key, item]) => [key, fill(item)])) : value;
  };
  const merged = withOverride({ ...config, experimental }, inTarget) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(merged).filter(([name]) => !HANDLED_SECTIONS.has(name)).map(([name, value]) => [name, fill(value)]));
}

function changedSections(versions: VersionsToCompare, targets: readonly (string | undefined)[]): NotAnalyzed[] {
  const found = new Map<string, string[]>();
  for (const target of targets) {
    const [before, after] = [sections(versions.old, target), sections(versions.new, target)];
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (sameValue(before[name] ?? {}, after[name] ?? {}, name, () => false)) continue;
      found.set(name, [...(found.get(name) ?? []), ...(target === undefined ? [] : [target])]);
    }
  }
  return [...found].map(([section, inTargets]) => ({
    code: "bundleSettings",
    section,
    targets: inTargets,
    ...withLocation(
      versions.new.written.sectionLocation(section, inTargets[0]) ?? versions.old.written.sectionLocation(section, inTargets[0]),
    ),
  }));
}

function pythonSection(config: ParsedBundleConfig): unknown {
  return (config as { python?: unknown }).python ?? experimentalSection(config).python;
}

/** The Python modules the bundle's `python` section names, such as `resources` from `resources:load_resources`. */
export function pythonModules(config: ParsedBundleConfig): string[] {
  const section = pythonSection(config);
  if (!isRecord(section)) return [];
  return [section.resources, section.mutators]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .flatMap((entry) => (typeof entry === "string" && /^[\w.]+:\w+$/.test(entry) ? [entry.split(":")[0]!] : []));
}

const ORDER: readonly DiffVersion[] = ["old", "new"];

/**
 * Compares two versions of a bundle: every resource of every type, for each target both have.
 * Pure: the versions are already read. What it can't compare is listed, never left out.
 */
export function compareVersions(versions: VersionsToCompare): { targets: string[]; changes: BundleChange[]; wires: Wire[]; notAnalyzed: NotAnalyzed[] } {
  const targetsOf = ({ config }: VersionToCompare) => Object.keys(config.targets ?? {});
  const [oldTargets, newTargets] = [targetsOf(versions.old), targetsOf(versions.new)];
  const targets = newTargets.filter((target) => oldTargets.includes(target));
  // With no target in common, what every target shares can still be compared.
  const scopes = targets.length > 0 ? targets : [undefined];

  const sides = scopes.map((target) => ({ target, old: sideOf(versions.old, target), new: sideOf(versions.new, target) }));
  const secrets = secretTexts(sides.flatMap((side) => [side.old, side.new]), versions, scopes);
  const changes = joinTargets(sides.map((side) => ({ target: side.target, changes: resourceChanges(versions, side.target, side.old, side.new) })));

  const lostNames = new Map<string, DiffResource>();
  for (const { old, new: now } of sides) {
    for (const [type, group] of old.resources) {
      for (const key of group.keys()) if (lostItsName({ type, key }, old.wiring, now.wiring)) lostNames.set(JSON.stringify([type, key]), { type, key });
    }
  }

  const unknownSecrets = new Set<string>();
  const signIn = new Map<string, Map<string, DiffResource>>();
  for (const side of sides.flatMap((both) => [both.old, both.new])) {
    for (const [key, text] of side.secrets) if (text === undefined) unknownSecrets.add(key);
    for (const [reference, resources] of side.signIn) {
      const uses = signIn.get(reference) ?? new Map<string, DiffResource>();
      for (const resource of resources) uses.set(JSON.stringify(resource), resource);
      signIn.set(reference, uses);
    }
  }

  const pythonIn = ORDER.filter((version) => pythonSection(versions[version].config) !== undefined);
  const onlyIn = (names: string[], others: string[], version: DiffVersion): NotAnalyzed[] =>
    names
      .filter((target) => !others.includes(target))
      .map((target) => ({ code: "target", target, version, ...withLocation(versions[version].written.targetLocation(target)) }));

  return {
    targets,
    changes: changes.map((change) => withoutSecrets(change, secrets)),
    wires: joinWires(sides.map((side) => ({ target: side.target, old: side.old.wiring, new: side.new.wiring }))),
    notAnalyzed: [
      ...(versions.leftOut ?? []).map(({ file, reason }): NotAnalyzed => ({ code: "file", file, reason })),
      ...droppedByCli(versions, secrets),
      ...(pythonIn.length > 0
        ? [{ code: "pythonCode" as const, changedFiles: [...(versions.changedPythonFiles ?? [])], versions: pythonIn }]
        : []),
      ...(lostNames.size > 0 ? [{ code: "oldNameInCode" as const, resources: [...lostNames.values()] }] : []),
      ...onlyIn(oldTargets, newTargets, "old"),
      ...onlyIn(newTargets, oldTargets, "new"),
      ...changedSections(versions, scopes),
      ...[...unknownSecrets].map((key): NotAnalyzed => ({ code: "secretValue", resource: { type: "secrets", key } })),
      ...[...signIn].map(([reference, uses]): NotAnalyzed => ({ code: "needsSignIn", reference, resources: [...uses.values()] })),
    ],
  };
}
