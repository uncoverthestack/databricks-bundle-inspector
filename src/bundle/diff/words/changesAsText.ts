/** The changes in view as Markdown, for a pull request or a message: folded as in the tab, so one edit is one line. */
import type { ParsedBundleConfig } from "../../graph/bundleGraph.js";
import { countEdits, foldAlike, type MoreInTarget, type PlacedChange } from "./bundleChanges.js";
import type { PlacedSetting } from "./bundleSettings.js";
import { beforeDeploy, checkLines, clean, cleanSentence, cutToFit, foldLine, lengthOf, LONGEST_TEXT, noteLines, part, resourceBullet, settingLine, targetParts, toList } from "./changeLines.js";
import { KIND_WORDS, plural, type ChangeKind } from "./changeWords.js";
import type { NotComparedNote } from "./compareWords.js";

export interface ChangesInView {
  bundleName: string;
  /** The branch these changes are on, when it isn't the one checked out. */
  onBranch?: string;
  /** Such as `where your branch left main`. */
  comparedWith: string;
  /** The commit the old version is from. */
  commit: string;
  target: string | null;
  allTargets: number;
  /** The job that is open, when one is: only its changes are in view. */
  job?: string;
  /** The kind of change picked, when not all of them are in view. */
  kind: ChangeKind | "all";
  changes: readonly PlacedChange[];
  /** The changes to the bundle's own settings. */
  settings: readonly PlacedSetting[];
  more: readonly MoreInTarget[];
  notes: readonly NotComparedNote[];
  /** The bundle as it is now. */
  now: ParsedBundleConfig;
  /** Said when there are no changes. */
  noChanges: string;
  /** Said when a newer comparison failed, and this is the one before it. */
  outdated?: string;
}

export function changesAsText(view: ChangesInView): string {
  const { bundleName, onBranch, comparedWith, commit, target, allTargets, job, kind, changes, settings, more, notes, now, noChanges, outdated } = view;
  const telling = { allTargets, now };
  const { folds } = foldAlike(changes);
  const folded = new Set(folds.flatMap(({ list }) => list.map(({ id }) => id)));
  const byOwner = new Map<string, PlacedChange[]>();
  for (const change of toList(changes, settings)) if (!folded.has(change.id)) byOwner.set(change.owner, [...(byOwner.get(change.owner) ?? []), change]);

  const what = `**Changes in ${job !== undefined ? `job ${clean(job)}** of ${clean(bundleName)}` : `${clean(bundleName)}**`}${onBranch !== undefined ? ` on branch ${clean(onBranch)}` : ""}`;
  const scope = `${target === null ? "structural preview" : `target ${clean(target)}`}${kind === "all" ? "" : `, filtered to ${KIND_WORDS[kind]}`}`;
  const touched = job === undefined ? new Set(changes.map(({ owner }) => owner)).size : 0;
  const count = `: ${plural(countEdits(changes, settings) || changes.length, "change")}${touched > 0 ? ` in ${plural(touched, "resource")}` : ""}`;
  const every = Infinity;
  const head = `${what}, ${scope}${changes.length + settings.length > 0 ? count : `. ${noChanges}`}. Compared with ${clean(comparedWith)} (${commit.slice(0, 7)}).`;
  const { lines, isCut } = cutToFit(
    [
      ...(outdated !== undefined ? ["", cleanSentence(outdated)] : []),
      ...part(`Check ${beforeDeploy(onBranch !== undefined)}`, checkLines(changes, telling), every),
      ...part("Changes", [
        ...settings.map((setting) => settingLine(setting, allTargets)),
        ...folds.map((fold) => foldLine(fold, allTargets)),
        ...[...byOwner.values()].flatMap((list) => resourceBullet(list, telling)),
      ], every),
      ...targetParts(more, every, onBranch !== undefined),
      ...part("Not compared", noteLines(notes, "counted"), every),
    ],
    LONGEST_TEXT - lengthOf([head]) - 100,
  );
  return [head, ...lines, ...(isCut ? ["", "The list was too long and stops here."] : [])].join("\n");
}
