/**
 * One drawing of both versions (#1145): today's bundle, plus what only the old version has, in the
 * place it had there. A line that comes from code is never marked, since the old code isn't read:
 * only the two drawings made from settings alone say whether a line is new or gone.
 */
import type { BundleOverview, OverviewItem } from "../../bundle/bundleOverview.js";
import type { BundleGraph } from "../../bundle/graph/bundleGraph.js";
import type { PlacedChange } from "../../bundle/diff/words/bundleChanges.js";
import { itemNote } from "./overviewView.js";
import { UI_COLOR } from "./vscodeTheme.js";

/** `oldName`: both ends are still here, but one was renamed and the other still has its old name. */
export type LinkChange = { state: "added" | "removed" } | { state: "oldName"; oldName: string };

export interface ChangedOverview {
  overview: BundleOverview;
  /** The boxes only the old version has. */
  gone: Set<string>;
  /** Each box's note, worked out in the version it is from. */
  notes: Map<string, string>;
  /** By `from->to`, only the lines that changed. */
  links: Map<string, LinkChange>;
}

/** How near a line the pointer must be to mean it, in pixels. */
const NEAR = 8;
const STEPS = 32;

/**
 * The line the pointer means: the nearest one, not the first one under it. Two lines along the edge
 * of a column can be 4 pixels apart, where the wrong one's word would be untrue.
 * Each `d` is one curve, `M x y C x y x y x y`.
 */
export function nearestLine<Line extends { d: string }>(lines: readonly Line[], x: number, y: number): Line | undefined {
  let nearest: Line | undefined;
  let least = NEAR;
  for (const line of lines) {
    const n = (line.d.match(/-?[\d.]+/g) ?? []).map(Number);
    if (n.length !== 8) continue;
    const at = (i: number, t: number) => (1 - t) ** 3 * n[i]! + 3 * (1 - t) ** 2 * t * n[i + 2]! + 3 * (1 - t) * t ** 2 * n[i + 4]! + t ** 3 * n[i + 6]!;
    for (let step = 0; step < STEPS; step++) {
      const [ax, ay, bx, by] = [at(0, step / STEPS), at(1, step / STEPS), at(0, (step + 1) / STEPS), at(1, (step + 1) / STEPS)];
      const length = (bx - ax) ** 2 + (by - ay) ** 2;
      const along = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length));
      const away = Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay));
      if (away < least) [nearest, least] = [line, away];
    }
  }
  return nearest;
}

/** What a line says while the pointer is on it. */
export function lineWords(change: LinkChange): string {
  if (change.state !== "oldName") return CHANGED_WORD[change.state];
  const name = change.oldName.length > 28 ? `${change.oldName.slice(0, 27)}…` : change.oldName;
  return `Still uses the old name ${name}`;
}

export const linkKey = ({ from, to }: { from: string; to: string }): string => `${from}->${to}`;

const itemsOf = (overview: BundleOverview): OverviewItem[] => overview.groups.flatMap(({ items }) => items);
/** Something the bundle only names, such as a warehouse's ID: it is not the bundle's to add or remove. */
const isOutside = ({ source }: OverviewItem): boolean => ["variable", "fixed", "default", "workspace", "missing"].includes(source);

/**
 * `now` is today's bundle with what its files say. `settings` are both versions without them.
 */
export function mergeOverviews(now: BundleOverview, settings: Record<"now" | "old", BundleOverview>, changes: readonly PlacedChange[]): ChangedOverview {
  const { old } = settings;
  const nowIds = new Set(itemsOf(now).map(({ id }) => id));
  // Something only named from outside stays while a resource that is still here had named it.
  const stays = (item: OverviewItem) => !nowIds.has(item.id) && (!isOutside(item) || old.links.some(({ from, to }) => to === item.id && nowIds.has(from)));
  const onlyOld = new Set(itemsOf(old).filter(stays));

  const groups = now.groups.map((group) => ({ ...group, items: [...group.items] }));
  old.groups.forEach((group, at) => {
    const items = group.items.filter((item) => onlyOld.has(item));
    if (items.length === 0) return;
    const same = groups.find(({ id }) => id === group.id);
    if (same) same.items.push(...items);
    else groups.splice(Math.min(at, groups.length), 0, { ...group, items });
  });

  const shown = new Map(groups.flatMap(({ items }) => items).map((item) => [item.id, item]));
  // Nobody wrote default compute, so a line to it says nothing about a change.
  const isWritten = (id: string) => shown.get(id) !== undefined && shown.get(id)!.source !== "default";
  const [nowLinks, nowSettings, oldSettings] = [now, settings.now, old].map(({ links }) => new Set(links.map(linkKey))) as [Set<string>, Set<string>, Set<string>];
  const lost = old.links.filter((link) => !nowLinks.has(linkKey(link)) && shown.has(link.from) && isWritten(link.to));
  const oldNameOf = ({ from, to }: { from: string; to: string }) =>
    changes.find(({ box, renames, check }) => renames && box === to && check?.places.some((place) => place.box === from))?.before;

  // A place left on an old name leads out of the bundle now, to a box of its own. That is the same
  // fact as the line to the renamed resource, so it is told once.
  const leadsToOldName = (link: { from: string; to: string }) => {
    const outside = shown.get(link.to);
    if (!outside || !isOutside(outside) || oldSettings.has(linkKey(link))) return false;
    return lost.some((other) => other.from === link.from && shown.get(other.to)?.kind === outside.kind && oldNameOf(other) === outside.label.split(".").at(-1));
  };
  const nowDrawn = now.links.filter((link) => !leadsToOldName(link));
  const told = new Set(now.links.filter(leadsToOldName).map(({ to }) => to));
  for (const { to } of nowDrawn) told.delete(to);

  const links = new Map<string, LinkChange>();
  for (const link of nowDrawn) {
    const key = linkKey(link);
    if (nowSettings.has(key) && !oldSettings.has(key) && isWritten(link.to)) links.set(key, { state: "added" });
  }
  for (const link of lost) {
    const oldName = oldNameOf(link);
    links.set(linkKey(link), oldName !== undefined ? { state: "oldName", oldName } : { state: "removed" });
  }
  return {
    overview: {
      ...now,
      groups: groups.map((group) => ({ ...group, items: group.items.filter(({ id }) => !told.has(id)) })).filter(({ items }) => items.length > 0),
      links: [...nowDrawn, ...lost],
    },
    gone: new Set([...onlyOld].filter((item) => !isOutside(item)).map(({ id }) => id)),
    notes: new Map([...itemsOf(now).map((item) => [item.id, itemNote(now, item)] as const), ...[...onlyOld].map((item) => [item.id, itemNote(old, item)] as const)]),
    links,
  };
}

export interface ChangedGraph {
  /** Today's graph, with the removed tasks of the jobs that are still here. */
  graph: BundleGraph;
  /** Waits that were removed between two tasks that are both still here: drawn apart, so they never move a task. */
  lostWaits: BundleGraph["edges"];
  stateOf: (edgeId: string) => "added" | "removed" | undefined;
}

export function mergeGraphs(now: BundleGraph, settings: Record<"now" | "old", BundleGraph>): ChangedGraph {
  const { old } = settings;
  const nowIds = new Set(now.nodes.map(({ id }) => id));
  const oldIds = new Set(old.nodes.map(({ id }) => id));
  const removed = old.nodes.filter((node) => node.nodeType === "task" && !nowIds.has(node.id) && nowIds.has(node.parentId ?? ""));
  const waits = (graph: BundleGraph) => new Set(graph.edges.filter(({ kind }) => kind === "depends_on").map(({ id }) => id));
  const [nowWaits, oldWaits] = [waits(settings.now), waits(old)];
  const inJob = new Set([...nowIds, ...removed.map(({ id }) => id)]);
  const lost = old.edges.filter((edge) => edge.kind === "depends_on" && !nowWaits.has(edge.id) && inJob.has(edge.target));
  const isBetweenLiving = ({ source, target }: { source: string; target: string }) => nowIds.has(source) && nowIds.has(target);
  const jobOf = new Map(now.nodes.map((node) => [node.id, node.parentId]));
  const targetOf = new Map(settings.now.edges.map((edge) => [edge.id, edge.target]));
  return {
    graph: {
      ...now,
      // Its old files aren't on disk, so nothing is said about them.
      nodes: [...now.nodes, ...removed.map((node) => (node.taskData ? { ...node, taskData: { ...node.taskData, fileReferences: [] } } : node))],
      edges: [...now.edges, ...lost.filter((edge) => !isBetweenLiving(edge))],
    },
    lostWaits: lost.filter(isBetweenLiving),
    stateOf: (id) => {
      if (oldWaits.has(id)) return nowWaits.has(id) ? undefined : "removed";
      if (!nowWaits.has(id)) return undefined;
      // In a job that is new as a whole, every line is new: marking each would say nothing.
      return oldIds.has(jobOf.get(targetOf.get(id) ?? "") ?? "") ? "added" : undefined;
    },
  };
}

export const CHANGED_COLOR = { added: "var(--ui-added)", removed: "var(--ui-gone)" } as const;
export const CHANGED_WORD = { added: "Added", removed: "Removed" } as const;
export const CHANGED_SIGN = { added: "+", removed: "−" } as const;

interface FlowLine {
  id?: string | undefined;
  source?: unknown;
  target?: unknown;
  style?: unknown;
  markerEnd?: unknown;
  label?: unknown;
}

const taskName = (id: unknown) => String(id).split(".tasks.").at(-1);

/** The job graph's lines with the new and removed ones marked, and the removed waits added. */
export function markWaits<Line extends FlowLine>(lines: readonly Line[], { lostWaits, stateOf }: ChangedGraph, taskIds: ReadonlySet<string>): (Line | Record<string, unknown>)[] {
  const drawn = [
    ...lines,
    ...lostWaits
      .filter(({ target }) => taskIds.has(target))
      .map(({ id, source, target }) => ({ id, source, target, type: "goneBack", style: { strokeWidth: 2 }, markerEnd: { type: "arrowclosed", width: 14, height: 14 } })),
  ];
  return drawn.map((line) => {
    const state = line.id === undefined ? undefined : stateOf(line.id);
    if (!state) return line;
    const color = CHANGED_COLOR[state];
    const label = (line as FlowLine).label;
    return {
      ...line,
      data: { changed: state },
      ariaLabel: `${CHANGED_WORD[state]}: task ${taskName(line.target)} waits for task ${taskName(line.source)}`,
      label: typeof label === "string" ? `${CHANGED_SIGN[state]} ${label}` : CHANGED_SIGN[state],
      labelStyle: { fill: color, fontSize: 14, fontWeight: 700 },
      labelBgStyle: { fill: UI_COLOR.surface, stroke: color, strokeWidth: 1 },
      labelBgPadding: [6, 1],
      labelBgBorderRadius: 9,
      style: { ...(line.style as object), stroke: color, ...(state === "removed" ? { strokeDasharray: "5 4" } : {}) },
      markerEnd: { ...(line.markerEnd as object), color },
    };
  });
}
