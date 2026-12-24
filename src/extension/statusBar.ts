import { pickTargetLine, type NotCheckedCount } from "../bundle/notCheckedFindings.js";
import type { TargetOnlyResources } from "../bundle/targetOnlyJobs.js";
import { legacyCliVersion } from "../databricksCli/parsing.js";
import type { CliProblem } from "../databricksCli/validateDatabricksCli.js";
import { countOfGroup } from "../shared/resourceGroupWords.js";

/** Why no Databricks CLI could be used, as the last check reported it. */
export interface CliIssue {
  problem: CliProblem;
  /** With `not_databricks_cli`: what that other program printed for `--version`. */
  versionOutput?: string;
}

/** The status bar's words for a CLI that could not be used: short text, then the tooltip. */
function cliIssueWords(issue: CliIssue | undefined): { text: string; tooltip: string } {
  const unchecked = "Databricks Bundle Inspector needs the Databricks CLI to check this bundle. Nothing is being checked.";
  if (issue?.problem === "configured_path_invalid") {
    return {
      text: "Check the cliPath setting",
      tooltip: `The databricksBundleInspector.cliPath setting is not a working Databricks CLI, and none was found elsewhere. ${unchecked} Click to see what to do.`,
    };
  }
  if (issue?.problem === "not_databricks_cli") {
    const legacy = legacyCliVersion(issue.versionOutput ?? "");
    return legacy
      ? {
          text: `Legacy Databricks CLI (${legacy})`,
          tooltip: `The "databricks" command found is the legacy databricks-cli pip package (${legacy}), which can't check bundles. ${unchecked} Click to install the Databricks CLI.`,
        }
      : {
          text: `"databricks" is another program`,
          tooltip: `The "databricks" command found is not the Databricks CLI. ${unchecked} Click to install the Databricks CLI.`,
        };
  }
  if (issue?.problem === "no_answer") {
    return {
      text: "Databricks CLI is slow to start",
      tooltip: "This bundle hasn't been checked yet. The Databricks CLI is taking a while to start. Click to try again.",
    };
  }
  return {
    text: "Databricks CLI not found",
    tooltip: `${unchecked} Click to install it or locate it.`,
  };
}

/**
 * How the last check of one bundle ended. `pending` is a bundle that was found but not
 * checked yet: a folder with many bundles only gets its first few checked on open.
 */
export type BundleCheckState = "checked" | "cli_missing" | "failed" | "pending";

export interface StatusBarView {
  text: string;
  tooltip: string;
  /** With several bundles: one line per bundle, shown as a list under `tooltip`. */
  tooltipList?: string[];
  /** How many bundles the list leaves out, for a "Show N more" link that opens the picker. */
  tooltipMore?: number;
  /** With several bundles: the last line, under the list. */
  tooltipEnd?: string;
  /** Highlighted when the extension cannot do its job at all. */
  warning: boolean;
}

/** `CLI_NOT_FOUND` and `CLI_NOT_EXECUTABLE` both mean no check could run. */
export function checkStateOf(
  result: { ok: true } | { ok: false; error: { errorCode?: string } },
): BundleCheckState {
  if (result.ok) return "checked";
  const code = result.error.errorCode;
  return code === "CLI_NOT_FOUND" || code === "CLI_NOT_EXECUTABLE" ? "cli_missing" : "failed";
}

export interface BundleCount {
  /** Errors and warnings. */
  problems: number;
  /** Of those, the errors. */
  errors?: number;
  /** Information-level entries: suggestions, not faults. */
  notes: number;
  /** How many of those have no file to point at, so they show in the graph only. */
  graphOnly?: number;
  /** What the check couldn't look at: in neither count above (#979). */
  notChecked?: NotCheckedCount | undefined;
  /** How many findings a `# dabi-ignore` comment hides: in no count above (#760). */
  ignored?: number;
}

/**
 * The list a click on the item opens in the graph: Issues, or what wasn't checked when the
 * check found nothing and the item says a target would check more (#979).
 */
export function statusBarList(count: BundleCount | undefined): "issues" | "notChecked" {
  return count !== undefined && count.problems + count.notes === 0 && pickTargetLine(count.notChecked) ? "notChecked" : "issues";
}

/**
 * ` · Pick a target to check 2 more`, in plain text, only when picking a target would help (#979).
 * With problems the text keeps to those, and the tooltip says it instead (#1221). Without any it
 * stays, so "no problems" doesn't promise too much.
 */
function pickTargetLabel(count: BundleCount): string {
  const line = count.problems === 0 ? pickTargetLine(count.notChecked) : undefined;
  return line ? ` · ${line}` : "";
}

/** `17 not checked: pick a target`, for the tooltip when the text leaves it out (#1221). */
function notCheckedTooltip(count: BundleCount): string | undefined {
  const waiting = count.notChecked?.pickTarget ?? 0;
  return count.problems > 0 && waiting > 0 ? `${digits(waiting)} not checked: pick a target` : undefined;
}

/** `1,240`: the interface is in English, whatever the system's own way to write numbers. */
const digits = (count: number) => count.toLocaleString("en-US");
const plural = (count: number, word: string) => (count === 1 ? `1 ${word}` : `${digits(count)} ${word}s`);

/** "1 problem", or "1 problem, 12 notes" when there are notes too, so the count agrees with the Problems panel (#957). */
function problemsAndNotes(count: BundleCount): string {
  const problems = plural(count.problems, "problem");
  return count.notes > 0 ? `${problems}, ${plural(count.notes, "note")}` : problems;
}

/**
 * One bundle's result in a few words, as the item and the bundle list show it.
 * A check that failed but still reported errors shows those errors.
 */
export function bundleSummary(
  state: BundleCheckState | undefined,
  count: BundleCount,
  cliIssue?: CliIssue | undefined,
): string {
  if (!state || state === "pending") return "not checked yet";
  if (state === "cli_missing") return cliIssueWords(cliIssue).text;
  if (count.problems > 0) return problemsAndNotes(count);
  if (state === "failed") return "not checked";
  if (count.notes > 0) return plural(count.notes, "note");
  return "no problems";
}

/** What a checked bundle holds, counted from its graph. Not all of it has checks of its own. */
export interface BundleContents {
  /** How many resources of each type the bundle defines, by resource group (`jobs`, `schemas`). */
  resources: Readonly<Record<string, number>>;
  /** Resources only targets write. The check applies no target, so it found no files for them. */
  targetOnly?: TargetOnlyResources;
  /** Local files the tasks point at, each path once. */
  files: number;
}

/**
 * Counts what a check covered from the graph it built. A resource counts when the bundle
 * defines it, whatever its type; an existing cluster a job only points to does not (#1192).
 */
export function bundleContents(graph: {
  nodes: ReadonlyArray<{ id: string; nodeType: string; resourceGroup?: string; resourceKey?: string; location?: string }>;
  targetOnlyResources?: TargetOnlyResources;
}): BundleContents {
  const resources = new Map<string, number>();
  let files = 0;
  for (const { id, nodeType, resourceGroup, resourceKey, location } of graph.nodes) {
    if (nodeType === "file" && location === "local") files++;
    else if (resourceGroup && resourceKey && id === `resources.${resourceGroup}.${resourceKey}`) {
      resources.set(resourceGroup, (resources.get(resourceGroup) ?? 0) + 1);
    }
  }
  return {
    resources: Object.fromEntries(resources),
    ...(graph.targetOnlyResources ? { targetOnly: graph.targetOnlyResources } : {}),
    files,
  };
}

/** How many resources the bundle defines, of every type, those only targets write included. */
function resourceTotal(contents: BundleContents): number {
  return Object.values(contents.resources).reduce((sum, count) => sum + count, contents.targetOnly?.count ?? 0);
}

/** How many resource types the tooltip names before it says how many more resources there are. */
export const TOOLTIP_TYPE_LIMIT = 4;

/** Jobs, then pipelines, then the types there are most of. */
function byInterest([a, countA]: [string, number], [b, countB]: [string, number]): number {
  const rank = (group: string) => (group === "jobs" ? 0 : group === "pipelines" ? 1 : 2);
  return rank(a) - rank(b) || countB - countA;
}

/**
 * "19 resources: 12 jobs, 2 pipelines, 5 schemas. 90 local files", without its
 * last full stop, leaving out what there is none of. Resources only targets write come last
 * and apart (`plus 3 only in prod`): the files counted are never theirs.
 */
export function describeContents(contents: BundleContents): string {
  const files = contents.files > 0 ? plural(contents.files, "local file") : "";
  const total = resourceTotal(contents);
  if (total === 0) return files;
  const types = Object.entries(contents.resources).sort(byInterest);
  const named = types.slice(0, TOOLTIP_TYPE_LIMIT);
  const words = named.map(([group, count]) => countOfGroup(count, group));
  const targetOnly = contents.targetOnly;
  const onlyIn = targetOnly ? `only in ${targetOnly.targets.length === 1 ? targetOnly.targets[0] : "targets"}` : "";
  const more = total - (targetOnly?.count ?? 0) - named.reduce((sum, [, count]) => sum + count, 0);
  const resources =
    words.length === 0
      ? `${plural(total, "resource")}, ${onlyIn}`
      : `${plural(total, "resource")}: ${words.join(", ")}${more > 0 ? ` and ${more} more` : ""}${targetOnly ? `, plus ${targetOnly.count} ${onlyIn}` : ""}`;
  return files ? `${resources}. ${files}` : resources;
}

/**
 * What a clean check covered, short enough for a sidebar row: `19 resources, 90 files`.
 * Empty when it covered none.
 */
export function shortContents(contents: BundleContents | undefined): string {
  if (!contents) return "";
  const total = resourceTotal(contents);
  return [
    total > 0 ? plural(total, "resource") : undefined,
    contents.files > 0 ? plural(contents.files, "file") : undefined,
  ].filter((part): part is string => part !== undefined).join(", ");
}

/**
 * The one number the item shows next to a clean result: every resource, as naming a few
 * types would always leave some out (#1192). The tooltip has the breakdown.
 */
function totalLabel(total: number): string {
  return total > 0 ? ` · ${plural(total, "resource")}` : "";
}

/** One bundle as the status bar sees it. */
export interface BundleStatus {
  /** The bundle's folder name. */
  name: string;
  /** How its last check ended; `undefined` or `pending` when it has not been checked. */
  state: BundleCheckState | undefined;
  /** What that check found. */
  count: BundleCount;
  /** What that check covered, when it built a graph. */
  contents?: BundleContents | undefined;
  /** Why the CLI could not be used, when that is how the check ended. */
  cliIssue?: CliIssue | undefined;
}

/** Whether a bundle's last check says anything about it. A failed check that reported errors does. */
function wasChecked(bundle: BundleStatus): boolean {
  return bundle.state === "checked" || (bundle.state === "failed" && bundle.count.problems > 0);
}

/** How many bundle lines the tooltip lists before it says how many more there are. */
export const TOOLTIP_BUNDLE_LIMIT = 3;

/**
 * What the status bar item says, or `undefined` to hide it when the open folders hold
 * no bundle. With one bundle it is about that bundle and says what was checked. With
 * several it is about the whole folder, so its count agrees with the Problems panel.
 * The tooltip only adds what the text does not already say, so it stays short enough to read.
 *
 * @param bundles Every bundle found in the open folders, in the order found.
 * @param folderCount With several bundles: what they found together, each file counted once.
 */
export function statusBarView(
  bundles: readonly BundleStatus[],
  folderCount?: BundleCount,
): StatusBarView | undefined {
  if (bundles.length === 0) return undefined;
  if (bundles.length === 1) return singleBundleView(bundles[0]!);
  return folderView(bundles, folderCount ?? sumCounts(bundles));
}

function sumCounts(bundles: readonly BundleStatus[]): BundleCount {
  return bundles.reduce<BundleCount>(
    (sum, bundle) => ({
      problems: sum.problems + bundle.count.problems,
      errors: (sum.errors ?? 0) + (bundle.count.errors ?? 0),
      notes: sum.notes + bundle.count.notes,
      graphOnly: (sum.graphOnly ?? 0) + (bundle.count.graphOnly ?? 0),
      notChecked: {
        pickTarget: (sum.notChecked?.pickTarget ?? 0) + (bundle.count.notChecked?.pickTarget ?? 0),
        other: (sum.notChecked?.other ?? 0) + (bundle.count.notChecked?.other ?? 0),
      },
    }),
    { problems: 0, errors: 0, notes: 0, graphOnly: 0 },
  );
}

/**
 * The icon for a result with problems: the error icon once one of them is an error, as
 * VS Code's own counter beside the item shows them (#957).
 */
function problemIcon(count: BundleCount): string {
  return (count.errors ?? 0) > 0 ? "$(error)" : "$(warning)";
}

function cliMissingView(issue: CliIssue | undefined): StatusBarView {
  const words = cliIssueWords(issue);
  return { text: `$(warning) ${words.text}`, tooltip: words.tooltip, warning: true };
}

function singleBundleView(bundle: BundleStatus): StatusBarView {
  const { name, state, count, contents } = bundle;
  const summary = bundleSummary(state, count, bundle.cliIssue);

  if (!state || state === "pending") {
    return {
      text: `$(circle-large-outline) Bundle: ${summary}`,
      tooltip: "Save a file or open the graph to check it.",
      warning: false,
    };
  }
  if (state === "cli_missing") return cliMissingView(bundle.cliIssue);

  if (count.problems === 0 && state === "failed") {
    return {
      text: `$(warning) Bundle: ${summary}`,
      tooltip: `Databricks Bundle Inspector could not check "${name}". Click to see why.`,
      warning: false,
    };
  }

  const covered = contents ? describeContents(contents) : "";
  const notChecked = notCheckedTooltip(count);
  const icon = count.problems > 0 ? problemIcon(count) : count.notes > 0 ? "$(info)" : "$(pass)";
  const label = count.problems > 0 || !contents ? "" : totalLabel(resourceTotal(contents));
  return {
    text: `${icon} Bundle: ${summary}${label}${pickTargetLabel(count)}`,
    // Not "Checked 5 schemas": the overview says of most types that they have no checks yet.
    tooltip: `${covered || `Checked "${name}"`}.${notChecked ? ` ${notChecked}.` : ""}`,
    warning: false,
  };
}

function folderView(bundles: readonly BundleStatus[], count: BundleCount): StatusBarView {
  // The CLI is the same for every bundle; without it nothing in the folder is checked.
  const cliMissing = bundles.find((bundle) => bundle.state === "cli_missing");
  if (cliMissing) return cliMissingView(cliMissing.cliIssue);

  const total = bundles.length;
  const checked = bundles.filter(wasChecked).length;
  const more = bundles.length - TOOLTIP_BUNDLE_LIMIT;
  const notChecked = notCheckedTooltip(count);
  const tooltip = {
    tooltip: folderContents(bundles),
    tooltipList: bundleLines(bundles),
    ...(more > 0 ? { tooltipMore: more } : {}),
    ...(notChecked ? { tooltipEnd: notChecked } : {}),
  };

  if (checked === 0) {
    return { text: `$(circle-large-outline) ${total} bundles: not checked yet`, ...tooltip, warning: false };
  }

  const scope = checked === total ? `${total} bundles` : `${checked} of ${total} bundles checked`;
  const [icon, result] =
    count.problems > 0
      ? [problemIcon(count), problemsAndNotes(count)]
      : count.notes > 0
        ? ["$(info)", plural(count.notes, "note")]
        : ["$(pass)", `no problems${totalLabel(checkedResources(bundles))}`];
  return { text: `${icon} ${scope}: ${result}${pickTargetLabel(count)}`, ...tooltip, warning: false };
}

/** How many resources the checked bundles define, added up (#981). */
function checkedResources(bundles: readonly BundleStatus[]): number {
  return bundles
    .filter(wasChecked)
    .reduce((sum, bundle) => sum + (bundle.contents ? resourceTotal(bundle.contents) : 0), 0);
}

/** How many of a bundle's resources are jobs, those only targets write included. */
function jobTotal(contents: BundleContents): number {
  return (contents.resources.jobs ?? 0) + (contents.targetOnly?.jobs ?? 0);
}

/**
 * The first line of the tooltip with several bundles: `34 resources, 20 of them jobs`. It names
 * only jobs, as the overview has the rest, and says when it covers only some of the bundles (#1221).
 */
function folderContents(bundles: readonly BundleStatus[]): string {
  const checked = bundles.filter(wasChecked);
  const total = checkedResources(bundles);
  if (total === 0) return "";
  const jobs = checked.reduce((sum, { contents }) => sum + (contents ? jobTotal(contents) : 0), 0);
  const where = checked.length < bundles.length ? ` in the ${checked.length} checked` : "";
  const ofThem =
    jobs === 0 ? "" : total === 1 ? ", a job" : jobs === total ? ", all of them jobs" : `, ${digits(jobs)} of them ${jobs === 1 ? "a job" : "jobs"}`;
  return `${plural(total, "resource")}${where}${ofThem}`;
}

/** The first few bundles, those with problems first, then the rest in the order found. */
function bundleLines(bundles: readonly BundleStatus[]): string[] {
  const ordered = [
    ...bundles.filter((bundle) => bundle.count.problems > 0),
    ...bundles.filter((bundle) => bundle.count.problems === 0),
  ];
  return ordered
    .slice(0, TOOLTIP_BUNDLE_LIMIT)
    .map((bundle) => `${bundle.name}: ${bundleSummary(bundle.state, bundle.count, bundle.cliIssue)}`);
}

/**
 * The item while a check runs longer than a moment: the same result, with a turning
 * icon in place of its own. Without the motion when the user asked VS Code for less.
 */
export function checkingView(view: StatusBarView, reduceMotion: boolean): StatusBarView {
  const icon = reduceMotion ? "$(sync)" : "$(sync~spin)";
  return {
    ...view,
    text: view.text.replace(/^\$\([^)]+\)/, icon),
    tooltip: view.tooltip ? `Checking now. ${view.tooltip}` : "Checking now.",
  };
}

/** The bundles to choose from when the folder holds several: the one in view first. */
export function orderForPicking(
  bundleRoots: readonly string[],
  current: string | undefined,
): string[] {
  return current && bundleRoots.includes(current)
    ? [current, ...bundleRoots.filter((root) => root !== current)]
    : [...bundleRoots];
}

/** The bundle that holds a file, the deepest when bundles are nested. */
export function bundleForFile(
  bundleRoots: readonly string[],
  filePath: string | undefined,
  separator: string,
): string | undefined {
  return bundleRoots
    .filter((root) => filePath === root || filePath?.startsWith(root + separator))
    .sort((a, b) => b.length - a.length)[0];
}
