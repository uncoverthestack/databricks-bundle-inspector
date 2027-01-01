/**
 * Changes as lines of Markdown, for the text the Bundle Changes tab copies and for the report
 * (#104), so both say the same. Text from a bundle is shown as the text it is: never a link, HTML,
 * a mention or a part of the page's own structure.
 */
import { escapeMarkdown, markdownCode } from "../../markdownText.js";
import { withVisibleDirectionControls } from "../../visibleText.js";
import type { ParsedBundleConfig } from "../../graph/bundleGraph.js";
import { resourceGroupWords } from "../../../shared/resourceGroupWords.js";
import type { DiffLocation } from "../bundleDiff.js";
import { causeWords, changeAsText, checksOf, countEdits, foldWhere, isEdited, joinedWords, lineWords, onOneLine, onlyWords, type DeployCheck, type Fold, type MoreInTarget, type PlacedChange } from "./bundleChanges.js";
import { settingAsText, type PlacedSetting } from "./bundleSettings.js";
import { listed, plural } from "./changeWords.js";
import type { NotComparedNote } from "./compareWords.js";

/** GitHub refuses a comment over 65,536 characters. The run's summary page takes more, so one limit fits both. */
export const LONGEST_TEXT = 65_000;
const LONGEST_VALUE = 200;
const LONGEST_SENTENCE = 2_000;
const MOST_NAMES = 10;

export const cut = (text: string, longest = LONGEST_VALUE): string => (text.length > longest ? `${Array.from(text).slice(0, longest).join("")}…` : text);

/**
 * Text of the bundle as it is. An underscore between two letters or digits is never emphasis, so
 * it keeps no backslash: `clean_orders` also reads well where Markdown isn't shown formatted.
 */
const asText = (text: string): string => escapeMarkdown(onOneLine(text)).replace(/(?<=[\p{L}\p{N}])(?:\\_)+(?=[\p{L}\p{N}])/gu, (found) => found.replaceAll("\\", ""));
/** A name or a value. */
export const clean = (text: string): string => asText(cut(onOneLine(text)));
/** A sentence with names in it: cut off, it could lose what to do. */
export const cleanSentence = (text: string): string => asText(cut(onOneLine(text), LONGEST_SENTENCE));

/** `a, b, c, d, e, f, g, h, i, j and 12 more` */
export function someOf(names: readonly string[]): string {
  return listed(names.length > MOST_NAMES + 1 ? [...names.slice(0, MOST_NAMES), `${names.length - MOST_NAMES} more`] : names);
}

/** The first of a list, with the others counted. */
export function rows(lines: readonly string[], most: number): string[] {
  return lines.length <= most ? [...lines] : [...lines.slice(0, most), `- and ${lines.length - most} more`];
}

export function part(title: string, lines: readonly string[], most: number): string[] {
  return lines.length === 0 ? [] : ["", `**${title}**`, "", ...rows(lines, most)];
}

const code = (text: string, tableCell = false): string => markdownCode(withVisibleDirectionControls(onOneLine(text)), { tableCell });
/** Where a line of either version is, or was. */
const lineOf = ({ version, file, line }: DiffLocation, tableCell = false): string => `${version === "old" ? "was at " : ""}${code(`${file}:${line}`, tableCell)}`;
const writtenAt = ({ location }: { location?: DiffLocation }, tableCell = false): string => (location ? ` (${lineOf(location, tableCell)})` : "");

function withoutLine<Item extends { location?: DiffLocation }>(item: Item): Omit<Item, "location"> {
  const { location: _location, ...rest } = item;
  return rest;
}
/** The same change without where it is written, which can differ between tasks, resources and targets that have it. */
function withoutLines(change: PlacedChange): PlacedChange {
  return { ...withoutLine(change), ...(change.check ? { check: { ...change.check, places: change.check.places.map(withoutLine) } } : {}) };
}

/** The settings of something new or gone aren't listed, so nor is that some of them differ in a target. */
const asTold = (change: PlacedChange): PlacedChange => (change.form === "whole" ? { ...change, targets: [...change.targets, ...change.differsIn], differsIn: [] } : change);

/** How many tasks of the job run on a cluster that changed: its box is all the graph has of it. */
function clusterUse({ whereKind, where, ownerKey }: PlacedChange, now: ParsedBundleConfig): string {
  if (whereKind !== "cluster") return "";
  const jobs = now.resources?.jobs as Record<string, { tasks?: ({ job_cluster_key?: unknown } | null)[] | null } | null> | undefined;
  const job = jobs && Object.hasOwn(jobs, ownerKey) ? jobs[ownerKey] : undefined;
  const count = (job?.tasks ?? []).filter((task) => task?.job_cluster_key === where).length;
  return count > 0 ? `, used by ${plural(count, "task")}` : "";
}

interface Telling {
  allTargets: number;
  /** The bundle as it is now, for how many tasks use a cluster that changed. */
  now?: ParsedBundleConfig;
  tableCell?: boolean;
}

/** What changed, without the resource it is in. */
export function changeLine(change: PlacedChange, { allTargets, now, tableCell }: Telling): string {
  const from = isEdited(change) ? "" : `, from ${clean(causeWords(change))}`;
  return `${changeAsText(asTold(change), allTargets, clean)}${from}${now ? clusterUse(change, now) : ""}${writtenAt(change, tableCell)}${noteOf(change)}`;
}
/** Such as that a deploy may not upload the file. */
const noteOf = ({ note }: PlacedChange): string => (note ? `. ${cleanSentence(note)}` : "");

export const isWholeResource = ({ whole, taskId }: PlacedChange): boolean => whole && taskId === undefined;

function withOwner(change: PlacedChange, telling: Telling): string {
  const { ownerKind, ownerKey, where, whereKind } = change;
  const owner = isWholeResource(change) ? "" : `${ownerKind} ${clean(ownerKey)}${where ? `, ${whereKind} ${clean(where)}` : ""}: `;
  return `${owner}${changeLine(change, telling)}`;
}

/** What happened to a whole resource, to stand beside its name. */
export function wholeWords(change: PlacedChange, { allTargets, tableCell }: Telling): string {
  const only = onlyWords(asTold(change), allTargets);
  return `${change.change}${only ? ` (${clean(only)})` : ""}${writtenAt(change, tableCell)}${noteOf(change)}`;
}

/** The changes of one resource, with the same change in three or more tasks on one line. */
export function linesOfResource(changes: readonly PlacedChange[], telling: Telling): string[] {
  const groups = new Map<string, PlacedChange[]>();
  for (const change of changes) {
    const text = changeLine(withoutLines(change), telling);
    const key = change.whereKind === "task" ? text : JSON.stringify([change.id]);
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  return [...groups].flatMap(([text, list]) => {
    if (list.length < 3) return list.map((change) => `${change.where ? `${change.whereKind} ${clean(change.where)}: ` : ""}${changeLine(change, telling)}`);
    return [`${plural(list.length, "task")} (${someOf(list.map(({ where }) => clean(where)))}): ${text}`];
  });
}

/** The changes of one resource below its name, or beside it when there is only one. */
export function resourceBullet(changes: readonly PlacedChange[], telling: Telling): string[] {
  const first = changes[0]!;
  const name = `**${first.ownerKind} ${clean(first.ownerKey)}**`;
  if (isWholeResource(first)) return [`- ${name} ${wholeWords(first, telling)}`];
  const lines = linesOfResource(changes, telling);
  return lines.length === 1 ? [`- ${name}: ${lines[0]!}`] : [`- ${name}`, ...lines.map((line) => `  - ${line}`)];
}

/** One edit that shows in many resources. Each has it on a line of its own, so no line is said. */
export function foldLine(fold: Fold, allTargets: number): string {
  const { list } = fold;
  const owners = [...new Set(list.map(({ ownerKey }) => ownerKey))];
  const where = foldWhere(fold, clean);
  return `- ${plural(owners.length, list[0]!.ownerKind)} (${someOf(owners.map(clean))})${where && `, ${where}`}: ${changeLine(withoutLines(list[0]!), { allTargets })}`;
}

export function settingLine(setting: PlacedSetting, allTargets: number): string {
  return `- ${settingAsText(setting, allTargets, clean, writtenAt(setting))}`;
}

type Places = DeployCheck["places"];
const boxesAt = (places: Places): number => new Set(places.map(({ box }) => box)).size;

/** The resources behind some places, each with its lines. */
function resourcesAt(places: Places): string {
  const byBox = new Map<string, Places>();
  for (const place of places) byBox.set(place.box, [...(byBox.get(place.box) ?? []), place]);
  return someOf([...byBox.values()].map((list) => {
    const { box, label } = list[0]!;
    const at = [...new Set(list.flatMap(({ location }) => (location ? [lineOf(location)] : [])))];
    return `${resourceGroupWords(box.split(".")[1]!)} ${clean(label)}${at.length > 0 ? ` (${someOf(at)})` : ""}`;
  }));
}

/** Every place that still has the old name, with the line to write there when that is known: another setting needs another line. */
function oldNameLines(places: Places): string[] {
  if (places.length === 0) return [];
  const byFix = new Map<string, Places>();
  for (const place of places) if (place.code !== undefined) byFix.set(place.code, [...(byFix.get(place.code) ?? []), place]);
  const unknown = places.filter((place) => place.code === undefined);
  const fixOf = (fix: string) => code(cut(fix, LONGEST_SENTENCE));
  const use = boxesAt(places) === 1 ? "still uses the old name" : "still use the old name";
  const fixes = [...byFix];
  if (fixes.length === 0) return [`${resourcesAt(places)} ${use}.`];
  if (fixes.length === 1 && unknown.length === 0) return [`${resourcesAt(places)} ${use}. To follow the rename, write: ${fixOf(fixes[0]![0])}`];
  return [
    `${plural(boxesAt(places), "resource")} ${use}. To follow the rename, write:`,
    ...fixes.map(([fix, list]) => `  - ${fixOf(fix)} in ${resourcesAt(list)}`),
    ...(unknown.length > 0 ? [`  - Also has the old name: ${resourcesAt(unknown)}`] : []),
  ];
}

/** The warnings, first of all: what a deploy may delete, and what still has an old name. */
export function checkLines(changes: readonly PlacedChange[], telling: Telling): string[] {
  return checksOf(changes).map((check) => {
    if ("kinds" in check) {
      const first = withoutLines(check.list[0]!);
      const only = onlyWords(first, telling.allTargets);
      const words = check.isAlike.words && check.isAlike.values ? changeAsText(first, telling.allTargets, clean) : `changed${only ? ` (${clean(only)})` : ""}`;
      return `- ${clean(check.cause)}: ${words}. ${joinedWords(check, (names) => someOf(names.map(clean)))}`;
    }
    const { warns, places } = check.check!;
    const [first = "", ...others] = oldNameLines(places);
    // A note ends with a full stop of its own.
    const change = `${withOwner(check, telling)}${check.note ? "" : "."}`;
    return [`- ${[change, cleanSentence(warns), first].filter(Boolean).join(" ")}`, ...others].join("\n");
  });
}

/** Whether the row of a variable already says it: what only came with one isn't listed again. */
function hasVariableRow({ onlyVariables, variables = [] }: PlacedChange, settings: readonly PlacedSetting[]): boolean {
  return onlyVariables === true && variables.length > 0 && variables.every(({ name }) => settings.some((setting) => setting.variable === name || (setting.kind === "variable" && setting.name === name)));
}

/** What to list resource by resource: all but the warnings and what a variable's own row says. */
export function toList(changes: readonly PlacedChange[], settings: readonly PlacedSetting[]): PlacedChange[] {
  return changes.filter((change) => !change.check && (isEdited(change) || !hasVariableRow(change, settings)));
}

/** When to look at a warning. What another branch has isn't the user's own to deploy yet. */
export const beforeDeploy = (isAhead: boolean): string => (isAhead ? "before this is deployed" : "before you deploy");

/** Such as `2 more changes in this job`. One that only follows a change said elsewhere is no edit, but may still need a look. */
export function moreWords({ changes, settings }: Omit<MoreInTarget, "target">, where = "", isAhead = false): string {
  const edits = countEdits(changes, settings);
  const checks = checksOf(changes).length;
  return edits === 0 && checks > 0 ? `${checks} to check${where} ${beforeDeploy(isAhead)}` : `${plural(edits || changes.length + settings.length, "more change")}${where}`;
}

/** Changes only some targets have. Targets with the same ones are said together. */
export function targetParts(more: readonly MoreInTarget[], most: number, isAhead = false): string[] {
  const linesOf = ({ changes, settings }: Omit<MoreInTarget, "target">): string[] => [
    ...checkLines(changes, { allTargets: 0 }),
    ...settings.map((setting) => settingLine(setting, 0)),
    ...toList(changes, settings).map((change) => `- ${withOwner(change, { allTargets: 0 })}`),
  ];
  const groups = new Map<string, { targets: string[]; words: string; lines: string[]; bare: string[] }>();
  for (const { target, changes: inTarget, settings: settingsInTarget } of more) {
    // `prod only` goes without saying below the name of the target.
    const changes = inTarget.map((change) => ({ ...change, targets: [], differsIn: [] }));
    const settings = settingsInTarget.map((setting) => ({ ...setting, targets: [], differsIn: [] }));
    const lines = linesOf({ changes, settings });
    const bare = linesOf({ changes: changes.map(withoutLines), settings: settings.map((setting): PlacedSetting => withoutLine(setting)) });
    const key = bare.join("\n");
    const group = groups.get(key);
    if (!group) groups.set(key, { targets: [target], words: moreWords({ changes, settings }, "", isAhead), lines, bare });
    // Each target can have it on a line of its own.
    else groups.set(key, { ...group, targets: [...group.targets, target], lines: group.lines.join("\n") === lines.join("\n") ? lines : bare });
  }
  return [...groups.values()].flatMap(({ targets, words, lines }) => part(`${targets.length === 1 ? "Target" : "Targets"} ${listed(targets.map(clean))}: ${words}`, lines, most));
}

type NoteFile = NotComparedNote["files"][number];
/** Up to this many, files read well inside a sentence. */
const FEW_FILES = 5;

/** The files below the name of their folder, which is empty for the bundle folder itself. Both by name. */
function byFolder(files: readonly NoteFile[]): [string, NoteFile[]][] {
  const folders = new Map<string, NoteFile[]>();
  for (const file of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const folder = file.name.slice(0, Math.max(0, file.name.lastIndexOf("/")));
    const list = folders.get(folder);
    if (list) list.push(file);
    else folders.set(folder, [file]);
  }
  return [...folders].sort(([a], [b]) => (a < b ? -1 : 1));
}

/** Such as `(new)`, to stand behind the name of a file. */
const fileNote = ({ change, lines }: NoteFile): string => (change === "added" ? " (new)" : lines ? ` (${lineWords(lines)})` : "");

/** Such as `41 in tests, 20 in src and 4 more folders`, with the most files first. */
function folderCounts(files: readonly NoteFile[]): string {
  const folders = byFolder(files).sort(([, a], [, b]) => b.length - a.length);
  const shown = folders.length > MOST_NAMES + 1 ? folders.slice(0, MOST_NAMES) : folders;
  const names = shown.map(([folder, list]) => `${list.length} in ${folder === "" ? "the bundle folder" : clean(folder)}`);
  return listed([...names, ...(shown.length < folders.length ? [`${folders.length - shown.length} more folders`] : [])]);
}

/**
 * Every file on a line of its own, folded away. The names are code: at the start of a line,
 * `1. load.py` would be a list and `# load.py` a title.
 */
function foldedFiles(files: readonly NoteFile[]): string[] {
  const folders = byFolder(files);
  return [
    `  <details><summary>Show the ${files.length} files, in ${plural(folders.length, "folder")}</summary>`,
    "",
    ...folders.flatMap(([folder, list]) => {
      const counts = (["added", "changed", "removed"] as const).flatMap((kind) => {
        const count = list.filter(({ change = "changed" }) => change === kind).length;
        return count > 0 ? [`${count} ${kind === "added" ? "new" : kind}`] : [];
      });
      return [
        `  - ${folder === "" ? "Bundle folder" : code(cut(folder))}: ${counts.join(", ")}`,
        ...list.map((file) => {
          const name = code(cut(file.name.slice(folder === "" ? 0 : folder.length + 1)));
          return `    - ${file.change === "removed" ? `~~${name}~~` : name}${fileNote(file)}`;
        }),
      ];
    }),
    "",
    "  </details>",
  ];
}

/** What wasn't compared, with the files to look at. More than a few are counted by folder, or listed in a fold. */
export function noteLines(notes: readonly NotComparedNote[], longLists: "counted" | "folded"): string[] {
  return notes.map(({ text, files, location }) => {
    const at = writtenAt(location ? { location } : {});
    if (files.length > FEW_FILES && longLists === "folded") return [`- ${cleanSentence(text.replace(/:$/, "."))}${at}`, ...foldedFiles(files)].join("\n");
    const names = files.length > FEW_FILES ? folderCounts(files) : files.map((file) => `${file.change === "removed" ? `~~${clean(file.name)}~~` : clean(file.name)}${fileNote(file)}`).join(", ");
    return `- ${cleanSentence(text)}${at}${names ? ` ${names}` : ""}`;
  });
}

export const lengthOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + line.length + 1, 0);

/** Whole lines, from the end, until the rest fits. */
export function cutToFit(lines: readonly string[], room: number): { lines: string[]; isCut: boolean } {
  const kept = [...lines];
  let length = lengthOf(kept);
  while (kept.length > 0 && length > room) length -= kept.pop()!.length + 1;
  return { lines: kept, isCut: kept.length < lines.length };
}
