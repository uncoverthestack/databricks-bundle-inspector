/** What the Bundle Changes tab works out from its messages, before anything is picked in it (#1145). */
import { buildBundleOverview, type BundleOverview } from "../../bundle/bundleOverview.js";
import type { Wire } from "../../bundle/diff/bundleDiff.js";
import type { BundleGraph, ParsedBundleConfig } from "../../bundle/graph/bundleGraph.js";
import { resolveExpressionForPreview } from "../../bundle/targetResolution.js";
import type { ChangesMessage } from "../../shared/changesMessages.js";
import { needsBranch } from "../../shared/comparedWith.js";
import { inRenamedTargets, moreIn, placeChanges, scopeOf, type MoreInTarget, type PlacedChange } from "../../bundle/diff/words/bundleChanges.js";
import { placeSettings, settingsBehind, type PlacedSetting } from "../../bundle/diff/words/bundleSettings.js";
import type { ChangeKind } from "../../bundle/diff/words/changeWords.js";
import { mergeGraphs, mergeOverviews, type ChangedGraph, type ChangedOverview } from "./changedDrawing.js";
import { displayResolvedValue } from "./headerItems.js";

export type ComparedMessage = Extract<ChangesMessage, { state: "compared" }>;

export interface ChangesInTab {
  /** The last message: it can say that a newer comparison is on its way, or that it failed. */
  latest: ChangesMessage;
  /** The last comparison that worked, while it still answers the same question. */
  view?: ComparedMessage;
}

const STATES: readonly string[] = ["comparing", "failed", "cannotCompare", "compared"] satisfies ChangesMessage["state"][];

/** A message is data from another process, so it is checked before anything is drawn from it. */
export function isChangesMessage(data: unknown): data is ChangesMessage {
  if (typeof data !== "object" || data === null) return false;
  const { type, bundleRoot, bundleName, comparedWith, state } = data as Record<string, unknown>;
  return type === "bundleChanges" && typeof bundleRoot === "string" && typeof bundleName === "string" && typeof comparedWith === "object" && comparedWith !== null && STATES.includes(state as string);
}

/**
 * A save compares again, and can leave a bundle that doesn't load for a while. The last view then
 * stays, and says so. Another bundle, or something else to compare with, starts afresh: the old
 * view would answer a question nobody asked. The same for what is ahead on another branch. So does another branch once its comparison fails: until
 * then the view only waits for the next one.
 */
export function nextChanges(previous: ChangesInTab | undefined, message: ChangesMessage): ChangesInTab {
  if (message.state === "compared") return { latest: message, view: message };
  const isUnknown = needsBranch(message.comparedWith);
  // The branches to pick from stay where they are while a save is looked at: there is still nothing to compare with.
  if (isUnknown && message.state === "comparing" && previous?.latest.state === "cannotCompare" && previous.latest.bundleRoot === message.bundleRoot && needsBranch(previous.latest.comparedWith)) {
    return previous;
  }
  const view = previous?.view;
  const { choice, branch, isTag, current, showsAhead } = message.comparedWith;
  const isSame =
    view !== undefined &&
    !isUnknown &&
    view.bundleRoot === message.bundleRoot &&
    view.comparedWith.choice === choice &&
    view.comparedWith.showsAhead === showsAhead &&
    (branch === undefined || (view.comparedWith.branch === branch && view.comparedWith.isTag === isTag)) &&
    (message.state === "comparing" || view.comparedWith.current === current);
  return { latest: message, ...(isSame ? { view } : {}) };
}

export interface PlacedOnDrawing {
  all: PlacedChange[];
  /** The changes to the bundle's own settings, which have no box. */
  settings: PlacedSetting[];
  /** What the other targets have on top of that. */
  more: MoreInTarget[];
  wires: readonly Wire[];
  changed: ChangedOverview;
  merged: ChangedGraph;
  /** A name as the inspector shows it, with the target's values filled in. */
  resolveName: (value: string) => string;
}

/** The changes of one kind, or all of them. What the bundle's settings changed by themselves is shown with them. */
export function ofKind({ changes, settings }: Omit<MoreInTarget, "target">, kind: ChangeKind | "all"): Omit<MoreInTarget, "target"> {
  if (kind === "all") return { changes, settings };
  const shown = changes.filter((change) => (kind === "settings" ? change.onlyVariables === true : change.layer === kind));
  return { changes: shown, settings: kind === "settings" ? settings : settingsBehind(settings, shown) };
}

/** The same for what the other targets have on top, without the targets that have none of that kind. */
export function moreOfKind(more: readonly MoreInTarget[], kind: ChangeKind | "all"): MoreInTarget[] {
  return more.map((item) => ({ ...item, ...ofKind(item, kind) })).filter(({ changes, settings }) => changes.length + settings.length > 0);
}

/** The changes of one target on the drawing of both versions. */
export function placeOnDrawing({ diff, target, drawn: { now, settingsOnly, old } }: Pick<ComparedMessage, "diff" | "target" | "drawn">): PlacedOnDrawing {
  const resolveIn = (config: ParsedBundleConfig) => (value: string) => displayResolvedValue(value, config, target);
  const overviewOf = (graph: BundleGraph, config: ParsedBundleConfig): BundleOverview =>
    buildBundleOverview(graph, [], resolveIn(config), (value) => resolveExpressionForPreview(value, config, target));
  const drawnFrom = { now: overviewOf(settingsOnly.now, now.config), old: overviewOf(settingsOnly.old, old) };
  const today = overviewOf(now.graph, now.config);
  const boxes = new Set([today, drawnFrom.old].flatMap(({ groups }) => groups.flatMap(({ items }) => items.map(({ id }) => id))));
  const hasBox = (id: string) => boxes.has(id);
  const place = (name: string | null, among = diff) => ({ changes: placeChanges(scopeOf(among, name), hasBox, now.config), settings: placeSettings(among, name, hasBox) });
  const here = place(target);
  const all = here.changes;
  const others = diff.targets.filter((name) => name !== target);
  const renamed = inRenamedTargets(diff);
  return {
    all,
    settings: here.settings,
    more: moreIn(here, [
      ...others.map((name) => ({ target: name, ...place(name) })),
      ...(renamed?.targets ?? []).map((name) => ({ target: name, ...place(name, renamed), isRenamed: true as const })),
    ]),
    wires: scopeOf(diff, target).wires,
    changed: mergeOverviews(today, drawnFrom, all),
    merged: mergeGraphs(now.graph, settingsOnly),
    resolveName: resolveIn(now.config),
  };
}
