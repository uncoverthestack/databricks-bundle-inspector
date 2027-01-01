/** The changes to the bundle's own settings (#1136), such as a variable or `workspace.root_path`, in words and with what uses them. */
import { BUNDLE_NAME } from "../ownNames.js";
import type { BundleSettingChange, PathPart } from "../bundleDiff.js";
import type { ComparedDiff } from "../../../shared/changesMessages.js";
import { boxOf, changeAsText, inScope, joinItems, placeOf, toldValues, toldWhere, variableWords, type CleanText, type InScope, type PlacedChange, type ToldChange } from "./bundleChanges.js";
import { plural, type SettingWords } from "./changeWords.js";

export interface PlacedSetting extends ToldChange {
  /** The variable whose value this is, or `BUNDLE_NAME`: what came with it isn't an edit of its own. */
  variable?: string;
  /** The boxes of the resources that use it. */
  usedBy: { box: string; label: string }[];
}

/** Sections whose settings are named by people, and what one of them is called. */
const NAMED: Readonly<Record<string, string>> = { variables: "variable", artifacts: "artifact", scripts: "script" };

const dotted = (path: readonly PathPart[]): string => path.map((part) => (typeof part === "string" ? part : part.value)).join(".");

function wordsOf({ path, change, listItem }: BundleSettingChange): SettingWords {
  const start = path[0] === "experimental" && path[1] === "scripts" ? 1 : 0;
  const [section, name, ...rest] = path.slice(start);
  const kind = typeof section === "string" && Object.hasOwn(NAMED, section) ? NAMED[section]! : "";
  if (kind === "" || name === undefined) return { kind: "", name: dotted(path), inside: "" };
  // The value itself goes without saying, unless the variable already was there and had none.
  const isValue = section === "variables" && rest[0] === "default" && (rest.length > 1 || change === "changed" || listItem === true);
  return { kind, name: dotted([name]), inside: dotted(isValue ? rest.slice(1) : rest) };
}

function placeSetting(change: InScope<BundleSettingChange>, movesRecord: boolean, hasBox: (id: string) => boolean): PlacedSetting {
  const { path, usedBy = [] } = change;
  const { subject, ...values } = toldValues(change);
  const words = wordsOf(change);
  const variable = path[0] === "variables" && (path.length === 2 || path[2] === "default") ? dotted(path.slice(1, 2)) : dotted(path) === BUNDLE_NAME ? BUNDLE_NAME : undefined;
  const placed: PlacedSetting = {
    ...words,
    ...values,
    ...toldWhere(change),
    ...(variable !== undefined ? { variable } : {}),
    usedBy: usedBy.map((resource) => ({ box: boxOf(resource), label: resource.key })).filter(({ box }) => hasBox(box)),
    ...(movesRecord ? { note: "A deploy may create a second copy." } : {}),
  };
  if (path[0] === "targets" && path.length === 2) return { ...placed, form: "whole", kind: "target", name: "", [change.change === "removed" ? "before" : "after"]: dotted(path.slice(1)) };
  // "Added to variable regions": the list has no name of its own to say.
  if (placed.form === "item") return { ...placed, kind: "", name: [words.kind, words.name, words.inside].filter(Boolean).join(" "), inside: "" };
  return subject ? { ...placed, ...subject, inside: "" } : placed;
}

/** What one choice in the target menu shows of them. */
export function placeSettings(diff: ComparedDiff, target: string | null, hasBox: (id: string) => boolean): PlacedSetting[] {
  // Each target has a record of its own, and can have its own folder for it. The preview has none.
  const inTargets = [...diff.settings, ...(diff.renamedTargets?.settings ?? [])];
  const moved = new Set(inTargets.flatMap((change) => (change.movesRecord ? [placeOf(change)] : [])));
  const movesRecord = (change: BundleSettingChange) => (target === null && (diff.targets.length > 0 || diff.renamedTargets) ? moved.has(placeOf(change)) : change.movesRecord === true);
  return joinItems(inScope(diff.settings, diff.preview.settings, target, diff.renamedTargets?.settings)).map((change) => placeSetting(change, movesRecord(change), hasBox));
}

/** The settings to show with one kind of change picked: the variables those changes use. */
export function settingsBehind(settings: readonly PlacedSetting[], changes: readonly PlacedChange[]): PlacedSetting[] {
  const names = new Set(changes.flatMap(({ variables = [] }) => variables.map(({ name }) => name)));
  return settings.filter(({ variable }) => variable !== undefined && names.has(variable));
}

/** A change on one line of plain Markdown. `writtenAt` says where it is. */
export function settingAsText(setting: PlacedSetting, allTargets: number, clean: CleanText = (text) => text, writtenAt = ""): string {
  const { onlyVariables, variables = [], usedBy, note } = setting;
  const from = onlyVariables ? `, from ${clean(variableWords(variables))}` : "";
  const users = usedBy.length > 0 ? `, used by ${plural(usedBy.length, "resource")}` : "";
  return `${changeAsText(setting, allTargets, clean)}${from}${users}${writtenAt}${note ? `. ${note}` : ""}`;
}
