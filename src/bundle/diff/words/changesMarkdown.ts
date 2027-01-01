/**
 * The change report (#104): what a branch changes in each bundle, as Markdown for a pull request.
 * The command line writes it for every bundle, and the Bundle Changes tab copies it for its own.
 */
import type { ComparedDiff } from "../../../shared/changesMessages.js";
import type { ParsedBundleConfig } from "../../graph/bundleGraph.js";
import { escapeMarkdown, markdownCode, withoutAutolinks, withoutFormulas, withoutIssueReferences, withoutMentions } from "../../markdownText.js";
import { withVisibleDirectionControls } from "../../visibleText.js";
import { countEdits, foldAlike, inRenamedTargets, isEdited, moreIn, onOneLine, placeChanges, scopeOf, type PlacedChange } from "./bundleChanges.js";
import { placeSettings } from "./bundleSettings.js";
import { beforeDeploy, checkLines, clean, cleanSentence, cut, cutToFit, foldLine, isWholeResource, lengthOf, linesOfResource, LONGEST_TEXT, noteLines, part, rows, settingLine, someOf, targetParts, wholeWords } from "./changeLines.js";
import { jobGraph } from "./changesGraph.js";
import { plural } from "./changeWords.js";
import { noChangesWords, notComparedNotes } from "./compareWords.js";

interface ReportedBundle {
  /** Its folder, from where the command ran. */
  path: string;
  name?: string;
}

export type BundleChanges = ReportedBundle &
  (
    | {
        diff: ComparedDiff;
        /** Such as `main`. Not known when the start is a commit. */
        comparedWith?: string;
        /** The branch the changes are on, when it isn't the one checked out. */
        onBranch?: string;
        /** Both versions, without the value of any secret. */
        versions: { old: ParsedBundleConfig; now: ParsedBundleConfig };
        /** Said when a newer comparison failed, and this is the one before it. */
        outdated?: string;
      }
    /** Why there is no comparison, in sentences. */
    | { notCompared: string[] }
  );

export interface ChangesReport {
  version: string;
  databricksCli?: string;
  bundles: BundleChanges[];
}

/** Boxes in all the graphs of a report together: past this a graph is slow to draw and hard to read. */
export const MOST_BOXES = 30;
/** Rows of one list. The rest are counted. */
const MOST_ROWS = 40;
/** With no more than this to read, nothing is folded away. */
const FEW_LINES = 12;

/** For the line of a folded part, where GitHub reads HTML and no Markdown. */
const cleanHtml = (text: string): string =>
  withoutFormulas(withoutIssueReferences(withoutAutolinks(withoutMentions(withVisibleDirectionControls(cut(onOneLine(text))).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")))));

interface Block {
  /** What it is about, for when it doesn't fit. */
  lines: string[];
}

interface BundleText {
  head: string[];
  /** One for each resource with more to say than its row. When the report gets too long they go after the long lists of files. */
  details: Block[];
  foot: string[];
  /** The foot with every file in it, for when there is room. */
  longFoot?: string[];
}

const titleOf = ({ path, name }: ReportedBundle): string => `## Bundle changes: ${path === "." && name ? clean(name) : `${markdownCode(path, { tableCell: false })}${name ? ` (${clean(name)})` : ""}`}`;

function countResources(config: ParsedBundleConfig): number {
  return Object.values(config.resources ?? {}).reduce<number>((count, group) => count + Object.keys((group as object | null) ?? {}).length, 0);
}

type ComparedBundle = Extract<BundleChanges, { diff: ComparedDiff }>;

/** What a bundle was compared with: `main` and the commit, or only the commit. */
const startOf = ({ diff, comparedWith }: ComparedBundle): string => {
  const commit = diff.base.commit.slice(0, 7);
  return comparedWith !== undefined ? `${markdownCode(comparedWith, { tableCell: false })} (${commit})` : `commit ${commit}`;
};

/** Such as `Compared with main (1234567)`. */
const comparedWords = (bundle: ComparedBundle): string => `${bundle.onBranch !== undefined ? `Changes on ${markdownCode(bundle.onBranch, { tableCell: false })}, compared with` : "Compared with"} ${startOf(bundle)}`;

/** What wasn't compared, with every file in it or with the files counted by folder. */
const notComparedPart = ({ notAnalyzed }: ComparedDiff, longLists: "counted" | "folded"): string[] => part("Not compared", noteLines(notComparedNotes(notAnalyzed), longLists), MOST_ROWS);

/** In one line with others. */
const shortName = ({ path, name }: ReportedBundle): string => markdownCode(path === "." && name ? name : path, { tableCell: false });

/** Bundles without changes that have the same to say of what wasn't compared, such as after an edit to code they share: it is said once. */
function unchangedText(bundles: readonly ComparedBundle[]): BundleText {
  const bundle = bundles[0]!;
  return {
    head: [
      bundles.length === 1 ? titleOf(bundle) : `## Bundle changes: ${someOf(bundles.map(shortName))}`,
      "",
      `${comparedWords(bundle)}: ${noChangesWords(bundle.diff.notAnalyzed, false)}.`,
    ],
    details: [],
    foot: notComparedPart(bundle.diff, "counted"),
    longFoot: notComparedPart(bundle.diff, "folded"),
  };
}

function bundleText(bundle: ComparedBundle, room: { boxes: number }): BundleText {
  const { diff, versions, onBranch, outdated } = bundle;
  const isAhead = onBranch !== undefined;
  const always = () => true;
  const allTargets = diff.targets.length;
  const telling = { allTargets, now: versions.now };
  const at = (target: string | null, among = diff) => ({ changes: placeChanges(scopeOf(among, target), always, versions.now), settings: placeSettings(among, target, always) });
  const here = at(null);
  const { changes, settings } = here;
  const renamed = inRenamedTargets(diff);
  const more = moreIn(here, [diff, ...(renamed ? [renamed] : [])].flatMap((among) => among.targets.map((target) => ({ target, ...at(target, among) }))));
  const { folds } = foldAlike(changes);
  const folded = new Set(folds.flatMap(({ list }) => list.map(({ id }) => id)));

  const byOwner = new Map<string, PlacedChange[]>();
  for (const change of changes) if (isEdited(change) && !folded.has(change.id)) byOwner.set(change.owner, [...(byOwner.get(change.owner) ?? []), change]);
  const resources = [...byOwner.values()].map((list) => ({ list, first: list[0]!, lines: linesOfResource(list, telling) }));
  const kinds = [...new Set(resources.map(({ first }) => first.ownerKind))];
  // By type, and the most changed one of each type first.
  resources.sort((a, b) => kinds.indexOf(a.first.ownerKind) - kinds.indexOf(b.first.ownerKind) || countEdits(b.list) - countEdits(a.list));
  const isShort = resources.reduce((count, { lines }) => count + lines.length, 0) <= FEW_LINES;

  const details = resources.flatMap(({ list, first, lines }): Block[] => {
    let graph: string[] = [];
    if (first.owner.startsWith("resources.jobs.")) {
      const drawn = jobGraph(list, first.ownerKey, versions);
      if (drawn && drawn.size <= room.boxes) {
        room.boxes -= drawn.size;
        graph = [drawn.text];
      } else if (drawn && lines.length > 1) {
        graph = [`No graph here: with its ${plural(drawn.size, "task")}, the graphs of this report would have more than ${MOST_BOXES}.`];
      }
    }
    if (lines.length < 2 && graph.length === 0) return [];
    const bullets = lines.length > 1 ? rows(lines.map((line) => `- ${line}`), MOST_ROWS) : [];
    return [{ lines: ["", `<details${isShort ? " open" : ""}><summary><b>${cleanHtml(`${first.ownerKind} ${first.ownerKey}`)}</b>: ${plural(countEdits(list), "change")}</summary>`, "", ...graph, ...(graph.length > 0 && bullets.length > 0 ? [""] : []), ...bullets, "", "</details>"] }];
  });

  const touched = new Set(changes.map(({ owner }) => owner)).size;
  const gone = changes.filter((change) => isWholeResource(change) && change.change === "removed").length;
  const others = countResources(versions.now) - (touched - gone);
  const said = changes.length + settings.length === 0 ? `${noChangesWords(diff.notAnalyzed, more.length > 0)}.` : `**${plural(countEdits(changes, settings) || changes.length, "change")}**${touched > 0 ? ` in ${plural(touched, "resource")}` : ""}.${others > 0 ? ` No changes found in ${touched > 0 ? plural(others, "other resource") : plural(others, "resource")}.` : ""}`;
  // A cell can't hold a line as it is in a list: a `|` in a file name would end it.
  const table = resources.map(({ list, first, lines }) => {
    const inCell = { ...telling, tableCell: true };
    const words = isWholeResource(first) ? wholeWords(first, inCell) : lines.length === 1 ? linesOfResource(list, inCell)[0]! : plural(countEdits(list), "change");
    return `| ${first.ownerKind} ${clean(first.ownerKey)} | ${words} |`;
  });

  const foot = (longLists: "counted" | "folded") => [...targetParts(more, MOST_ROWS, isAhead), ...notComparedPart(diff, longLists)];
  return {
    head: [
      titleOf(bundle),
      "",
      ...(outdated !== undefined ? [cleanSentence(outdated), ""] : []),
      `${comparedWords(bundle)}: ${said}`,
      ...part(`Check ${beforeDeploy(isAhead)}`, checkLines(changes, telling), MOST_ROWS),
      ...part("Bundle settings", settings.map((setting) => settingLine(setting, allTargets)), MOST_ROWS),
      ...part("The same change in several resources", folds.map((fold) => foldLine(fold, allTargets)), MOST_ROWS),
      ...(table.length > 0 ? ["", "| Resource | Changes |", "| --- | --- |", ...table.slice(0, MOST_ROWS), ...(table.length > MOST_ROWS ? [`| and ${table.length - MOST_ROWS} more | |`] : [])] : []),
    ],
    details,
    foot: foot("counted"),
    longFoot: foot("folded"),
  };
}

/** The whole report. Too long for a comment, long lists of files are counted by folder first. Then the parts for single resources go, and that is said. */
export function changesMarkdown({ version, databricksCli, bundles }: ChangesReport): string {
  const room = { boxes: MOST_BOXES };
  const isUnchanged = (bundle: BundleChanges): bundle is ComparedBundle => "diff" in bundle && bundle.outdated === undefined && [bundle.diff, bundle.diff.preview].every(({ changes, settings }) => changes.length + settings.length === 0);
  const unchanged = bundles.filter(isUnchanged);
  const [quiet, noted] = [unchanged.filter(({ diff }) => diff.notAnalyzed.length === 0), unchanged.filter(({ diff }) => diff.notAnalyzed.length > 0)];
  // One line for all of them: bundles of one repository are compared with the same commit.
  const quietByStart = Map.groupBy(quiet, startOf);
  const notedAlike = Map.groupBy(noted, (bundle) => JSON.stringify([comparedWords(bundle), notComparedNotes(bundle.diff.notAnalyzed)]));
  // What there is to check before a deploy comes before what nobody changed.
  const texts = [
    ...bundles.filter((bundle) => !isUnchanged(bundle)).map((bundle): BundleText => ("diff" in bundle ? bundleText(bundle, room) : { head: [titleOf(bundle), "", ...bundle.notCompared.map(cleanSentence)], details: [], foot: [] })),
    ...[...notedAlike.values()].map(unchangedText),
  ];
  const end = [
    ...(texts.length === 0 ? ["## Bundle changes", ""] : [""]),
    ...[...quietByStart].flatMap(([start, same]) => [`No settings changed in ${someOf(same.map(shortName))}, compared with ${start}.`, ""]),
    `<sub>Values are shown with no target applied, except below a target's name. Databricks Bundle Inspector ${escapeMarkdown(version)}${databricksCli ? `, Databricks CLI ${escapeMarkdown(databricksCli)}` : ""}.</sub>`,
  ];
  const NOTE = 200;
  let left = LONGEST_TEXT - NOTE - lengthOf(end) - texts.reduce((sum, { head, foot }) => sum + lengthOf(head) + lengthOf(foot) + 2, 0);
  let leftOut = 0;
  const shown = texts.map(({ details }) =>
    details.filter(({ lines: block }) => {
      const fits = lengthOf(block) <= left;
      if (fits) left -= lengthOf(block);
      else leftOut++;
      return fits;
    }),
  );
  // Only then the long lists of files: what changed in a resource says more.
  const lines = texts.flatMap(({ head, foot, longFoot = foot }, index) => {
    const extra = lengthOf(longFoot) - lengthOf(foot);
    const fits = extra <= left;
    if (fits) left -= extra;
    return [...(index > 0 ? [""] : []), ...head, ...shown[index]!.flatMap(({ lines: block }) => block), ...(fits ? longFoot : foot)];
  });
  // Dozens of bundles with long lists each: whole lines, from the end.
  const { lines: kept, isCut } = cutToFit(lines, LONGEST_TEXT - lengthOf(end) - NOTE);
  const note = isCut ? ["", "The report was too long and stops here."] : leftOut > 0 ? ["", `The details of ${plural(leftOut, "more resource")} are left out: the report would be too long for a comment.`] : [];
  return [...kept, ...note, ...end].join("\n") + "\n";
}
