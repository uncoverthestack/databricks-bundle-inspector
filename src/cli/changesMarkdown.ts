/**
 * The change report (#104): what a branch changes in each bundle, as Markdown for a pull request.
 * The words are those of the Bundle Changes tab. Text from a bundle is shown as the text it is:
 * never a link, HTML, a mention or a part of the page's own structure.
 */
import { escapeMarkdown, markdownCode, withoutAutolinks, withoutFormulas, withoutIssueReferences, withoutMentions } from "../bundle/markdownText.js";
import { withVisibleDirectionControls } from "../bundle/visibleText.js";
import { changeAsText, checksOf, countEdits, foldAlike, joinedWords, lineWords, moreIn, onOneLine, onlyWords, placeChanges, scopeOf, variableWords, type PlacedChange } from "../bundle/diff/words/bundleChanges.js";
import { placeSettings, settingAsText, type PlacedSetting } from "../bundle/diff/words/bundleSettings.js";
import { listed, plural } from "../bundle/diff/words/changeWords.js";
import { noChangesWords, notComparedNotes } from "../bundle/diff/words/compareWords.js";
import type { ParsedBundleConfig } from "../bundle/graph/bundleGraph.js";
import type { ComparedDiff } from "../shared/changesMessages.js";
import { jobGraph } from "./changesGraph.js";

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
        /** Both versions, without the value of any secret. */
        versions: { old: ParsedBundleConfig; now: ParsedBundleConfig };
      }
    /** Why there is no comparison, in sentences. */
    | { notCompared: string[] }
  );

export interface ChangesReport {
  version: string;
  databricksCli?: string;
  bundles: BundleChanges[];
}

/** GitHub refuses a comment over 65,536 characters. The run's summary page takes more, so one limit fits both. */
export const LONGEST_REPORT = 65_000;
/** Boxes in all the graphs of a report together: past this a graph is slow to draw and hard to read. */
export const MOST_BOXES = 30;
/** Rows of one list. The rest are counted. */
const MOST_ROWS = 40;
const MOST_NAMES = 5;
/** With no more than this to read, nothing is folded away. */
const FEW_LINES = 12;
const LONGEST_TEXT = 200;

const cut = (text: string): string => (text.length > LONGEST_TEXT ? `${Array.from(text).slice(0, LONGEST_TEXT).join("")}…` : text);
const clean = (text: string): string => escapeMarkdown(cut(onOneLine(text)));
/** For the line of a folded part, where GitHub reads HTML and no Markdown. */
const cleanHtml = (text: string): string =>
  withoutFormulas(withoutIssueReferences(withoutAutolinks(withoutMentions(withVisibleDirectionControls(cut(onOneLine(text))).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")))));

/** `a, b, c, d, e and 12 more` */
function someOf(names: readonly string[]): string {
  return listed(names.length > MOST_NAMES + 1 ? [...names.slice(0, MOST_NAMES), `${names.length - MOST_NAMES} more`] : names);
}

function rows(lines: readonly string[], most = MOST_ROWS): string[] {
  return lines.length <= most ? [...lines] : [...lines.slice(0, most), `- and ${lines.length - most} more`];
}

function part(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : ["", `**${title}**`, "", ...rows(lines)];
}

const cameFrom = ({ onlyVariables, variables = [] }: PlacedChange): string => (onlyVariables ? `, from ${clean(variableWords(variables))}` : "");

/** How many tasks of the job run on a cluster that changed: its box is all the graph has of it. */
function clusterUse({ whereKind, where, ownerKey }: PlacedChange, now: ParsedBundleConfig): string {
  if (whereKind !== "cluster") return "";
  const job = (now.resources?.jobs as Record<string, { tasks?: { job_cluster_key?: unknown }[] | null } | null> | undefined)?.[ownerKey];
  const count = (job?.tasks ?? []).filter((task) => task?.job_cluster_key === where).length;
  return count > 0 ? `, used by ${plural(count, "task")}` : "";
}

/** The changes of one resource, with the same change in three or more tasks on one line. */
function linesOfResource(changes: readonly PlacedChange[], allTargets: number, now: ParsedBundleConfig): string[] {
  const groups = new Map<string, PlacedChange[]>();
  for (const change of changes) {
    const text = `${changeAsText(change, allTargets, clean)}${cameFrom(change)}${clusterUse(change, now)}`;
    const key = change.whereKind === "task" ? text : JSON.stringify([change.id, text]);
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }
  return [...groups].flatMap(([key, list]) => {
    const text = list[0]!.whereKind === "task" ? key : (JSON.parse(key) as [number, string])[1];
    const place = ({ where, whereKind }: PlacedChange) => (where ? `${whereKind} ${clean(where)}: ` : "");
    if (list.length < 3) return list.map((change) => `${place(change)}${text}`);
    return [`${plural(list.length, "task")} (${clean(someOf(list.map(({ where }) => where)))}): ${text}`];
  });
}

/** The warnings, first of all: what a deploy may delete, and what still has an old name. */
function checkLines(changes: readonly PlacedChange[], allTargets: number): string[] {
  return checksOf(changes).map((check) => {
    if ("kinds" in check) {
      const first = check.list[0]!;
      const only = onlyWords(first, allTargets);
      const words = check.isAlike.words && check.isAlike.values ? changeAsText(first, allTargets, clean) : `changed${only ? ` (${clean(only)})` : ""}`;
      const names = check.kinds.flatMap(({ resources }) => resources.map(({ ownerKey }) => ownerKey));
      return `- ${clean(variableWords(check.variables))}: ${words}. ${joinedWords(check)} (${clean(someOf(names))})`;
    }
    const code = check.check?.places.find((place) => place.code !== undefined)?.code;
    return `- ${withOwner(check, allTargets)}. ${clean(check.check?.text ?? "")}${code !== undefined ? ` ${markdownCode(onOneLine(cut(code)), { tableCell: false })}` : ""}`;
  });
}

function withOwner(change: PlacedChange, allTargets: number): string {
  const { whole, taskId, ownerKind, ownerKey, where, whereKind } = change;
  const owner = whole && taskId === undefined ? "" : `${ownerKind} ${clean(ownerKey)}${where ? `, ${whereKind} ${clean(where)}` : ""}: `;
  return `${owner}${changeAsText(change, allTargets, clean)}${cameFrom(change)}`;
}

/** Changes only some targets have. Targets with the same ones are said together. */
function targetParts(more: ReturnType<typeof moreIn>): string[] {
  const groups = new Map<string, { targets: string[]; count: number; lines: string[] }>();
  for (const { target, changes: inTarget, settings } of more) {
    // `prod only` goes without saying below the name of the target.
    const changes = inTarget.map((change) => ({ ...change, targets: [], differsIn: [] }));
    const checks = checkLines(changes, 0);
    const edits = changes.filter(({ onlyVariables, check }) => !onlyVariables && !check);
    // What only came with a variable is in the variable's own row, when there is one.
    const isTold = checks.length + settings.length + edits.length > 0;
    const lines = [
      ...checks,
      ...settings.map((setting) => `- ${settingAsText({ ...setting, targets: [], differsIn: [] }, 0, clean)}`),
      ...(isTold ? edits : changes).map((change) => `- ${withOwner(change, 0)}`),
    ];
    const key = lines.join("\n");
    const group = groups.get(key) ?? { targets: [], count: countEdits(changes, settings), lines };
    group.targets.push(target);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(({ targets, count, lines }) => part(`${targets.length === 1 ? "Target" : "Targets"} ${clean(listed(targets))}: ${plural(count, "more change")}`, lines));
}

interface Block {
  /** What it is about, for when it doesn't fit. */
  lines: string[];
}

interface BundleText {
  head: string[];
  /** One for each resource with more to say than its row. They go first when the report gets too long. */
  details: Block[];
  foot: string[];
}

const titleOf = ({ path, name }: ReportedBundle): string => `## Bundle changes: ${path === "." && name ? clean(name) : `${markdownCode(path, { tableCell: false })}${name ? ` (${clean(name)})` : ""}`}`;

function countResources(config: ParsedBundleConfig): number {
  return Object.values(config.resources ?? {}).reduce<number>((count, group) => count + Object.keys((group as object | null) ?? {}).length, 0);
}

function bundleText(bundle: Extract<BundleChanges, { diff: ComparedDiff }>, room: { boxes: number }): BundleText {
  const { diff, versions, comparedWith } = bundle;
  const always = () => true;
  const allTargets = diff.targets.length;
  // The settings of a new task or resource aren't listed, so nor is that some of them differ in a target.
  const place = (target: string | null) => placeChanges(scopeOf(diff, target), always, versions.now).map((change) => (change.whole ? { ...change, targets: [...change.targets, ...change.differsIn], differsIn: [] } : change));
  const at = (target: string | null) => ({ changes: place(target), settings: placeSettings(diff, target, always) });
  const here = at(null);
  const { changes, settings } = here;
  const more = moreIn(here, diff.targets.map((target) => ({ target, ...at(target) })));
  const { folds } = foldAlike(changes);
  const folded = new Set(folds.flatMap(({ list }) => list.map(({ id }) => id)));

  const byOwner = new Map<string, PlacedChange[]>();
  for (const change of changes) if (!change.onlyVariables && !folded.has(change.id)) byOwner.set(change.owner, [...(byOwner.get(change.owner) ?? []), change]);
  const resources = [...byOwner.values()].map((list) => ({ list, first: list[0]!, lines: linesOfResource(list, allTargets, versions.now) }));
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
    const bullets = lines.length > 1 ? rows(lines.map((line) => `- ${line}`)) : [];
    return [{ lines: ["", `<details${isShort ? " open" : ""}><summary><b>${cleanHtml(`${first.ownerKind} ${first.ownerKey}`)}</b>: ${plural(countEdits(list), "change")}</summary>`, "", ...graph, ...(graph.length > 0 && bullets.length > 0 ? [""] : []), ...bullets, "", "</details>"] }];
  });

  const edits = countEdits(changes, settings);
  const touched = new Set(changes.map(({ owner }) => owner)).size;
  const gone = changes.filter(({ whole, taskId, change }) => whole && taskId === undefined && change === "removed").length;
  const others = countResources(versions.now) - (touched - gone);
  const start = `Compared with ${comparedWith !== undefined ? `${markdownCode(comparedWith, { tableCell: false })} (${diff.base.commit.slice(0, 7)})` : `commit ${diff.base.commit.slice(0, 7)}`}`;
  const said = edits === 0 ? `${noChangesWords(diff.notAnalyzed, more.length > 0)}.` : `**${plural(edits, "change")}**${touched > 0 ? ` in ${plural(touched, "resource")}` : ""}.${others > 0 ? ` No changes found in ${touched > 0 ? plural(others, "other resource") : plural(others, "resource")}.` : ""}`;
  const table = resources.map(({ list, first, lines }) => {
    const isWhole = first.whole && first.taskId === undefined;
    return `| ${first.ownerKind} ${clean(first.ownerKey)} | ${isWhole ? first.change : lines.length === 1 ? lines[0]! : plural(countEdits(list), "change")} |`;
  });
  const notes = notComparedNotes(diff.notAnalyzed).map(({ text, files }) => {
    const names = files.map(({ name, change, lines }) => `${change === "removed" ? `~~${clean(name)}~~` : clean(name)}${change === "added" ? " (new)" : lines ? ` (${lineWords(lines)})` : ""}`);
    return `- ${clean(text)}${names.length > 0 ? ` ${names.slice(0, MOST_ROWS).join(", ")}${names.length > MOST_ROWS ? ` and ${names.length - MOST_ROWS} more` : ""}` : ""}`;
  });

  return {
    head: [
      titleOf(bundle),
      "",
      `${start}: ${said}`,
      ...part("Check before you deploy", checkLines(changes, allTargets)),
      ...part("Bundle settings", settings.map((setting: PlacedSetting) => `- ${settingAsText(setting, allTargets, clean)}`)),
      ...part("The same change in several resources", folds.map(({ list }) => {
        const owners = [...new Set(list.map(({ ownerKey }) => ownerKey))];
        return `- ${plural(owners.length, list[0]!.ownerKind)} (${clean(someOf(owners))}): ${changeAsText(list[0]!, allTargets, clean)}`;
      })),
      ...(table.length > 0 ? ["", "| Resource | Changes |", "| --- | --- |", ...table.slice(0, MOST_ROWS), ...(table.length > MOST_ROWS ? [`| and ${table.length - MOST_ROWS} more | |`] : [])] : []),
    ],
    details,
    foot: [...targetParts(more), ...part("Not compared", notes)],
  };
}

const lengthOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + line.length + 1, 0);

/** The whole report. Too long for a comment, the parts for single resources go first, and that is said. */
export function changesMarkdown({ version, databricksCli, bundles }: ChangesReport): string {
  const room = { boxes: MOST_BOXES };
  const isQuiet = (bundle: BundleChanges) => "diff" in bundle && [bundle.diff, bundle.diff.preview].every(({ changes, settings }) => changes.length + settings.length === 0) && bundle.diff.notAnalyzed.length === 0;
  const quiet = bundles.filter(isQuiet);
  const texts = bundles.filter((bundle) => !quiet.includes(bundle)).map((bundle): BundleText => ("diff" in bundle ? bundleText(bundle, room) : { head: [titleOf(bundle), "", ...bundle.notCompared.map((text) => clean(text))], details: [], foot: [] }));
  const end = [
    ...(texts.length === 0 ? ["## Bundle changes", ""] : [""]),
    ...(quiet.length > 0 ? [`No settings changed in ${someOf(quiet.map(({ path, name }) => markdownCode(path === "." && name ? name : path, { tableCell: false })))}.`, ""] : []),
    `<sub>Values are shown with no target applied, except below a target's name. Databricks Bundle Inspector ${escapeMarkdown(version)}${databricksCli ? `, Databricks CLI ${escapeMarkdown(databricksCli)}` : ""}.</sub>`,
  ];
  const NOTE = 200;
  let left = LONGEST_REPORT - NOTE - lengthOf(end) - texts.reduce((sum, { head, foot }) => sum + lengthOf(head) + lengthOf(foot) + 2, 0);
  let leftOut = 0;
  const lines = texts.flatMap(({ head, details, foot }, index) => {
    const shown = details.filter(({ lines: block }) => {
      const fits = lengthOf(block) <= left;
      if (fits) left -= lengthOf(block);
      else leftOut++;
      return fits;
    });
    return [...(index > 0 ? [""] : []), ...head, ...shown.flatMap(({ lines: block }) => block), ...foot];
  });
  // Dozens of bundles with long lists each: whole lines, from the end.
  let isCut = false;
  for (let length = lengthOf(lines) + lengthOf(end) + NOTE; length > LONGEST_REPORT; isCut = true) length -= lines.pop()!.length + 1;
  const note = isCut ? ["", "The report was too long and stops here."] : leftOut > 0 ? ["", `The details of ${plural(leftOut, "more resource")} are left out: the report would be too long for a comment.`] : [];
  return [...lines, ...note, ...end].join("\n") + "\n";
}
