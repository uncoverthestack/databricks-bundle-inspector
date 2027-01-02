/**
 * Puts what the comparison found on the inspector's own boxes, tasks and lines (#1145). The
 * comparison only has facts; which box a change is on, and what is said there, is decided here.
 */
import { startOf, wireFollower } from "../followWires.js";
import type { BundleChange, ChangedFile as FileOfDiff, DiffLocation, DiffResource, DiffVersion, Edit, NewOrGoneFile, PathPart, Wire, WireEnd } from "../bundleDiff.js";
import { BUNDLE_NAME } from "../ownNames.js";
import { UNORDERED } from "../unorderedLists.js";
import type { ParsedBundleConfig } from "../../graph/bundleGraph.js";
import type { ComparedDiff } from "../../../shared/changesMessages.js";
import type { PlacedSetting } from "./bundleSettings.js";
import { listed, plural, sentenceOf, settingWords, shortened, valueText, type ChangeForm, type SettingWords } from "./changeWords.js";
import { resourceGroupWords } from "../../../shared/resourceGroupWords.js";

const lastSetting = (path: readonly PathPart[]): string => path.filter((part) => typeof part === "string").at(-1) ?? "";

/** Whom a permission is for: an entry has one of these. */
const PRINCIPALS = ["user_name", "group_name", "service_principal_name"];

/** What an item of an unnamed list is about, for the lists where that is certain, and the part of it that can change. */
function subjectOf(list: string, item: unknown): { kind: string; name: string; value: unknown; field?: string } | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const block = item as Record<string, unknown>;
  if (list === "libraries") {
    const written = (block.pypi as { package?: unknown } | null | undefined)?.package;
    // As pip reads a name: capitals and the kind of dash don't matter.
    const name = typeof written === "string" ? /^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(written)?.[0].toLowerCase().replace(/[-_.]+/g, "-") : undefined;
    return name === undefined ? undefined : { kind: "package", name, value: item };
  }
  if (list !== "permissions" || Object.keys(block).length !== 2) return undefined;
  const field = PRINCIPALS.find((name) => typeof block[name] === "string");
  return field !== undefined && block.level !== undefined ? { kind: "permission", name: block[field] as string, value: block.level, field } : undefined;
}

/**
 * A new version of a package, or another permission level for the same person, is one edit, though
 * the comparison gives the old and the new item of the list.
 */
export function joinItems<Item extends Edit & { resource?: DiffResource }>(changes: readonly Item[]): Item[] {
  const bySubject = new Map<string, Item[]>();
  for (const change of changes) {
    const subject = change.listItem ? subjectOf(lastSetting(change.path), change.before ?? change.after) : undefined;
    if (!subject) continue;
    // A group and a service principal can have one name: two different principals.
    const key = JSON.stringify([change.resource, change.path, change.targets, subject.field, subject.name]);
    bySubject.set(key, [...(bySubject.get(key) ?? []), change]);
  }
  const joined = new Map<Item, Item | undefined>();
  for (const pair of bySubject.values()) {
    const [removed, added] = [pair.find(({ change }) => change === "removed"), pair.find(({ change }) => change === "added")];
    if (pair.length !== 2 || !removed || !added) continue;
    joined.set(removed, undefined);
    joined.set(added, { ...added, change: "changed", before: removed.before! });
  }
  return changes.flatMap((change) => (joined.has(change) ? (joined.get(change) ?? []) : change));
}

/** Of two lists of plain values, only the values that differ. Nothing when that would hide a change of order. */
function listDifference(before: unknown, after: unknown, setting: string): { before: unknown[]; after: unknown[] } | undefined {
  const isPlain = (value: unknown): value is unknown[] => Array.isArray(value) && value.every((item) => typeof item !== "object" || item === null);
  if (!isPlain(before) || !isPlain(after)) return undefined;
  if (!UNORDERED.has(setting)) {
    // Values replaced where they stood, or more or fewer at the end. Anything else moves the others.
    const shared = Math.min(before.length, after.length);
    const changed = Array.from({ length: shared }, (_, index) => index).filter((index) => before[index] !== after[index]);
    if (changed.length > 0 && before.length !== after.length) return undefined;
    if (changed.some((index) => after.includes(before[index]) || before.includes(after[index]))) return undefined;
    const difference = (list: unknown[]) => (changed.length > 0 ? changed.map((index) => list[index]) : list.slice(shared));
    const [removed, added] = [difference(before), difference(after)];
    return removed.length + added.length > 0 ? { before: removed, after: added } : undefined;
  }
  const added = [...after];
  const removed = before.filter((item) => {
    const match = added.indexOf(item);
    if (match !== -1) added.splice(match, 1);
    return match === -1;
  });
  return removed.length + added.length > 0 ? { before: removed, after: added } : undefined;
}

/** The old and the new text of a change, and how it is told. `subject` is the item of an unnamed list both are about. */
export function toldValues({ path, change, listItem, before: old, after: now }: Edit): Pick<ToldChange, "change" | "form" | "before" | "after"> & { subject?: { kind: string; name: string } } {
  const setting = lastSetting(path);
  const subject = listItem && change === "changed" ? subjectOf(setting, now) : undefined;
  const items = listDifference(old, now, setting);
  const text = (value: unknown[] | undefined, whole: unknown) => (items ? (value?.length ? valueText(value) : undefined) : valueText(whole));
  const [before, after] = subject ? [valueText(subjectOf(setting, old)?.value), valueText(subject.value)] : shortened(text(items?.before, old), text(items?.after, now));
  // Only some items came, or only some went: said like one item of a list.
  const onlyOneWay = items && (before === undefined || after === undefined);
  return {
    change: onlyOneWay ? (before === undefined ? "added" : "removed") : change,
    form: (listItem && !subject) || onlyOneWay ? "item" : "setting",
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
    ...(subject ? { subject } : {}),
  };
}

export type InScope<Item extends Edit> = Item & {
  /** Targets where the same setting changed too, to other values. */
  differsIn: string[];
  /** Those targets are ones with another name now, which the target menu doesn't have: none in it has the change. */
  onlyRenamed?: true;
};
type ScopedChange = InScope<BundleChange>;

export interface Scope {
  changes: ScopedChange[];
  /** What happened to each file the changes name. */
  files: readonly FileOfDiff[];
  wires: readonly Wire[];
}

/** The same setting of the same resource, or of the bundle, whatever its values. Two items added to one list are two places. */
export const placeOf = ({ resource, path, change, listItem, before, after, content }: Edit & Partial<Pick<BundleChange, "resource" | "content">>): string =>
  JSON.stringify([resource?.type, resource?.key, path, change, ...(listItem ? [before ?? after] : []), ...(content ? [content.named] : [])]);

/** The change with the line and the variables this target has it from. */
function asWrittenIn<Item extends Edit>(change: Item, target: string): Item {
  const here = change.writtenAt?.find(({ targets }) => targets.includes(target));
  if (!here) return change;
  const { location: _location, variables: _variables, onlyVariables: _onlyVariables, ...rest } = change;
  return { ...rest, ...(here.location ? { location: here.location } : {}), ...(here.variables ? { variables: here.variables } : {}), ...(here.onlyVariables ? { onlyVariables: here.onlyVariables } : {}) } as Item;
}

/**
 * The changes one choice in the target menu shows, each with the targets that have it too and those
 * where it differs. `inRenamed` is asked only for what no other target has.
 */
export function inScope<Item extends Edit & { resource?: DiffResource }>(inTargets: readonly Item[], inPreview: readonly Item[], target: string | null, inRenamed: readonly Item[] = []): InScope<Item>[] {
  const byPlaceOf = (items: readonly Item[]) => Map.groupBy(items, placeOf);
  const [byPlace, renamedByPlace] = [byPlaceOf(inTargets), byPlaceOf(inRenamed)];
  const targetsOf = (changes: readonly Item[]) => [...new Set(changes.flatMap(({ targets }) => targets))];
  const valuesOf = ({ before, after, content }: Item & Pick<Partial<BundleChange>, "content">) => JSON.stringify([before, after, content]);
  const shown = target === null ? inPreview : inTargets.filter(({ targets }) => targets.includes(target)).map((change) => asWrittenIn(change, target));
  return shown.map((change) => {
    const place = placeOf(change);
    const onlyRenamed = !byPlace.has(place) && renamedByPlace.has(place);
    const others = (onlyRenamed ? renamedByPlace : byPlace).get(place) ?? [];
    const values = valuesOf(change);
    // A value still written as ${...} in the preview is filled in for each target: the same edit, not another one.
    const same = others.filter((other) => valuesOf(other) === values || (target === null && values.includes("${")));
    return { ...change, targets: targetsOf(same), differsIn: targetsOf(others.filter((other) => !same.includes(other))), ...(onlyRenamed ? { onlyRenamed } : {}) };
  });
}

/**
 * A deploy is always to a target. What no target has, such as a default that each one replaces, is a
 * change to the files and nothing the next deploy does, so there is nothing to check before it. What
 * only follows another resource is told for its warning alone, and goes with it.
 */
function onlyWhatDeploys(change: ScopedChange, targets: readonly string[]): ScopedChange[] {
  if (targets.length === 0 || change.targets.length > 0 || change.differsIn.length > 0) return [change];
  const { warning: _warning, contents: _contents, oldNameIn: _oldNameIn, ...rest } = change;
  return change.follows ? [] : [rest];
}

/**
 * Without a target, a warning is about the bundle as written, such as one that `prevent_destroy`
 * doesn't protect at the top while every target does. When no target has that warning for the change,
 * and those that have the change agree on another, theirs is the true one (#1536).
 */
function asDeployed(change: ScopedChange, inTargets: ReadonlyMap<string, readonly BundleChange[]>): ScopedChange {
  const deployed = inTargets.get(placeOf(change)) ?? [];
  const warningOf = (one: BundleChange) => JSON.stringify([one.warning, one.contents]);
  const [first, ...others] = new Set(deployed.map(warningOf));
  if (first === undefined || others.length > 0 || first === warningOf(change)) return change;
  const { warning: _warning, contents: _contents, sameSettingsAs: _sameSettingsAs, ...rest } = change;
  const { warning, contents, sameSettingsAs } = deployed[0]!;
  return { ...rest, ...(warning ? { warning } : {}), ...(contents ? { contents } : {}), ...(sameSettingsAs !== undefined ? { sameSettingsAs } : {}) };
}

/**
 * What one choice in the target menu shows: that target's own changes, or, without one, the
 * structural preview compared with itself. The list and the drawing are always of the same bundle.
 */
export function scopeOf(diff: ComparedDiff, target: string | null): Scope {
  const inTargets = Map.groupBy(target === null ? diff.changes : [], placeOf);
  const changes = inScope(diff.changes, diff.preview.changes, target, diff.renamedTargets?.changes)
    .map((change) => asDeployed(change, inTargets))
    .flatMap((change) => onlyWhatDeploys(change, diff.targets));
  return { changes, files: diff.files, wires: target === null ? diff.preview.wires : diff.wires };
}

/**
 * The comparison of only the targets that have another name now, under the new one. They are told as
 * any other target is. Nothing when they have no change.
 */
export function inRenamedTargets(diff: ComparedDiff): ComparedDiff | undefined {
  if (!diff.renamedTargets) return undefined;
  const { changes, settings } = diff.renamedTargets;
  const targets = [...new Set([...changes, ...settings].flatMap((change) => change.targets))];
  return targets.length > 0 ? { ...diff, targets, changes, settings } : undefined;
}

/** What the next deploy may do, with the words on the box and the sentence about some resources. */
const DEPLOY_DOES = {
  mayBeDeleted: { tag: "may be deleted", says: (what: string) => `The next deploy may delete ${what}.` },
  mayBeRecreated: { tag: "may be recreated", says: (what: string) => `The next deploy may delete and recreate ${what}.` },
  mayStopDeploy: { tag: "deploy may stop", says: (what: string) => `The next deploy may stop: prevent_destroy protects ${what} from being deleted and recreated.` },
} as const;
type DeployDoes = keyof typeof DEPLOY_DOES;

/** Something to look at before the next deploy: what may be deleted, what may stop it, or what still has an old name. */
export interface DeployCheck {
  /** The words on the box, when a deploy may delete something, or stop. */
  tag?: string;
  text: string;
  /** The same without who still uses an old name, for text that names each of `places`. */
  warns: string;
  /** What the next deploy may do because of it, when that is all there is to say. */
  does?: DeployDoes;
  /** Whether what is in it may be lost with that. Only together with `does`. */
  losesContents?: true;
  /** Where the old name still is, and the line to write there when the comparison knows it. */
  places: { box: string; label: string; location?: DiffLocation; code?: string }[];
}

/** A change with its words, whether to a resource or to the bundle's own settings. */
export interface ToldChange extends SettingWords {
  place: string;
  change: Edit["change"];
  form: ChangeForm;
  targets: readonly string[];
  differsIn: readonly string[];
  onlyRenamed?: true;
  location?: DiffLocation;
  before?: string;
  after?: string;
  hidden: boolean;
  /** The edited variables it uses. */
  variables?: readonly { name: string; location?: DiffLocation }[];
  /** The setting itself is written as it was: only `variables` were edited. */
  onlyVariables?: true;
  /** The resource the setting takes its value from, when it is that one that changed: also written as it was. */
  follows?: { type: string; key: string; kind: string };
  note?: string;
  /** The changed files behind the setting, when it is those that changed. */
  files?: readonly FileOfDiff[];
}

export interface PlacedChange extends ToldChange {
  id: number;
  layer: BundleChange["layer"];
  /** The box of the resource it belongs to, and the one it is marked on: a job's cluster can have its own. */
  owner: string;
  box: string;
  ownerKind: string;
  ownerKey: string;
  taskId?: string;
  /** The task or cluster it is in, and which of the two. */
  where: string;
  whereKind: string;
  /** A whole resource or task was added or removed. */
  whole: boolean;
  /** The resource got another name. */
  renames: boolean;
  check?: DeployCheck;
  /** Among another target's changes: the edit itself is in view already, and only what a deploy to that target does is new. */
  onlyCheck?: true;
  /** Where to start following the wires, and in which version: what used an old name is joined to it only there. */
  start: WireEnd;
  version: DiffVersion;
}

export const boxOf = ({ type, key }: DiffResource): string => `resources.${type}.${key}`;

function valueAt(config: ParsedBundleConfig, { type, key }: DiffResource, path: readonly PathPart[]): unknown {
  const start = (config.resources as Record<string, Record<string, unknown>> | undefined)?.[type]?.[key];
  return path.reduce<unknown>((value, part) => {
    if (typeof value !== "object" || value === null) return undefined;
    if (typeof part === "string") return Object.hasOwn(value, part) ? (value as Record<string, unknown>)[part] : undefined;
    return Array.isArray(value) ? value.find((item: unknown) => (item as Record<string, unknown> | null)?.[part.key] === part.value) : undefined;
  }, start);
}

function checkOf(change: BundleChange, kind: string, now: ParsedBundleConfig): DeployCheck | undefined {
  const { resource, warning, contents, sameSettingsAs, oldNameIn = [], path, before } = change;
  const sentences: string[] = [];
  const goesToo = resource.type === "pipelines" ? " and its tables" : " and everything in it";
  if (warning) sentences.push(DEPLOY_DOES[warning].says(`this ${kind}${warning === "mayBeDeleted" && contents ? goesToo : ""}`));
  if (warning === "mayBeRecreated" && contents) sentences.push("Everything in it may be lost.");
  if (contents === "restorable") sentences.push("Databricks keeps a deleted project for some days, so it can be restored.");
  if (warning && sameSettingsAs !== undefined) {
    sentences.push(`${sameSettingsAs} has the same settings, so this may be a rename. To keep the same ${kind}, keep the key ${resource.key}.`);
  }
  const warns = sentences.join(" ");
  const isOnlyDeploy = warning !== undefined && sameSettingsAs === undefined;
  const renamed = path.length === 1 && path[0] === "name" && change.change !== "removed";
  const places = oldNameIn.map((place) => {
    // Only when the setting is that name and nothing else: a longer text needs more than the reference.
    const canFollow = renamed && valueAt(now, place.resource, place.path) === before;
    return {
      box: boxOf(place.resource),
      label: place.resource.key,
      ...(place.location ? { location: place.location } : {}),
      ...(canFollow ? { code: `${lastSetting(place.path)}: \${resources.${resource.type}.${resource.key}.name}` } : {}),
    };
  });
  if (places.length > 0) {
    const [first, ...others] = [...new Set(places.map(({ label }) => label))];
    const who = others.length > 0 ? `${first} and ${plural(others.length, "other")} still use` : `${first} still uses`;
    const followed = places.some(({ code }) => code !== undefined);
    sentences.push(`${who} the old name.${followed ? " To follow the rename, write:" : ""}`);
  }
  if (sentences.length === 0) return undefined;
  return { ...(warning ? { tag: DEPLOY_DOES[warning].tag } : {}), text: sentences.join(" "), warns, ...(isOnlyDeploy && places.length === 0 ? { does: warning, ...(contents ? { losesContents: true as const } : {}) } : {}), places };
}

/** Where a change is written, and in which targets. */
export function toldWhere(change: InScope<Edit> & { resource?: DiffResource }): Pick<ToldChange, "place" | "targets" | "differsIn" | "onlyRenamed" | "location" | "hidden" | "variables" | "onlyVariables"> {
  return {
    place: placeOf(change),
    targets: change.targets,
    differsIn: change.differsIn,
    ...(change.onlyRenamed ? { onlyRenamed: true as const } : {}),
    ...(change.location ? { location: change.location } : {}),
    hidden: change.valueHidden === true,
    ...(change.variables ? { variables: change.variables as NonNullable<ToldChange["variables"]> } : {}),
    ...(change.onlyVariables ? { onlyVariables: true as const } : {}),
  };
}

const LEFT_OUT: Readonly<Record<NonNullable<NonNullable<BundleChange["content"]>["notUploaded"]>[number]["by"], string>> = {
  gitignore: "a Git ignore rule leaves it out",
  syncExclude: "sync.exclude leaves it out",
  syncPaths: "it is outside sync.paths",
  link: "it is a link",
  never: "its folder is never uploaded",
};

/** Whether a name stands for all the files in a folder or behind a pattern. */
const isGroup = ({ named, files }: NonNullable<BundleChange["content"]>): boolean => named.endsWith("/") || (/[*?[]/.test(named) && !files.includes(named));

/** What is said of the files a setting names. */
function toldFiles(content: NonNullable<BundleChange["content"]>, all: ReadonlyMap<string, FileOfDiff>): Pick<PlacedChange, "kind" | "name" | "inside" | "change" | "form" | "files" | "note"> {
  const files = content.files.map((file): FileOfDiff => all.get(file) ?? { file, change: "changed" });
  const group = isGroup(content);
  const left = content.notUploaded ?? [];
  const names = left.map(({ file }) => file);
  const note = group
    ? `A deploy may not upload ${names.length > 3 ? `${names.length} of these files` : listed(names)}.`
    : `A deploy may not upload it: ${left[0] ? LEFT_OUT[left[0].by] : ""}.`;
  return {
    kind: "",
    name: content.named,
    inside: group ? `has ${plural(files.length, "changed file")}` : "",
    change: group ? "changed" : files[0]!.change,
    form: "files",
    files,
    ...(left.length > 0 ? { note } : {}),
  };
}

/** Lines that came and went in some files together. Nothing when none of them could be counted. */
export function linesOf(files: readonly Pick<FileOfDiff, "lines">[]): FileOfDiff["lines"] {
  const counted = files.flatMap(({ lines }) => lines ?? []);
  if (counted.length === 0) return undefined;
  return { added: counted.reduce((sum, { added }) => sum + added, 0), removed: counted.reduce((sum, { removed }) => sum + removed, 0) };
}

/** Such as `12 lines added, 3 removed`. */
export function lineWords({ added, removed }: NonNullable<FileOfDiff["lines"]>): string {
  if (added > 0 && removed > 0) return `${plural(added, "line")} added, ${removed} removed`;
  return added > 0 ? `${plural(added, "line")} added` : removed > 0 ? `${plural(removed, "line")} removed` : "no lines changed";
}

function placeChange(change: ScopedChange, id: number, hasBox: (id: string) => boolean, now: ParsedBundleConfig, files: ReadonlyMap<string, FileOfDiff>): PlacedChange {
  const { resource, path, jobPart: part } = change;
  const owner = boxOf(resource);
  const ownerKind = resourceGroupWords(resource.type);
  const cluster = part?.kind === "shared" && part.list === "job_clusters" && part.name !== undefined ? `${owner}.job_clusters.${part.name}` : undefined;
  const task = part?.kind === "task" ? part.task : part?.kind === "edge" ? part.to : undefined;
  const sharedKind = part?.kind === "shared" ? (part.list === "environments" ? "environment" : "cluster") : "";
  const { subject, ...values } = toldValues(change);
  const check = checkOf(change, ownerKind, now);
  // The resource, or one task or shared compute of a job. What used one that is gone is joined to it only in the old version.
  const isWhole = path.length === 0 || (path.length === 2 && (part?.kind === "task" || part?.kind === "shared"));
  const placed: PlacedChange = {
    ...settingWords(path),
    ...values,
    ...toldWhere(change),
    id,
    layer: change.layer,
    owner,
    box: cluster !== undefined && hasBox(cluster) ? cluster : owner,
    ownerKind,
    ownerKey: resource.key,
    ...(task !== undefined ? { taskId: `${owner}.tasks.${task}` } : {}),
    where: task ?? (part?.kind === "shared" ? (part.name ?? "") : ""),
    whereKind: task !== undefined ? "task" : sharedKind,
    whole: false,
    renames: path.length === 1 && path[0] === "name" && change.change === "changed",
    ...(check ? { check } : {}),
    ...(change.follows ? { follows: { ...change.follows, kind: resourceGroupWords(change.follows.type) } } : {}),
    ...(!check?.tag && change.sameSettingsAs !== undefined ? { note: `Same settings as ${change.sameSettingsAs}.` } : {}),
    start: startOf(change),
    version: change.layer === "names" || (isWhole && change.change === "removed") ? "old" : "new",
  };
  if (change.content) {
    // The setting's own line isn't what was edited.
    const { location: _location, variables: _variables, ...rest } = placed;
    return { ...rest, ...toldFiles(change.content, files) };
  }
  /** The whole thing stands in the sentence by its name, never by its settings. */
  const wholeThing = (kind: string, name: string, more: Partial<PlacedChange>): PlacedChange => {
    const { before: _before, after: _after, variables, ...rest } = placed;
    // A variable somewhere inside a new task says nothing about where the task comes from.
    return { ...rest, ...(placed.onlyVariables && variables ? { variables } : {}), form: "whole", kind, name: "", inside: "", hidden: false, where: "", whereKind: "", [change.change === "removed" ? "before" : "after"]: name, ...more };
  };
  if (path.length === 0) return wholeThing(ownerKind, resource.key, { whole: true });
  if (part?.kind === "task" && path.length === 2 && change.change !== "changed") return wholeThing("task", part.task, { whole: true });
  if (part?.kind === "shared" && part.name !== undefined && path.length === 2 && change.change !== "changed") return wholeThing(sharedKind, part.name, {});
  if (part?.kind === "edge") {
    // Another outcome of the same task: both values are the outcome, and the task is said first.
    if (change.change === "changed") return { ...placed, kind: "outcome of task", name: part.from, inside: "" };
    const { before: _before, after: _after, ...rest } = placed;
    return { ...rest, form: "edge", hidden: false, [change.change === "removed" ? "before" : "after"]: part.from };
  }
  return subject ? { ...placed, kind: subject.kind, name: subject.name, inside: "" } : placed;
}

/** Every change of one scope, on the box and the task it belongs to, with its words. */
export function placeChanges(scope: Scope, hasBox: (id: string) => boolean, now: ParsedBundleConfig): PlacedChange[] {
  const files = new Map(scope.files.map((changed) => [changed.file, changed]));
  return joinItems(scope.changes).map((change, id) => placeChange(change, id, hasBox, now, files));
}

export interface MoreInTarget {
  target: string;
  changes: PlacedChange[];
  /** Of the bundle's own settings. */
  settings: PlacedSetting[];
  /** It has another name now, so it isn't in the target menu and has no view of its own. */
  isRenamed?: true;
}

/**
 * Changes other targets have and this view does not. Another value for the same setting is said on the
 * change itself. Another warning is not: a deploy to that target may delete what this one keeps (#1536).
 */
export function moreIn(here: Omit<MoreInTarget, "target">, others: readonly MoreInTarget[]): MoreInTarget[] {
  const places = new Set([...here.changes, ...here.settings].map(({ place }) => place));
  const isMore = ({ place }: ToldChange) => !places.has(place);
  const checksHere = Map.groupBy(here.changes.filter(({ check }) => check), ({ place }) => place);
  const warnsMore = ({ place, check }: PlacedChange) => {
    if (!check) return false;
    const said = (checksHere.get(place) ?? []).map((change) => change.check!);
    const boxes = new Set(said.flatMap((one) => one.places.map(({ box }) => box)));
    return (check.warns !== "" && !said.some(({ warns }) => warns === check.warns)) || check.places.some(({ box }) => !boxes.has(box));
  };
  const more = (change: PlacedChange): PlacedChange[] => (isMore(change) ? [change] : warnsMore(change) ? [{ ...change, onlyCheck: true }] : []);
  return others
    .map((other) => ({ ...other, changes: other.changes.flatMap(more), settings: other.settings.filter(isMore) }))
    .filter(({ changes, settings }) => changes.length + settings.length > 0);
}

/** Whether someone changed the setting itself, and not only a variable or a resource it takes its value from. */
export const isEdited = ({ onlyVariables, follows }: Pick<ToldChange, "onlyVariables" | "follows">): boolean => !onlyVariables && !follows;

/** What is behind changes nobody wrote themselves, such as `variable catalog` or `schema raw`. */
export function causeWords({ variables = [], onlyVariables, follows }: Pick<ToldChange, "variables" | "onlyVariables" | "follows">): string {
  if (onlyVariables) return variableWords(variables);
  return follows ? `${follows.kind} ${follows.key}` : "";
}

/** The variables behind the changes nobody wrote themselves. */
const variablesOf = (changes: readonly ToldChange[]): string[] => [...new Set(changes.flatMap(({ onlyVariables, variables }) => (onlyVariables ? (variables ?? []).map(({ name }) => name) : [])))];

/** Changes made by hand, one by one: a file counts once, however many settings name it. */
function countOwn(changes: readonly ToldChange[]): number {
  const own = changes.filter(isEdited);
  return own.filter(({ form }) => form !== "files").length + new Set(own.flatMap(({ form, name }) => (form === "files" ? [name] : []))).size;
}

/** The changes someone made: an edited variable is one, however many settings use it. */
export function countEdits(all: readonly PlacedChange[], settings: readonly PlacedSetting[] = []): number {
  const changes = all.filter(({ onlyCheck }) => !onlyCheck);
  const variables = new Set([...variablesOf(changes), ...variablesOf(settings), ...settings.flatMap(({ variable }) => variable ?? [])]);
  return countOwn([...changes, ...settings.filter(({ variable }) => variable === undefined)]) + variables.size;
}

/** The files several resources use. Each of them counts such a file, and the total counts it once, so the boxes add up to more. */
export function sharedFiles(changes: readonly PlacedChange[]): { names: string[]; words: string } | undefined {
  const users = new Map<string, Set<string>>();
  const groups = new Set<string>();
  for (const change of changes) {
    if (change.form !== "files" || !isEdited(change)) continue;
    users.set(change.name, (users.get(change.name) ?? new Set()).add(change.owner));
    if (change.inside) groups.add(change.name);
  }
  const names = [...users].flatMap(([name, { size }]) => (size > 1 ? [name] : [])).sort((a, b) => a.localeCompare(b));
  if (names.length === 0) return undefined;
  const hasFolder = names.some((name) => groups.has(name));
  const what = hasFolder ? (names.length === 1 ? "folder" : "files or folders") : names.length === 1 ? "file" : "files";
  return { names, words: `${names.length} shared ${what} ${names.length === 1 ? "is" : "are each"} counted once.` };
}

/**
 * The changes to look at first: without those that only came with a variable or another resource,
 * unless there are no others, or a deploy needs a look at them.
 */
export function editedFirst(changes: readonly PlacedChange[]): readonly PlacedChange[] {
  if (!changes.some(isEdited)) return changes;
  return changes.filter((change) => isEdited(change) || change.check);
}

/** The tasks to look at first. A change on the job itself never leaves out the tasks a variable changed. */
export const tasksFirst = (changes: readonly PlacedChange[]): Set<string> => new Set(editedFirst(changes.filter(({ taskId }) => taskId !== undefined)).map(({ taskId }) => taskId!));

/** The boxes these changes are on. */
export const boxesOf = (changes: readonly PlacedChange[]): Set<string> => new Set(changes.flatMap(({ owner, box }) => [owner, box]));

/** What a box, a task or a chip shows. */
export interface ChangeMark {
  /** Its own changes in view. None when they are counted on another box, which `title` names. */
  count: number;
  /** The variables that changed something here too, which are counted once for the bundle, or the resource that did. */
  via?: string;
  title?: string;
  tag?: string;
  /** The box's line says the tag's words too, so the tag is only for when no line is drawn. */
  tagIsOnLine?: true;
  rename?: { before?: string; after?: string };
  isNew: boolean;
  gone: boolean;
}

/** Whether a resource, a task or a job's own cluster is new or gone. Picking one kind of change never hides that. */
export function wholeOf(all: readonly PlacedChange[], id: string): Pick<ChangeMark, "isNew" | "gone"> {
  const change = all.find(({ whole, form, taskId, owner, box }) => (whole ? (taskId ?? owner) === id : form === "whole" && box === id && owner !== id));
  return { isNew: change?.change === "added", gone: change?.change === "removed" };
}

export function markOf(all: readonly PlacedChange[], shown: readonly PlacedChange[], id: string): ChangeMark {
  const tag = shown.find(({ check }) => check?.tag !== undefined)?.check?.tag;
  const rename = shown.find(({ renames }) => renames);
  const variables = variablesOf(shown).map((name) => (name === BUNDLE_NAME ? "bundle name" : name));
  const followed = [...new Set(shown.flatMap(({ onlyVariables, follows }) => (follows && !onlyVariables ? [follows.key] : [])))];
  const via = variables.length > 0 ? variables : followed;
  return {
    count: countOwn(shown),
    ...(via.length > 0 ? { via: via.length === 1 ? `via ${via[0]}` : `via ${via.length} ${variables.length > 0 ? "variables" : "resources"}` } : {}),
    ...(tag !== undefined ? { tag } : {}),
    ...(rename ? { rename: { ...(rename.before !== undefined ? { before: rename.before } : {}), ...(rename.after !== undefined ? { after: rename.after } : {}) } } : {}),
    ...wholeOf(all, id),
  };
}

/** The changes a box's details list: its own, those of a cluster it shows, and a rename it doesn't follow yet. */
export function changesOn(shown: readonly PlacedChange[], id: string): { own: PlacedChange[]; oldNames: PlacedChange[] } {
  const own = shown.filter(({ owner, box }) => owner === id || box === id);
  return { own, oldNames: shown.filter((change) => !own.includes(change) && change.check?.places.some((place) => place.box === id)) };
}

/** What a box on the overview shows. */
export function boxMark(all: readonly PlacedChange[], shown: readonly PlacedChange[], id: string): ChangeMark {
  const { own, oldNames } = changesOn(shown, id);
  // A cluster inside a job is marked, and not counted again: the job counts every change in it.
  if (own.some(isEdited) && own.every(({ owner }) => owner !== id)) return { count: 0, title: `Changed. Counted on ${own[0]!.ownerKey}.`, ...wholeOf(all, id) };
  const mark = markOf(all, own, id);
  return mark.tag === undefined && oldNames.length > 0 ? { ...mark, tag: "uses old name", tagIsOnLine: true } : mark;
}

/** Which targets a change reaches, when it is not all of them. */
export function onlyWords({ differsIn, targets, onlyRenamed }: Pick<ToldChange, "differsIn" | "targets" | "onlyRenamed">, allTargets: number): string {
  if (differsIn.length > 0) return `differs in ${differsIn.join(", ")}`;
  if (targets.length >= allTargets && !(onlyRenamed && allTargets > 0)) return "";
  return targets.length > 0 ? `${targets.join(", ")} only` : "in no target";
}

export interface Reached {
  box: string;
  label: string;
  kind: string;
  tasks: string[];
}

/**
 * What the changes are connected to along the wires, resource by resource. With `insideJob`, the
 * tasks after a changed task count too; otherwise only other resources do.
 */
export function reachOf(changes: readonly PlacedChange[], wires: readonly Wire[], target: string | null, insideJob = false): Reached[] {
  const owners = new Set(changes.map(({ owner }) => owner));
  const groups = new Map<string, Reached>();
  for (const version of ["old", "new"] as const) {
    const mine = changes.filter((change) => change.version === version);
    if (mine.length === 0) continue;
    const follow = wireFollower(wires, version, target ?? undefined);
    const starts = new Set(mine.map(({ start }) => JSON.stringify(start)));
    for (const start of starts) {
      for (const { end } of follow(JSON.parse(start) as WireEnd)) {
        const box = boxOf(end);
        if (owners.has(box) && !insideJob) continue;
        const group = groups.get(box) ?? { box, label: end.key, kind: resourceGroupWords(end.type), tasks: [] };
        if (end.part?.kind === "task" && !group.tasks.includes(end.part.task)) group.tasks.push(end.part.task);
        groups.set(box, group);
      }
    }
  }
  return [...groups.values()];
}

export interface Fold {
  list: PlacedChange[];
  boxes: string[];
}

const areAlike = (changes: readonly PlacedChange[], of: (change: PlacedChange) => unknown): boolean => new Set(changes.map((change) => JSON.stringify(of(change)))).size === 1;

const foldOf = (list: PlacedChange[]): Fold => ({ list, boxes: [...new Set(list.map(({ owner }) => owner))] });

/** One warning about several resources, which one edited variable, or one changed resource, gives all of them. */
export interface JoinedCheck extends Fold {
  /** Its own name, the same after the next save. */
  id: string;
  /** What did all of it, such as `variable catalog` or `schema raw`. */
  cause: string;
  /** The edited variables, when it was those. */
  variables: NonNullable<PlacedChange["variables"]>;
  /** Whether its words, and its old and new value, can be said once for all of them. */
  isAlike: { words: boolean; values: boolean };
  /** What the next deploy may do because of it. */
  does: DeployDoes;
  /** A change of each resource, by type. */
  kinds: { kind: string; resources: PlacedChange[] }[];
}

/**
 * What to check before a deploy: what it may delete first, then old names. A variable or a resource
 * that does the same to several others in the same targets is one warning. An edit made by hand always has its own.
 */
export function checksOf(changes: readonly PlacedChange[]): (PlacedChange | JoinedCheck)[] {
  const checks = changes.filter(({ check }) => check).sort((a, b) => Number(a.check?.tag === undefined) - Number(b.check?.tag === undefined));
  const groups = new Map<string, PlacedChange[]>();
  for (const change of checks) {
    const { check, targets, differsIn, id } = change;
    const key = JSON.stringify(!isEdited(change) && check?.does !== undefined ? [causeWords(change), check.does, targets, differsIn] : id);
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  return [...groups].flatMap(([id, list]): (PlacedChange | JoinedCheck)[] => {
    const fold = foldOf(list);
    if (fold.boxes.length < 2) return list;
    const byKind = new Map<string, Map<string, PlacedChange>>();
    for (const change of list) byKind.set(change.ownerKind, (byKind.get(change.ownerKind) ?? new Map<string, PlacedChange>()).set(change.owner, change));
    const isAlike = {
      words: areAlike(list, ({ change, form, kind, name, inside }) => [change, form, kind, name, inside]),
      values: areAlike(list, ({ before, after, hidden }) => [before, after, hidden]),
    };
    return [{ ...fold, id, cause: causeWords(list[0]!), variables: list[0]!.variables ?? [], isAlike, does: list[0]!.check!.does!, kinds: [...byKind].map(([kind, resources]) => ({ kind, resources: [...resources.values()] })) }];
  });
}

/** `Everything in them may be lost.`, or in which of them when the others hold no data, or that isn't known. */
function lostIn(kinds: JoinedCheck["kinds"]): string[] {
  const losing = kinds.flatMap(({ kind, resources }) => {
    const count = resources.filter(({ check }) => check?.losesContents).length;
    return count > 0 ? [{ kind, count, isAll: count === resources.length }] : [];
  });
  if (losing.length === 0) return [];
  if (losing.length === kinds.length && losing.every(({ isAll }) => isAll)) return ["Everything in them may be lost."];
  return [`Everything in ${listed(losing.map(({ kind, count, isAll }) => (isAll ? `the ${plural(count, kind).replace(/^\d+ /, "")}` : plural(count, kind))))} may be lost.`];
}

/** Such as `The next deploy may delete and recreate 8 schemas and 2 volumes.`, with the names when `listNames` says how to list them. */
export const joinedWords = ({ does, kinds }: JoinedCheck, listNames?: (names: readonly string[]) => string): string =>
  [DEPLOY_DOES[does].says(listed(kinds.map(({ kind, resources }) => `${plural(resources.length, kind)}${listNames ? ` (${listNames(resources.map(({ ownerKey }) => ownerKey))})` : ""}`))), ...lostIn(kinds)].join(" ");

/**
 * The edits to list resource by resource, below what to check first: the same one in three or more
 * resources as one row, the rest one by one. What only came with a variable has the variable's own
 * row, and what only follows another resource is always among what to check first.
 */
export function foldAlike(changes: readonly PlacedChange[]): { folds: Fold[]; rest: PlacedChange[] } {
  const listed = changes.filter((change) => !change.check && isEdited(change));
  const groups = new Map<string, PlacedChange[]>();
  for (const change of listed) {
    // A whole resource is always a row of its own. Of values that are hidden it isn't known whether they are the same.
    const alike = change.whole || change.hidden ? [change.id] : [change.variables?.map(({ name }) => name), change.change, change.form, change.kind, change.name, change.inside, change.before, change.after, change.files, change.targets, change.ownerKind, change.whereKind];
    groups.set(JSON.stringify(alike), [...(groups.get(JSON.stringify(alike)) ?? []), change]);
  }
  const folds = [...groups.values()].map(foldOf).filter(({ boxes }) => boxes.length >= 3);
  const folded = new Set(folds.flatMap(({ list }) => list.map(({ id }) => id)));
  return { folds, rest: listed.filter(({ id }) => !folded.has(id)) };
}

/** Where in its resources one edit is, such as `task load`, or `4 tasks` when they go by other names. Empty for the resources' own settings. */
export function foldWhere({ list }: Fold, nameWords: (name: string) => string = (name) => name): string {
  const { where, whereKind } = list[0]!;
  if (list.every((change) => change.where === where)) return where && `${whereKind} ${nameWords(where)}`;
  return plural(new Set(list.map((change) => JSON.stringify([change.owner, change.where]))).size, whereKind);
}

export interface ChangedFile {
  file: string;
  /** How many changes to settings and variables it has. */
  count: number;
  /** Only for a file that is new or gone. */
  change?: NewOrGoneFile["change"];
}

/** Each file the changed settings name that changed itself, once, with what happened to it. */
export function filesNamed(changes: readonly PlacedChange[]): FileOfDiff[] {
  return [...new Map(changes.flatMap(({ files = [] }) => files.map((changed) => [changed.file, changed] as const))).values()].sort((a, b) => a.file.localeCompare(b.file));
}

/** Files that are new or gone together with the setting that names them: no change of their own, and still worth a look. */
export function filesWithSetting(diff: ComparedDiff): FileOfDiff[] {
  const told = new Set([...diff.changes, ...diff.preview.changes].flatMap(({ content }) => content?.files ?? []));
  return diff.files.filter(({ file }) => !told.has(file));
}

/** Each bundle file that was edited, once, with the most changed one first: those of the settings, and those of the variables they use. */
export function changedFiles(changes: readonly PlacedChange[], settings: readonly PlacedSetting[] = [], bundleFiles: readonly NewOrGoneFile[] = []): ChangedFile[] {
  const newOrGone = new Map(bundleFiles.map(({ file, change }) => [file, { change }]));
  const edits = new Map<string, Set<string>>();
  const add = (location: DiffLocation | undefined, edit: string) => {
    if (location) edits.set(location.file, (edits.get(location.file) ?? new Set()).add(edit));
  };
  for (const [index, change] of ([...changes, ...settings] as (ToldChange & { variable?: string })[]).entries()) {
    const { location, variables, variable: own } = change;
    if (isEdited(change)) add(location, own === undefined ? `setting ${index}` : `variable ${own}`);
    for (const variable of variables ?? []) add(variable.location, `variable ${variable.name}`);
  }
  return [...edits].map(([file, { size }]) => ({ file, count: size, ...newOrGone.get(file) })).sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
}

export interface ResourceLine {
  owner: string;
  kind: string;
  words: string;
  /** Its first change, with the resource's own box to open. */
  first: PlacedChange;
}

/** Each resource on one line, the most changed one first: how many changes, or what the only one is. */
export function resourceLines(changes: readonly PlacedChange[]): ResourceLine[] {
  const byOwner = new Map<string, PlacedChange[]>();
  for (const change of changes) byOwner.set(change.owner, [...(byOwner.get(change.owner) ?? []), change]);
  return [...byOwner]
    .sort(([, a], [, b]) => countEdits(b) - countEdits(a))
    .map(([owner, list]) => {
      const first = list[0]!;
      return { owner, kind: first.ownerKind, words: list.length > 1 ? plural(countEdits(list), "change") : shortWords(first), first: { ...first, box: owner } };
    });
}

/** The only change of a resource, next to its name. */
function shortWords(change: PlacedChange): string {
  if (change.whole && change.taskId === undefined) return change.change;
  const { lead, name, holdsValue, tail } = sentenceOf(change);
  if (change.form === "files") return `${name} ${tail}`;
  if (holdsValue) return [lead, change.before ?? change.after, tail].filter(Boolean).join(" ");
  return change.form === "setting" ? name : `${lead} ${name}`;
}

/** Such as `variables catalog and region`, or `bundle name`. */
export function variableWords(variables: readonly { name: string }[]): string {
  const names = variables.flatMap(({ name }) => (name === BUNDLE_NAME ? [] : [name]));
  return [...(names.length > 0 ? [`variable${names.length === 1 ? "" : "s"} ${names.join(" and ")}`] : []), ...(names.length < variables.length ? ["bundle name"] : [])].join(" and ");
}

/** Text on one line: a second one would leave its bullet in Markdown, and could even start a heading. */
export const onOneLine = (text: string): string => text.replace(/\s*[\r\n\u2028\u2029]\s*/g, " ");
/** A space beside the `~~` would keep it from striking the text through. */
const valueOnOneLine = (text: string | undefined): string => (text === undefined ? "" : onOneLine(text).trim() || JSON.stringify(text));

/** What is done to every name and value of a bundle before it goes into Markdown. */
export type CleanText = (text: string) => string;
const asItIs: CleanText = (text) => text;

/** A change on one line of plain Markdown. */
export function changeAsText(change: ToldChange, allTargets: number, clean: CleanText = asItIs): string {
  const { lead, name, holdsValue, tail } = sentenceOf(change);
  const { before, after } = change;
  const value = change.hidden
    ? clean("****")
    : [before === undefined ? "" : `~~${clean(valueOnOneLine(before))}~~`, after === undefined ? "" : clean(valueOnOneLine(after))].filter(Boolean).join(" → ");
  // A new variable can have no value of its own: each target gives it one.
  const sentence = holdsValue ? [clean(lead), value, clean(tail)].filter(Boolean).join(" ") : `${[lead, name, tail].filter(Boolean).map(clean).join(" ")}${value === "" ? "" : `: ${value}`}`;
  const only = onlyWords(change, allTargets);
  const lines = linesOf(change.files ?? []);
  const names = change.files && change.inside !== "" ? `: ${clean(change.files.map(({ file }) => file).join(", "))}` : "";
  return `${sentence}${lines ? `, ${lineWords(lines)}` : ""}${names}${only ? ` (${clean(only)})` : ""}`;
}
