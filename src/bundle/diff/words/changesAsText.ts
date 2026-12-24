/** The changes in view as Markdown, for a pull request or a message: folded as in the tab, so one edit is one line. */
import { changeAsText, checksOf, countEdits, foldAlike, joinedWords, onlyWords, onOneLine, variableWords, type MoreInTarget, type PlacedChange } from "./bundleChanges.js";
import { settingAsText, type PlacedSetting } from "./bundleSettings.js";
import { plural } from "./changeWords.js";
import type { NotComparedNote } from "./compareWords.js";

export interface ChangesInView {
  bundleName: string;
  /** Such as `where your branch left main`. */
  comparedWith: string;
  target: string | null;
  allTargets: number;
  changes: readonly PlacedChange[];
  /** The changes to the bundle's own settings. */
  settings: readonly PlacedSetting[];
  more: readonly MoreInTarget[];
  notes: readonly NotComparedNote[];
  /** Said when there are no changes. */
  noChanges: string;
}

/** The stars a secret in a name is shown as, which Markdown would read as bold. In code they are plain text already. */
const withPlainStars = (text: string): string => text.replace(/`[^`]*`|\*{4}/g, (found) => (found === "****" ? "\\*\\*\\*\\*" : found));

export function changesAsText({ bundleName, comparedWith, target, allTargets, changes, settings, more, notes, noChanges }: ChangesInView): string {
  const { folds, rest } = foldAlike(changes);
  const folded = folds.map(({ list }) => {
    const [first] = list as [PlacedChange];
    const owners = [...new Set(list.map(({ ownerKey }) => ownerKey))];
    return `- ${plural(owners.length, first.ownerKind)} (${owners.join(", ")}): ${changeAsText(first, allTargets)}`;
  });
  const single = (change: PlacedChange): string => {
    const place = change.whole && change.taskId === undefined ? "" : `${change.ownerKind} ${change.ownerKey}${change.where ? `, ${change.whereKind} ${change.where}` : ""}: `;
    const code = change.check?.places.find((item) => item.code !== undefined)?.code;
    const from = change.onlyVariables ? `, from ${variableWords(change.variables ?? [])}` : "";
    return `- ${place}${changeAsText(change, allTargets)}${from}${change.check ? `. ${change.check.text}${code !== undefined ? ` \`${code}\`` : ""}` : ""}`;
  };
  const checks = checksOf(changes).map((check) => {
    if (!("kinds" in check)) return single(check);
    const [first] = check.list as [PlacedChange];
    const only = onlyWords(first, allTargets);
    return `- ${variableWords(check.variables)}: ${check.isAlike.words && check.isAlike.values ? changeAsText(first, allTargets) : `changed${only ? ` (${only})` : ""}`}. ${joinedWords(check, true)}`;
  });
  const notCompared = notes.map(({ text, files }) => `- ${text}${files.length > 0 ? ` ${files.map(({ name, change }) => (change === "added" ? `${name} (new)` : change === "removed" ? `~~${name}~~` : name)).join(", ")}` : ""}`);
  return [
    `**Changes in ${bundleName}**, ${target === null ? "structural preview" : `target ${target}`}, compared with ${comparedWith}:`,
    "",
    ...(changes.length + settings.length > 0 ? [...checks, ...settings.map((setting) => `- ${settingAsText(setting, allTargets)}`), ...folded, ...rest.map(single)].map(withPlainStars).map(onOneLine) : [`- ${noChanges}`]),
    ...more.map((item) => {
      const toCheck = checksOf(item.changes).length;
      return `- Target ${item.target} has ${plural(countEdits(item.changes, item.settings), "more change")}${toCheck > 0 ? `, ${toCheck} to check before you deploy` : ""}`;
    }),
    ...(notCompared.length > 0 ? ["", "Not compared:", "", ...notCompared.map(onOneLine)] : []),
  ].join("\n");
}

