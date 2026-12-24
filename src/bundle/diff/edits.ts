import { own } from "../ownKeys.js";
import { splitVariableReference, writtenVariable } from "../targetResolution.js";
import type { DiffLocation, DiffVersion, Edit, PathPart } from "./bundleDiff.js";
import type { ValueChange } from "./compareValues.js";
import type { VersionsToCompare, VersionToCompare } from "./compareVersions.js";
import { BUNDLE_NAME } from "./ownNames.js";
import { isRecord } from "./resolvedResources.js";
import type { SettingOwner } from "./writtenBundle.js";

/** What a changed value has around it, whether a resource's or the bundle's own: where it is written, and what was edited to change it. */

const REFERENCE = /(?<!\$)\$\{(?:var\.([^}]+)|bundle\.name)\}/g;

/** The variables a text names, and the bundle's own name. */
function namedIn(written: unknown): string[] {
  const text = typeof written === "string" ? written : JSON.stringify(written ?? null);
  return [...new Set([...text.matchAll(REFERENCE)].map(([, reference]) => (reference === undefined ? BUNDLE_NAME : splitVariableReference(reference).name)))];
}

/** The same, with the variables those use in turn. */
export function usedIn(written: unknown, versionsOf: readonly VersionToCompare[], target: string | undefined): Set<string> {
  const seen = new Set<string>();
  const visit = (names: readonly string[]): void => {
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (name !== BUNDLE_NAME) for (const { config } of versionsOf) visit(namedIn(writtenVariable(config, name, target)?.value));
    }
  };
  visit(namedIn(written));
  return seen;
}

/** The bundle's name for a target. */
export function bundleNameOf({ config }: VersionToCompare, target: string | undefined): unknown {
  const inTarget = target === undefined ? undefined : own(config.targets, target)?.bundle;
  return (isRecord(inTarget) ? inTarget.name : undefined) ?? config.bundle?.name;
}

/** The variables a written setting uses, directly or through each other, that are set to something else now. */
function changedVariables(written: unknown, { old, new: now }: VersionsToCompare, target: string | undefined): string[] {
  return [...usedIn(written, [now], target)].filter((name) => {
    const [before, after] = [old, now].map((version) => (name === BUNDLE_NAME ? bundleNameOf(version, target) : writtenVariable(version.config, name, target)));
    return JSON.stringify(before) !== JSON.stringify(after);
  });
}

/**
 * Where a variable was edited: in the target when it sets the variable, or did before, and else at its default.
 *
 * @param inside The setting that changed inside the variable's value, and whether it is gone.
 */
export function variableEdit(
  name: string,
  { old, new: now }: VersionsToCompare,
  target: string | undefined,
  { inside = [], isRemoved = false }: { inside?: readonly PathPart[]; isRemoved?: boolean } = {},
): DiffLocation | undefined {
  if (name === BUNDLE_NAME) return now.written.setting("bundle", ["bundle", "name"], target)?.location;
  const [wasInTarget, isInTarget] = [old, now].map(({ written }) => written.setsVariable(name, target));
  // What was taken out is only in the old version, unless the target now has a value without it.
  const isOnlyInOld = (wasInTarget && !isInTarget) || (isRemoved && wasInTarget === isInTarget);
  return (isOnlyInOld ? undefined : now.written.variableLocation(name, target, inside)) ?? old.written.variableLocation(name, target, inside);
}

export function withLocation(location: DiffLocation | undefined): { location?: DiffLocation } {
  return location ? { location } : {};
}

/** A changed value with its line and the edited variables it uses. `pathIn` gives the path as one version writes it. */
export function editOf(
  versions: VersionsToCompare,
  target: string | undefined,
  owner: SettingOwner,
  { change, path, before, after, item }: ValueChange,
  pathIn: (version: DiffVersion) => readonly PathPart[] = () => path,
): Omit<Edit, "targets"> {
  /** How often an item is in a version's list, in these words. */
  const timesIn = (version: DiffVersion, written: unknown) => versions[version].written.timesListed(owner, pathIn(version), target, written);
  const isEdited = (written: unknown) => timesIn("old", written) !== timesIn("new", written);
  const placeIn = (version: DiffVersion) => {
    const other = version === "old" ? "new" : "old";
    const given = after ?? before;
    const isStill = (written: unknown) => versions[other].written.hasItem(owner, pathIn(other), target, written, given);
    return versions[version].written.setting(owner, pathIn(version), target, item ? { value: given, isEdited, isStill } : undefined);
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
    ...(before !== undefined ? { before: before as NonNullable<Edit["before"]> } : {}),
    ...(after !== undefined ? { after: after as NonNullable<Edit["after"]> } : {}),
    ...(item ? { listItem: true as const } : {}),
    ...withLocation(lostInTarget ? other?.location : place?.location),
    ...(variables.length > 0 ? { variables } : {}),
    ...(onlyVariables ? { onlyVariables } : {}),
  };
}
