import { posix } from "node:path";
import { hasOwnKey, own } from "../ownKeys.js";
import { writtenVariable } from "../targetResolution.js";
import type { BundleSettingChange, DiffResource, PathPart } from "./bundleDiff.js";
import { compareValues, type SameValue } from "./compareValues.js";
import type { VersionsToCompare, VersionToCompare } from "./compareVersions.js";
import { bundleNameOf, editOf, usedIn, variableEdit, withLocation } from "./edits.js";
import { BUNDLE_NAME } from "./ownNames.js";
import { isRecord, resolveResources, VariableFiller, withOverride, type Body } from "./resolvedResources.js";
import { isSensitive } from "./secretNames.js";

/**
 * What changed in the bundle's own settings, for one target (#1136): every section outside
 * `resources`. A change is told once, where it was made: not again on a setting that only names it.
 */

type Change = Omit<BundleSettingChange, "targets">;

/** Compared in their own way below, or as resources. What `include` does shows in the resources. */
const COMPARED_ELSEWHERE = new Set(["resources", "variables", "targets", "environments", "include"]);

/** For what is compared as it is written. */
const never: SameValue = () => false;

/** The sections as one target has them, by the CLI's own rules (`MergeTargetOverrides` in its source). */
function sectionsOf({ config }: VersionToCompare, target: string | undefined): Body {
  const inTarget = ((target === undefined ? undefined : own(config.targets, target)) ?? {}) as Body;
  // A target's `run_as` takes the place of the shared one. Every other block is joined with it.
  const { run_as: sharedRunAs, ...shared } = config as unknown as Body;
  const merged = withOverride({ ...shared, ...(isRecord(inTarget.run_as) ? {} : { run_as: sharedRunAs }) }, inTarget) as Body;
  if (isRecord(merged.bundle)) {
    // These three of a target win from the same setting in `bundle`, which then does nothing there.
    const { git, ...rest } = merged.bundle;
    const kept = Object.entries(isRecord(git) ? git : {}).filter(([name]) => !hasOwnKey(isRecord(inTarget.git) ? inTarget.git : {}, name));
    const wins = (name: string) => ["cluster_id", "compute_id"].includes(name) && (inTarget.cluster_id ?? inTarget.compute_id ?? null) !== null;
    merged.bundle = { ...Object.fromEntries(Object.entries(rest).filter(([name]) => !wins(name))), ...(kept.length > 0 ? { git: Object.fromEntries(kept) } : {}) };
  }
  // The bundle's name stays as written in other settings: its change is told on the name itself.
  const filler = new VariableFiller(config, target, undefined, false);
  const fill = (value: unknown, depth = 0): unknown => {
    if (typeof value === "string") {
      const block = depth < 11 ? filler.block(value) : undefined;
      return block ? fill(block.value, depth + 1) : filler.text(value);
    }
    if (Array.isArray(value)) return value.map((item) => fill(item, depth));
    return isRecord(value) ? Object.fromEntries(Object.entries(value).flatMap(([name, item]) => (item === null ? [] : [[name, fill(item, depth)]]))) : value;
  };
  return Object.fromEntries(Object.entries(merged).flatMap(([name, value]) => (COMPARED_ELSEWHERE.has(name) || (value ?? null) === null ? [] : [[name, fill(value)]])));
}

/** What decides the folder where the CLI keeps its record of what it deployed. */
interface RecordPlace {
  name: unknown;
  root: unknown;
  state: unknown;
}
const PLACE_OF: Readonly<Record<string, keyof RecordPlace>> = { "bundle.name": "name", "workspace.root_path": "root", "workspace.state_path": "state" };

/**
 * The folder with the CLI's record, as `DefineDefaultWorkspaceRoot` and `DefineDefaultWorkspacePaths`
 * in its source give it. The same folder can be written in more than one way.
 */
function recordFolder({ name, root, state }: RecordPlace, target: string | undefined): string {
  const inBundle = (text: string) => text.replaceAll("${bundle.name}", () => String(name)).replaceAll("${bundle.target}", (reference) => target ?? reference);
  const rootFolder = inBundle(String(root ?? "~/.bundle/${bundle.name}/${bundle.target}"));
  const folder = posix.join(state === undefined ? `${rootFolder}/state` : inBundle(String(state)).replaceAll("${workspace.root_path}", () => rootFolder), "/");
  return folder.replace(/^\/Workspace(?=\/(?:Users|Shared|Repos)\/)/, "").replace(/^\/Users\/\$\{workspace\.current_user\.userName\}(?=\/)/, "~");
}

const placeIn = (sections: Body, name: unknown): RecordPlace => {
  const workspace = isRecord(sections.workspace) ? sections.workspace : {};
  return { name, root: workspace.root_path, state: workspace.state_path };
};

/**
 * Targets that have another name now, as old name and new name: both keep the CLI's record in the
 * same folder of the same workspace, so a deploy to the new name changes what the old one created.
 */
export function renamedTargets({ old, new: now }: VersionsToCompare): [string, string][] {
  const onlyIn = (version: VersionToCompare, other: VersionToCompare) =>
    Object.keys(version.config.targets ?? {}).flatMap((name): [string, string][] => {
      if (hasOwnKey(other.config.targets ?? {}, name)) return [];
      const sections = sectionsOf(version, name);
      const { host, profile } = isRecord(sections.workspace) ? sections.workspace : {};
      return [[name, JSON.stringify([recordFolder(placeIn(sections, bundleNameOf(version, name)), name), host, profile])]];
    });
  const gone = onlyIn(old, now);
  return onlyIn(now, old).flatMap(([name, record]): [string, string][] => {
    const before = gone.find(([, other]) => other === record);
    return before ? [[before[0], name]] : [];
  });
}

function sectionChanges(versions: VersionsToCompare, target: string | undefined): Change[] {
  const [before, after] = [sectionsOf(versions.old, target), sectionsOf(versions.new, target)];
  const [oldName, newName] = [bundleNameOf(versions.old, target), bundleNameOf(versions.new, target)];
  const [oldPlace, newPlace] = [placeIn(before, oldName), placeIn(after, newName)];
  /** Whether the record would have stayed where it was without this one change. */
  const movesRecord = (path: readonly PathPart[]): boolean => {
    const part = own(PLACE_OF, path.join("."));
    if (part === undefined || recordFolder(oldPlace, target) === recordFolder(newPlace, target)) return false;
    return recordFolder({ ...newPlace, [part]: oldPlace[part] }, target) !== recordFolder(newPlace, target);
  };
  /** The same text once the bundle's name and the target's are filled in: written another way, not changed. */
  const same: SameValue = (a, b) => {
    if (Array.isArray(a) || Array.isArray(b)) return false;
    const [old, now] = [[a, oldName] as const, [b, newName] as const].map(([value, name]) => String(value).replaceAll("${bundle.name}", () => String(name)).replaceAll("${bundle.target}", (text) => target ?? text));
    return old === now;
  };
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((section) => {
    let [old, now] = [own(before, section), own(after, section)];
    const isBlock = [old, now].some(isRecord);
    // A section that came or went is its settings, so each is told the same as one more.
    if (isBlock) [old, now] = [old ?? {}, now ?? {}];
    // Another kind of identity is one change, not one that went and one that came.
    const isOneValue = section === "run_as" && [old, now].every((value) => isRecord(value) && Object.keys(value).length === 1) && Object.keys(old as Body)[0] !== Object.keys(now as Body)[0];
    const values = isOneValue ? [{ change: "changed" as const, path: [section], setting: section, before: old, after: now }] : compareValues(old, now, same, [section], section);
    return values.map((value): Change => ({ ...editOf(versions, target, "bundle", value), ...(movesRecord(value.path) ? { movesRecord: true as const } : {}) }));
  });
}

/** A variable as it is written for a target. Its value isn't filled in: a variable it uses has a change of its own. */
function variableChanges(versions: VersionsToCompare, target: string | undefined): Change[] {
  const [old, now] = [versions.old.config.variables ?? {}, versions.new.config.variables ?? {}] as [Body, Body];
  return [...new Set([...Object.keys(old), ...Object.keys(now)])].flatMap((name): Change[] => {
    const [before, after] = [old, now].map((variables) => own(variables, name)) as [unknown, unknown];
    const [oldValue, newValue] = [versions.old, versions.new].map(({ config }) => {
      const written = writtenVariable(config, name, target);
      return written?.lookup ? { lookup: written.lookup } : written?.value;
    });
    const location = withLocation(variableEdit(name, versions, target));
    if (!hasOwnKey(old, name) || !hasOwnKey(now, name)) {
      const change = hasOwnKey(now, name) ? ("added" as const) : ("removed" as const);
      const value = { ...(oldValue !== undefined ? { before: oldValue } : {}), ...(newValue !== undefined ? { after: newValue } : {}) };
      return [{ change, path: ["variables", name], ...(value as Pick<Change, "before" | "after">), ...location }];
    }
    // Inside a value that is a secret, even the names of its settings stay out.
    const isSecret = isSensitive(versions, name);
    const values = compareValues(oldValue, newValue, never, ["variables", name, "default"]).map(({ change, ...value }): Change => {
      const { path, before: was, after: is, item } = value;
      return { change, path, ...(was !== undefined ? { before: was as NonNullable<Change["before"]> } : {}), ...(is !== undefined ? { after: is as NonNullable<Change["after"]> } : {}), ...(item ? { listItem: true as const } : {}), ...withLocation(variableEdit(name, versions, target, { inside: path.slice(3), isRemoved: change === "removed" })) };
    });
    const about = (definition: unknown) => Object.fromEntries(["description", "sensitive", "type"].flatMap((field) => (isRecord(definition) && (definition[field] ?? null) !== null ? [[field, definition[field]]] : [])));
    return [
      ...(isSecret && values.length > 0 ? [{ change: "changed" as const, path: ["variables", name, "default"], ...location }] : values),
      ...compareValues(about(before), about(after), never, ["variables", name]).map((value) => editOf(versions, undefined, "bundle", value)),
    ];
  });
}

/** A target that only one version has, unless nobody wrote it: a bundle without targets gets one from the CLI. */
function targetChanges({ old, new: now }: VersionsToCompare): Change[] {
  const onlyIn = (version: VersionToCompare, other: VersionToCompare, change: Change["change"]) =>
    Object.keys(version.config.targets ?? {}).flatMap((name): Change[] => {
      const location = version.written.targetLocation(name);
      return hasOwnKey(other.config.targets ?? {}, name) || !location ? [] : [{ change, path: ["targets", name], location }];
    });
  return [...onlyIn(old, now, "removed"), ...onlyIn(now, old, "added")];
}

/** The variable whose value a change is, or `BUNDLE_NAME`: what a resource's own changes then name as their reason. */
export function editedName([section, name, field]: readonly PathPart[]): string | undefined {
  if (section === "variables" && typeof name === "string" && (field === undefined || field === "default")) return name;
  return section === "bundle" && name === "name" ? BUNDLE_NAME : undefined;
}

export function bundleSettingChanges(versions: VersionsToCompare, target: string | undefined): Change[] {
  const changes = [...targetChanges(versions), ...sectionChanges(versions, target), ...variableChanges(versions, target)];
  if (!changes.some(({ path }) => editedName(path) !== undefined)) return changes;
  const users: [DiffResource, Set<string>][] = [...resolveResources(versions.new, target, "asWritten").resources].flatMap(([type, group]) =>
    [...group].map(([key, body]): [DiffResource, Set<string>] => [{ type, key }, usedIn(body, [versions.new], target)]),
  );
  return changes.map((change) => {
    const name = editedName(change.path);
    const usedBy = name === undefined ? [] : users.filter(([, names]) => names.has(name)).map(([resource]) => resource);
    return usedBy.length > 0 ? { ...change, usedBy } : change;
  });
}
