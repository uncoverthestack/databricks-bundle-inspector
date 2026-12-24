import { posix } from "node:path";
import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import type { BundleDiagnostic } from "../parseBundleDiagnostics.js";
import { own } from "../ownKeys.js";
import { splitVariableReference, writtenVariable } from "../targetResolution.js";
import type { BundleChange, ChangedFile, DiffLocation, DiffResource, DiffVersion, FileReason, JobPart, NotAnalyzed, PathPart, Wire } from "./bundleDiff.js";
import { isCliDefault, withNewServingNames, withOldServingNames } from "./cliRewrites.js";
import { compareValues, sameValue, type SameValue, type ValueChange } from "./compareValues.js";
import { includeSelects } from "../goGlob.js";
import { withoutWheelExtras } from "../localLibraries.js";
import { mayBeDeleted, mayBeRecreated, orderCanRecreate } from "./deployWarnings.js";
import { layerOf } from "./layers.js";
import { pathKind } from "./pathSettings.js";
import { isOnlyReordered } from "./unorderedLists.js";
import { RESOURCE_NAMES } from "../resources/resourceNames.js";
import { isRecord, resolveResources, VariableFiller, withOverride, writtenOut, type Body, type BundleVersion, type ResolvedResources } from "./resolvedResources.js";
import { SecretNames, secretTexts } from "./secretNames.js";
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
  /** Every file of the bundle folder that changed, bundle files too. */
  changedFiles?: readonly ChangedFile[];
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

/** Where a variable was edited: in the target when it sets the variable, or did before, and else at its default. */
function variableEdit(name: string, { old, new: now }: VersionsToCompare, target: string | undefined): DiffLocation | undefined {
  const isGoneFromTarget = old.written.setsVariable(name, target) && !now.written.setsVariable(name, target);
  return (isGoneFromTarget ? undefined : now.written.variableLocation(name, target)) ?? old.written.variableLocation(name, target);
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

/** Whether a target gives a preset a value of its own. For the structural preview, whether any target does. */
function hasPreset({ config }: VersionToCompare, target: string | undefined, preset: string): boolean {
  const shared = (config as { presets?: unknown }).presets;
  const targets = Object.values(config.targets ?? {});
  const scopes = target !== undefined ? [own(config.targets, target)] : targets.length > 0 ? targets : [undefined];
  const modeOf = (block: unknown) => (isRecord(block) ? block.mode : undefined);
  const isSet = (presets: unknown) => isRecord(presets) && (own(presets, preset) ?? null) !== null;
  return (
    isSet(shared) ||
    scopes.some((scope) => {
      const { mode, presets, bundle } = (scope ?? {}) as { mode?: unknown; presets?: unknown; bundle?: unknown };
      // A target's own `mode` comes first, then its `bundle.mode`, then the bundle's.
      return isSet(presets) || (mode ?? modeOf(bundle) ?? modeOf(config.bundle) ?? "production") !== "production";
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
    const same: SameValue = (a, b, setting) => {
      const textOf = (value: unknown, version: DiffVersion) => writtenOut(value, type, setting, version === "old" ? old : now, target);
      if (Array.isArray(a) && Array.isArray(b)) return !orderCanRecreate(type, setting) && isOnlyReordered(a, b, setting, textOf);
      return textOf(a, "old") === textOf(b, "new");
    };
    const twins = sameSettings(before, after, same);
    for (const key of new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])) {
      const resource = { type, key };
      const leftBehind = stillOnOldName(resource, old.wiring, now.wiring).map(({ of, ...place }) => ({
        of,
        place: { ...place, ...withLocation(versions.new.written.setting(place.resource.type, place.resource.key, place.path, target)?.location) },
      }));
      /** What is still behind on one setting of the name, or on any of them. */
      const oldNameIn = (setting?: PathPart) => {
        const places = leftBehind.filter(({ of }) => setting === undefined || of === undefined || of === setting).map(({ place }) => place);
        return places.length > 0 ? { oldNameIn: places } : {};
      };
      const [oldBody, newBody] = [before?.get(key), after?.get(key)];
      if (!oldBody || !newBody) {
        const { written } = oldBody ? versions.old : versions.new;
        add(resource, {
          change: oldBody ? "removed" : "added",
          path: [],
          ...withLocation(written.setting(type, key, [], target)?.location),
          ...(oldBody && mayBeDeleted(type) ? { warning: "mayBeDeleted" as const } : {}),
          ...(twins.has(key) ? { sameSettingsAs: twins.get(key)! } : {}),
          ...oldNameIn(),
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
            ...(isPartOfName(type, oldBody, newBody, value.path) ? oldNameIn(value.path[0]) : {}),
          },
          value.item ? (value.after ?? value.before) : undefined,
        );
      }
    }
  }
  return changes;
}

/** Each resource only one version has, with the only one on the other side that has the very same settings. */
function sameSettings(before: Map<string, Body> | undefined, after: Map<string, Body> | undefined, same: SameValue): Map<string, string> {
  const gone = [...(before ?? [])].filter(([key, body]) => !after?.has(key) && Object.keys(body).length > 0);
  const added = [...(after ?? [])].filter(([key]) => !before?.has(key));
  const pairs = gone.flatMap(([old, body]) => added.filter(([, other]) => sameValue(body, other, "", same)).map(([now]) => [old, now] as const));
  const once = pairs.filter(([old, now]) => pairs.filter((pair) => pair[0] === old || pair[1] === now).length === 1);
  return new Map(once.flatMap(([old, now]) => [[old, now], [now, old]]));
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
  const pathIn = (version: DiffVersion) => (version === oldNamesIn ? withOldServingNames(path) : path);
  /** How often an item is in a version's list, in these words. */
  const timesIn = (version: DiffVersion, written: unknown) => versions[version].written.timesListed(type, key, pathIn(version), target, written);
  const isEdited = (written: unknown) => timesIn("old", written) !== timesIn("new", written);
  const placeIn = (version: DiffVersion) => {
    const other = version === "old" ? "new" : "old";
    const given = after ?? before;
    const isStill = (written: unknown) => versions[other].written.hasItem(type, key, pathIn(other), target, written, given);
    return versions[version].written.setting(type, key, pathIn(version), target, item ? { value: given, isEdited, isStill } : undefined);
  };
  const version = change === "removed" ? "old" : "new";
  const place = placeIn(version);
  const other = placeIn(version === "old" ? "new" : "old");
  // The target had a value of its own and lost it: what was edited is the line that is gone, not the one that counts now.
  const lostInTarget = change === "changed" && place && !place.inTarget && other?.inTarget;
  const variables = changedVariables(place?.written, versions, target).map((name) => ({
    name,
    ...withLocation(variableEdit(name, versions, target)),
  }));
  // Written as it was, so only its variables were edited. An item of a list: as often as before.
  const isWrittenAlike = item && timesIn(version, place?.written) > 0 ? !isEdited(place?.written) : JSON.stringify(place?.written) === JSON.stringify(other?.written);
  const onlyVariables = variables.length > 0 && isWrittenAlike;
  return {
    change,
    path,
    ...(before !== undefined ? { before: before as BundleChange["before"] } : {}),
    ...(after !== undefined ? { after: after as BundleChange["after"] } : {}),
    ...(item ? { listItem: true as const } : {}),
    ...(type === "jobs" ? { jobPart: jobPart(path, after ?? before) } : {}),
    ...withLocation(lostInTarget ? other?.location : place?.location),
    ...(variables.length > 0 ? { variables } : {}),
    ...(onlyVariables ? { onlyVariables } : {}),
    ...(mayBeRecreated(type, value, newBody, versions.cliVersion, same) ? { warning: "mayBeRecreated" as const } : {}),
  };
}

/** Where one target writes a change that another target has too. */
function addPlace(earlier: BundleChange, { location, variables, onlyVariables }: Omit<BundleChange, "targets">, target: string): void {
  const placeOf = (place: Pick<BundleChange, "location" | "variables" | "onlyVariables">) => JSON.stringify([place.location, place.variables, place.onlyVariables]);
  const place = { ...(location ? { location } : {}), ...(variables ? { variables } : {}), ...(onlyVariables ? { onlyVariables } : {}) };
  if (placeOf(earlier) === placeOf(place)) return;
  const known = earlier.writtenAt?.find((other) => placeOf(other) === placeOf(place));
  if (known) known.targets.push(target);
  else (earlier.writtenAt ??= []).push({ targets: [target], ...place });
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
      if (earlier) {
        earlier.targets.push(target!);
        addPlace(earlier, change, target!);
        // The same settings in one target and others in another: they are not the same.
        if (earlier.sameSettingsAs !== change.sameSettingsAs) delete earlier.sameSettingsAs;
      } else joined.set(id, { ...change, targets: target === undefined ? [] : [target] });
    }
  }
  return [...joined.values()];
}

/** The part of a job, with a stand-in for a name that has a secret in it. */
function hideInPart<Part extends JobPart | NonNullable<Wire["from"]["part"]>>(part: Part, names: SecretNames): Part {
  if (part.kind === "task") return { ...part, task: names.hide(part.task) };
  if (part.kind === "edge") return { ...part, from: names.hide(part.from), to: names.hide(part.to) };
  return part.kind === "shared" && part.name !== undefined ? { ...part, name: names.hide(part.name) } : part;
}

function hideInWire(wire: Wire, names: SecretNames): Wire {
  const hide = (end: Wire["from"]) => (end.part ? { ...end, part: hideInPart(end.part, names) } : end);
  return { ...wire, from: hide(wire.from), to: hide(wire.to) };
}

function withoutSecrets(given: BundleChange, secrets: readonly string[], names: SecretNames): BundleChange {
  const change: BundleChange = {
    ...given,
    path: names.hidePath(given.path),
    ...(given.jobPart ? { jobPart: hideInPart(given.jobPart, names) } : {}),
    ...(given.oldNameIn ? { oldNameIn: given.oldNameIn.map((place) => ({ ...place, path: names.hidePath(place.path) })) } : {}),
  };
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
function pythonModules(config: ParsedBundleConfig): string[] {
  const section = pythonSection(config);
  if (!isRecord(section)) return [];
  return [section.resources, section.mutators]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .flatMap((entry) => (typeof entry === "string" && /^[\w.]+:\w+$/.test(entry) ? [entry.split(":")[0]!] : []));
}

/** Code, by the kinds of file Databricks runs or shows. Other files that changed, such as a README, are not listed. */
const CODE_FILE = /\.(?:py|ipynb|sql|scala|r|sh|lvdash\.json|geniespace\.json)$/i;

/** The changed files the `python` section names: each module as a file or a folder, at the bundle's top or in `src`. */
function changedPythonFiles(changed: readonly ChangedFile[], modules: readonly string[]): string[] {
  const places = modules.flatMap((module) => [module.replaceAll(".", "/"), `src/${module.replaceAll(".", "/")}`]);
  return changed.map(({ file }) => file).filter((file) => file.endsWith(".py") && places.some((place) => file === `${place}.py` || file.startsWith(`${place}/`)));
}

/** Settings that name a folder where every file counts: these run more kinds of file than the list has. */
const WHOLE_FOLDER = /^(?:source_code_path|tasks\.\[\]\.(?:for_each_task\.task\.)?dbt_task\.project_directory)$/;

interface NamedPaths {
  /** A file each, or a pattern such as `dist/*.whl`. */
  files: Set<string>;
  /** As Git names them, with a `/` at the end: no `./`, and nothing at all for the bundle's own folder. */
  folders: Set<string>;
}

/** The local files and folders the resources name, counted from the bundle folder: a wheel, a requirements file, an alert's definition. */
function namedPaths(sides: readonly Side[]): NamedPaths {
  const found: NamedPaths = { files: new Set(), folders: new Set() };
  const visit = (type: string, value: unknown, setting: string): void => {
    if (Array.isArray(value)) return value.forEach((item) => visit(type, item, `${setting}.[]`));
    if (isRecord(value)) return Object.entries(value).forEach(([key, item]) => visit(type, item, setting === "" ? key : `${setting}.${key}`));
    const kind = typeof value === "string" ? pathKind(type, setting) : undefined;
    if (kind === undefined) return;
    const [, option = "", written = ""] = kind === "dependency" ? (/^(?:(-\w|--[\w-]+)(?:\s+|=))?(\.\.?\/.*)$/.exec(value as string) ?? []) : [undefined, "", value as string];
    const path = withoutWheelExtras(written);
    if (path === "" || path.startsWith("/") || path.includes("${")) return;
    if (WHOLE_FOLDER.test(setting) || option === "-e" || option === "--editable") found.folders.add(posix.join(path, "/").replace(/^\.\//, ""));
    else found.files.add(path);
  };
  for (const { resources } of sides) {
    for (const [type, group] of resources) {
      // A job that runs from a Git repository has its paths there, not here.
      for (const body of group.values()) if (type !== "jobs" || !body.git_source) visit(type, body, "");
    }
  }
  return found;
}

/** The changed code, and every other changed file the resources name, or have in a folder of theirs. */
function changedCode(changed: readonly ChangedFile[], sides: readonly Side[], listed: ReadonlySet<string>): ChangedFile[] {
  const named = namedPaths(sides);
  const isNamed = (file: string) => [...named.folders].some((folder) => file.startsWith(folder)) || [...named.files].some((entry) => includeSelects(entry, file, { platform: "linux" }));
  return changed.filter(({ file }) => !listed.has(file) && (CODE_FILE.test(file) || isNamed(file)));
}

const ORDER: readonly DiffVersion[] = ["old", "new"];

/** The changes and wires of some targets, or of the structural preview. */
export interface ComparedScope {
  changes: BundleChange[];
  wires: Wire[];
}

/**
 * Compares two versions of a bundle: every resource of every type, for each target both have, and
 * on its own the structural preview, which has no target applied. Pure: the versions are already
 * read. What it can't compare is listed, never left out.
 */
export function compareVersions(versions: VersionsToCompare): { targets: string[]; preview: ComparedScope; notAnalyzed: NotAnalyzed[] } & ComparedScope {
  const targetsOf = ({ config }: VersionToCompare) => Object.keys(config.targets ?? {});
  const [oldTargets, newTargets] = [targetsOf(versions.old), targetsOf(versions.new)];
  const targets = newTargets.filter((target) => oldTargets.includes(target));
  const bothSides = (target: string | undefined) => ({ target, old: sideOf(versions.old, target), new: sideOf(versions.new, target) });
  const previewSides = bothSides(undefined);
  const targetSides = targets.map(bothSides);
  const secrets = secretTexts(versions);
  const names = new SecretNames(secrets);
  const scopeOf = (compared: readonly (typeof previewSides)[]): ComparedScope => ({
    changes: joinTargets(compared.map((side) => ({ target: side.target, changes: resourceChanges(versions, side.target, side.old, side.new) }))).map((change) =>
      withoutSecrets(change, secrets, names),
    ),
    wires: joinWires(compared.map((side) => ({ target: side.target, old: side.old.wiring, new: side.new.wiring }))).map((wire) => hideInWire(wire, names)),
  });
  // What isn't compared is about what is deployed. With no target in common, only the preview is left.
  const sides = targets.length > 0 ? targetSides : [previewSides];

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

  const changed = versions.changedFiles ?? [];
  const pythonFiles = changedPythonFiles(changed, [...new Set(ORDER.flatMap((version) => pythonModules(versions[version].config)))]);
  // The bundle's own files are compared setting by setting, also in the folder of an app or a dbt project.
  const bundleFiles = ORDER.flatMap((version) => versions[version].written.files.map(({ file }) => file));
  const codeFiles = changedCode(changed, sides.flatMap((side) => [side.old, side.new]), new Set([...pythonFiles, ...bundleFiles]));
  const pythonIn = ORDER.filter((version) => pythonSection(versions[version].config) !== undefined);
  const onlyIn = (names: string[], others: string[], version: DiffVersion): NotAnalyzed[] =>
    names
      .filter((target) => !others.includes(target))
      .map((target) => ({ code: "target", target, version, ...withLocation(versions[version].written.targetLocation(target)) }));

  return {
    targets,
    ...scopeOf(targetSides),
    preview: scopeOf([previewSides]),
    notAnalyzed: [
      ...(versions.leftOut ?? []).map(({ file, reason }): NotAnalyzed => ({ code: "file", file, reason })),
      ...droppedByCli(versions, secrets),
      ...(pythonIn.length > 0
        ? [{ code: "pythonCode" as const, changedFiles: pythonFiles, versions: pythonIn }]
        : []),
      ...(codeFiles.length > 0 ? [{ code: "codeFiles" as const, files: codeFiles }] : []),
      ...(lostNames.size > 0 ? [{ code: "oldNameInCode" as const, resources: [...lostNames.values()] }] : []),
      ...onlyIn(oldTargets, newTargets, "old"),
      ...onlyIn(newTargets, oldTargets, "new"),
      ...changedSections(versions, sides.map((side) => side.target)),
      ...[...unknownSecrets].map((key): NotAnalyzed => ({ code: "secretValue", resource: { type: "secrets", key } })),
      ...[...signIn].map(([reference, uses]): NotAnalyzed => ({ code: "needsSignIn", reference, resources: [...uses.values()] })),
    ],
  };
}
