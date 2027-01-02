import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import type { BundleDiagnostic } from "../parseBundleDiagnostics.js";
import { own } from "../ownKeys.js";
import type { BundleChange, BundleSettingChange, ChangedFile, DiffResource, DiffVersion, Edit, FileReason, JobPart, NotAnalyzed, PathPart, Wire } from "./bundleDiff.js";
import { bundleSettingChanges, editedName, renamedTargets } from "./bundleSettingChanges.js";
import { isCliDefault, withNewServingNames, withOldServingNames } from "./cliRewrites.js";
import { compareValues, sameValue, type SameValue, type ValueChange } from "./compareValues.js";
import { editOf, withLocation } from "./edits.js";
import { contentsAfter, mayBeDeleted, orderCanRecreate } from "./deployWarnings.js";
import { layerOf } from "./layers.js";
import { ChangedFiles, changeBehind, fileUses, listedFiles, useKey, type FileUse, type Links, type NotUploaded } from "./fileChanges.js";
import { Recreations, type OwnChange } from "./recreations.js";
import { isOnlyReordered } from "./unorderedLists.js";
import { libraryFolder, uploadsFromBeside } from "./uploadedFiles.js";
import { RESOURCE_NAMES } from "../resources/resourceNames.js";
import { isRecord, resolveResources, writtenOut, type Body, type BundleVersion, type ResolvedResources } from "./resolvedResources.js";
import { isSensitive, SecretNames, secretTexts } from "./secretNames.js";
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
  /** Every file of the repository that changed, from the bundle folder, bundle files too. */
  changedFiles?: readonly ChangedFile[];
  /** The links on disk, and where they lead. */
  links?: Links;
  /** Why a deploy to a target leaves a file on disk out. */
  notUploaded?: (target: string | undefined) => NotUploaded;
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
  /** The files each resource names, by its type and key. Only looked for when a file changed. */
  files: Map<string, readonly FileUse[]>;
}

const idOf = (type: string, key: string) => JSON.stringify([type, key]);

function sideOf(version: VersionToCompare, target: string | undefined, hasFiles: boolean, isLibraryFolder: ReturnType<typeof libraryFolder>): Side {
  const resolved = resolveResources(version, target);
  const secrets = new Map<string, string | undefined>();
  for (const [key, body] of resolved.resources.get("secrets") ?? []) {
    if (body.value === undefined) continue;
    const text = typeof body.value === "object" ? JSON.stringify(body.value) : String(body.value);
    secrets.set(key, text.includes("${") ? undefined : text);
  }
  const folderKnown = !hasFiles || isLibraryFolder(target);
  const files = new Map([...(hasFiles ? resolved.resources : [])].flatMap(([type, group]) => [...group].map(([key, body]) => [idOf(type, key), fileUses(type, body, folderKnown)] as const)));
  return { ...resolved, secrets, wiring: wiringOf(resolved, target), files };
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

function resourceChanges(versions: VersionsToCompare, target: string | undefined, old: Side, now: Side, changedFiles: ChangedFiles): Omit<BundleChange, "targets">[] {
  const changes: Omit<BundleChange, "targets">[] = [];
  const add = (resource: DiffResource, change: Omit<BundleChange, "targets" | "resource" | "layer">, item?: unknown) => {
    const contents = contentsAfter(change.warning, resource.type, old.resources.get(resource.type)?.get(resource.key) ?? {});
    changes.push({ resource, layer: layerOf(resource.type, change.path, item), ...change, ...(contents ? { contents } : {}) });
  };
  const notUploaded = versions.notUploaded?.(target) ?? (() => undefined);
  const isPreset = (preset: string) => [versions.old, versions.new].some((version) => hasPreset(version, target, preset));
  const sameOf = (type: string): SameValue => (a, b, setting) => {
    const textOf = (value: unknown, version: DiffVersion) => writtenOut(value, type, setting, version === "old" ? old : now, target);
    if (Array.isArray(a) && Array.isArray(b)) return !orderCanRecreate(type, setting) && isOnlyReordered(a, b, setting, textOf);
    return textOf(a, "old") === textOf(b, "new");
  };
  const changesOf = ({ type, key }: DiffResource): ValueChange[] => {
    const [oldBody, newBody] = [old.resources.get(type)?.get(key), now.resources.get(type)?.get(key)];
    if (!oldBody || !newBody) return [];
    const { bodies } = withNewServingNames(type, oldBody, newBody);
    return compareValues(...bodies, sameOf(type)).filter((value) => !isCliDefault(type, value, bodies, isPreset));
  };
  const recreations = new Recreations({ old, new: now, target, cliVersion: versions.cliVersion, changesOf, sameOf });

  for (const type of new Set([...old.resources.keys(), ...now.resources.keys()])) {
    const [before, after] = [old.resources.get(type), now.resources.get(type)];
    const twins = sameSettings(before, after, sameOf(type));
    for (const key of new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])) {
      const resource = { type, key };
      const leftBehind = stillOnOldName(resource, old.wiring, now.wiring).map(({ of, ...place }) => ({
        of,
        place: { ...place, ...withLocation(versions.new.written.setting(place.resource, place.path, target)?.location) },
      }));
      /** What is still behind on one setting of the name, or on any of them. */
      const oldNameIn = (setting?: PathPart) => {
        const places = leftBehind.filter(({ of }) => setting === undefined || of === undefined || of === setting).map(({ place }) => place);
        return places.length > 0 ? { oldNameIn: places } : {};
      };
      const [oldBody, newBody] = [before?.get(key), after?.get(key)];
      const namedBefore = new Set(old.files.get(idOf(type, key))?.map(useKey));
      /** The files it names whose content changed, on the setting that names them. */
      const addFiles = () => {
        for (const use of now.files.get(idOf(type, key)) ?? []) {
          const content = changeBehind(use, namedBefore.has(useKey(use)), changedFiles, notUploaded);
          if (!content) continue;
          const location = versions.new.written.setting(resource, use.path, target)?.location;
          add(resource, { change: "changed", path: use.path, content, ...(type === "jobs" ? { jobPart: jobPart(use.path, undefined) } : {}), ...withLocation(location) });
        }
      };
      if (!oldBody || !newBody) {
        const { written } = oldBody ? versions.old : versions.new;
        add(resource, {
          change: oldBody ? "removed" : "added",
          path: [],
          ...withLocation(written.setting(resource, [], target)?.location),
          ...(oldBody && mayBeDeleted(type) ? { warning: "mayBeDeleted" as const } : {}),
          ...(twins.has(key) ? { sameSettingsAs: twins.get(key)! } : {}),
          ...oldNameIn(),
        });
        addFiles();
        continue;
      }
      const { renamed } = withNewServingNames(type, oldBody, newBody);
      for (const change of recreations.ownChanges(resource)) {
        const { value } = change;
        add(
          resource,
          {
            ...settingChange(versions, target, resource, change, renamed),
            ...(isPartOfName(type, oldBody, newBody, value.path) ? oldNameIn(value.path[0]) : {}),
          },
          value.item ? (value.after ?? value.before) : undefined,
        );
      }
      addFiles();
    }
  }
  for (const { resource, followedSetting, ...change } of recreations.following) {
    // What only came with an edited variable passes that on. Those it follows come first in the list.
    const isBehind = (other: (typeof changes)[number]) =>
      other.resource.type === change.follows.type && other.resource.key === change.follows.key && (followedSetting === undefined ? other.warning !== undefined : other.path[0] === followedSetting);
    const behind = changes.find(isBehind);
    add(resource, {
      change: "changed",
      ...change,
      ...withLocation(versions.new.written.setting(resource, change.path, target)?.location),
      ...(behind?.onlyVariables && behind.variables ? { variables: behind.variables, onlyVariables: true as const } : {}),
    });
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

function settingChange(
  versions: VersionsToCompare,
  target: string | undefined,
  resource: DiffResource,
  { value, warning }: OwnChange,
  oldNamesIn: DiffVersion | undefined,
): Omit<BundleChange, "targets" | "resource" | "layer"> {
  const { path, before, after } = value;
  return {
    ...editOf(versions, target, resource, value, (version) => (version === oldNamesIn ? withOldServingNames(path) : path)),
    ...(resource.type === "jobs" ? { jobPart: jobPart(path, after ?? before) } : {}),
    ...(warning ? { warning } : {}),
  };
}

/** Where one target writes a change that another target has too. */
function addPlace(earlier: Edit, { location, variables, onlyVariables }: Omit<Edit, "targets">, target: string): void {
  const placeOf = (place: Pick<Edit, "location" | "variables" | "onlyVariables">) => JSON.stringify([place.location, place.variables, place.onlyVariables]);
  const place = { ...(location ? { location } : {}), ...(variables ? { variables } : {}), ...(onlyVariables ? { onlyVariables } : {}) };
  if (placeOf(earlier) === placeOf(place)) return;
  const known = earlier.writtenAt?.find((other) => placeOf(other) === placeOf(place));
  if (known) known.targets.push(target);
  else (earlier.writtenAt ??= []).push({ targets: [target], ...place });
}

/** One entry for the same change in several targets. `whatOf` is what makes two of them the same. */
function joinTargets<Change extends Edit & Pick<BundleChange, "sameSettingsAs">>(
  perTarget: readonly { target: string | undefined; changes: Omit<Change, "targets">[] }[],
  whatOf: (change: Omit<Change, "targets">) => unknown[],
): Change[] {
  const joined = new Map<string, Change>();
  for (const { target, changes } of perTarget) {
    // The same item twice in one list stays two entries.
    const repeats = new Map<string, number>();
    for (const change of changes) {
      const what = JSON.stringify(whatOf(change));
      const repeat = repeats.get(what) ?? 0;
      repeats.set(what, repeat + 1);
      const id = `${what}${repeat}`;
      const earlier = joined.get(id);
      if (earlier) {
        earlier.targets.push(target!);
        addPlace(earlier, change, target!);
        // The same settings in one target and others in another: they are not the same.
        if (earlier.sameSettingsAs !== change.sameSettingsAs) delete earlier.sameSettingsAs;
      } else joined.set(id, { ...change, targets: target === undefined ? [] : [target] } as Change);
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

/** Names of variables, targets, scripts and the like stay as they are: only the YAML's author can write one. */
function settingWithoutSecrets(versions: VersionsToCompare, change: BundleSettingChange, secrets: readonly string[], names: SecretNames): BundleSettingChange {
  const [section, name] = change.path;
  const path = section === "variables" ? change.path : names.hidePath(change.path);
  const isSecret = section === "variables" && editedName(change.path) !== undefined && isSensitive(versions, name as string);
  if (!isSecret && !holdsSecret(change.before, secrets) && !holdsSecret(change.after, secrets)) return { ...change, path };
  const { before: _before, after: _after, ...rest } = change;
  return { ...rest, path, valueHidden: true };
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

/** The changed files the `python` section names: each module as a file or a folder, at the bundle's top or in `src`. */
function changedPythonFiles(changed: readonly ChangedFile[], modules: readonly string[]): string[] {
  const places = modules.flatMap((module) => [module.replaceAll(".", "/"), `src/${module.replaceAll(".", "/")}`]);
  return changed.map(({ file }) => file).filter((file) => file.endsWith(".py") && places.some((place) => file === `${place}.py` || file.startsWith(`${place}/`)));
}

const ORDER: readonly DiffVersion[] = ["old", "new"];

/** The changes and wires of some targets, or of the structural preview. */
export interface ComparedScope {
  changes: BundleChange[];
  settings: BundleSettingChange[];
  wires: Wire[];
}

/** Both versions with nothing but the targets that got another name, under the new one. */
function underNewNames({ old, new: now, ...rest }: VersionsToCompare, renamed: readonly (readonly [string, string])[]): VersionsToCompare {
  const only = (version: VersionToCompare, nameOf: (pair: readonly [string, string]) => string): VersionToCompare => {
    const targets = version.config.targets ?? {};
    return { ...version, config: { ...version.config, targets: Object.fromEntries(renamed.map((pair) => [pair[1], own(targets, nameOf(pair)) ?? {}])) } };
  };
  return { ...rest, old: only(old, ([name]) => name), new: only(now, ([, name]) => name) };
}

/**
 * Compares two versions of a bundle: every resource of every type and the bundle's own settings,
 * for each target both have, and on its own the structural preview, which has no target applied. Pure: the versions are already
 * read. What it can't compare is listed, never left out.
 */
export function compareVersions(versions: VersionsToCompare): { targets: string[]; preview: ComparedScope; files: ChangedFile[]; notAnalyzed: NotAnalyzed[]; renamedTargets?: Omit<ComparedScope, "wires"> } & ComparedScope {
  const targetsOf = ({ config }: VersionToCompare) => Object.keys(config.targets ?? {});
  const [oldTargets, newTargets] = [targetsOf(versions.old), targetsOf(versions.new)];
  const targets = newTargets.filter((target) => oldTargets.includes(target));
  const hasFiles = (versions.changedFiles ?? []).length > 0;
  const folders = { old: libraryFolder(versions.old), new: libraryFolder(versions.new) };
  const bothSides = (target: string | undefined) => ({ target, old: sideOf(versions.old, target, hasFiles, folders.old), new: sideOf(versions.new, target, hasFiles, folders.new) });
  const previewSides = bothSides(undefined);
  const targetSides = targets.map(bothSides);
  const secrets = secretTexts(versions);
  const names = new SecretNames(secrets);

  const changed = versions.changedFiles ?? [];
  const pythonFiles = changedPythonFiles(changed, [...new Set(ORDER.flatMap((version) => pythonModules(versions[version].config)))]);
  const pythonIn = ORDER.filter((version) => pythonSection(versions[version].config) !== undefined);
  // The bundle's own files are compared setting by setting, also in the folder of an app or a dbt project.
  const listed = new Set([...pythonFiles, ...ORDER.flatMap((version) => versions[version].written.files.map(({ file }) => file))]);
  const changedFiles = new ChangedFiles(changed.filter(({ file }) => !listed.has(file)), versions.links);

  const scopeOf = (compared: readonly (typeof previewSides)[]): ComparedScope => ({
    changes: joinTargets<BundleChange>(
      compared.map((side) => ({ target: side.target, changes: resourceChanges(versions, side.target, side.old, side.new, changedFiles) })),
      ({ resource, change, path, before, after, warning, contents, follows, oldNameIn, content }) => [resource.type, resource.key, change, path, before, after, warning, contents, follows, oldNameIn, content],
    ).map((change) => withoutSecrets(change, secrets, names)),
    settings: joinTargets<BundleSettingChange>(
      compared.map(({ target }) => ({ target, changes: bundleSettingChanges(versions, target) })),
      ({ change, path, before, after, usedBy, movesRecord }) => [change, path, before, after, usedBy, movesRecord],
    ).map((change) => settingWithoutSecrets(versions, change, secrets, names)),
    wires: joinWires(compared.map((side) => ({ target: side.target, old: side.old.wiring, new: side.new.wiring }))).map((wire) => hideInWire(wire, names)),
  });
  const [inTargets, preview] = [scopeOf(targetSides), scopeOf([previewSides])];
  const renamed = renamedTargets(versions);
  const inRenamed = renamed.length > 0 ? compareVersions(underNewNames(versions, renamed)) : undefined;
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

  const told = new Set([...inTargets.changes, ...preview.changes].flatMap(({ content }) => content?.files ?? []));
  const usesIn = (version: DiffVersion) => [previewSides, ...targetSides].flatMap((side) => [...side[version].files.values()].flat());
  const { named, others: codeFiles } = listedFiles(changedFiles, { old: usesIn("old"), new: usesIn("new") }, told, uploadsFromBeside(versions.new, newTargets.length > 0 ? newTargets : [undefined]));
  const fromGit = new Set(sides.flatMap((side) => [...(side.new.resources.get("jobs") ?? [])].flatMap(([key, body]) => (body.git_source ? [key] : []))));

  return {
    targets,
    ...inTargets,
    preview,
    ...(inRenamed ? { renamedTargets: { changes: inRenamed.changes, settings: inRenamed.settings } } : {}),
    files: named,
    notAnalyzed: [
      ...[...changedFiles.offLimits].map(([file, reason]): NotAnalyzed => ({ code: "file", file, reason })),
      ...(versions.leftOut ?? []).map(({ file, reason }): NotAnalyzed => ({ code: "file", file, reason })),
      ...droppedByCli(versions, secrets),
      ...(pythonIn.length > 0
        ? [{ code: "pythonCode" as const, changedFiles: pythonFiles, versions: pythonIn }]
        : []),
      ...(codeFiles.length > 0 ? [{ code: "codeFiles" as const, files: codeFiles }] : []),
      ...(codeFiles.length > 0 && fromGit.size > 0 ? [{ code: "gitSource" as const, resources: [...fromGit].map((key) => ({ type: "jobs", key })) }] : []),
      ...(lostNames.size > 0 ? [{ code: "oldNameInCode" as const, resources: [...lostNames.values()] }] : []),
      ...[...unknownSecrets].map((key): NotAnalyzed => ({ code: "secretValue", resource: { type: "secrets", key } })),
      ...[...signIn].map(([reference, uses]): NotAnalyzed => ({ code: "needsSignIn", reference, resources: [...uses.values()] })),
    ],
  };
}
