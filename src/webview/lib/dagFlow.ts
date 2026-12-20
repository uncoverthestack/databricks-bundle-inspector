/**
 * The job graph's layout, left to right: one column per dependency level, each task in the
 * row nearest the tasks it depends on, with the lines between them. Moved from App.jsx with
 * no change (#392).
 */
// A type only: React Flow 13 ships as ES modules alone, which the unit tests (Jest) can't load.
import type { MarkerType } from "@xyflow/react";
import type { ParsedBundleConfig } from "../../bundle/graph/bundleGraph.js";
import { isRejectedDependency, splitOperator, type OutcomeIssue } from "./branchGroups.js";
import { isDrawnDependency, taskLevels } from "./taskLevels.js";
import { taskProblemCounts, type TaskProblemCounts, type TaskProblemIssue, type TaskProblemTone } from "./taskProblems.js";
import { taskBoxProblems, type GraphLike, type TaskNode } from "./taskIssues.js";
import { UI_COLOR } from "./vscodeTheme.js";

/** What a task box on the graph shows (components/TaskNode.jsx). A type, not an interface, so it fits FlowNode's data. */
export type TaskBoxData = {
  /** Waits on both branches of one condition, so each line gets its own way in (#977). */
  splitEntry?: boolean | undefined;
  name: string;
  fullName: string;
  kind: string | undefined;
  typeLabel: string | undefined;
  subtitle: string | undefined;
  /** An If/else task's exits (#977). `other` is the middle one, for an outcome that is neither. */
  branchExits?: { other: boolean; otherIsError: boolean } | undefined;
  issueCounts: TaskProblemCounts;
  problemTone: TaskProblemTone;
  /** `disabled: true` in the bundle (#930). */
  disabled?: boolean | undefined;
  /** A `run_if` other than the default ALL_SUCCESS, as Databricks names it (#930). */
  runIf?: string | undefined;
};

/** The run_if values Databricks keeps; any other is replaced with ALL_SUCCESS at deploy (#645). */
export const RUN_IF_LABELS: Readonly<Record<string, string>> = {
  ALL_DONE: "Run if all done",
  NONE_FAILED: "Run if none failed",
  AT_LEAST_ONE_SUCCESS: "Run if any succeeds",
  ALL_FAILED: "Run if all failed",
  AT_LEAST_ONE_FAILED: "Run if any fails",
};

/** A task's `disabled` and `run_if` when they change what runs (#930); nothing for the defaults. */
export function taskRunSettings(task: object): Pick<TaskBoxData, "disabled" | "runIf"> {
  const data = (task as { data?: { disabled?: unknown; run_if?: unknown } }).data;
  // Not trimmed: the CLI compares enum values exactly, so " ALL_DONE" is replaced too.
  const runIf = typeof data?.run_if === "string" ? data.run_if : "";
  return {
    ...(data?.disabled === true ? { disabled: true } : {}),
    ...(Object.hasOwn(RUN_IF_LABELS, runIf) ? { runIf } : {}),
  };
}

export const NODE_W = 260;
export const NODE_H = 48;
/** An If/else box, tall enough for its True and False exits (#977). */
export const CONDITION_NODE_H = 64;
/** How far down an If/else box each exit sits. `other` is for any other or missing outcome. */
export const EXIT_TOP = { true: 20, other: CONDITION_NODE_H / 2, false: 44 } as const;
const LEVEL_GAP = 340;
const V_GAP = 76;
const START_X = 60;

type Bundle = ParsedBundleConfig | null | undefined;
type Target = string | null | undefined;
type GraphEdge = GraphLike["edges"][number];

/** A task name short enough for its box. */
export function compactTaskName(name: string): string {
  if (name.length <= 26) return name;
  return `${name.slice(0, 24)}...`;
}

/**
 * The `outcome` of a condition task's branch, as its line's label: `True` or `False` when
 * written exactly `true` or `false`, otherwise the value as written in quotes so it does
 * not pass for a valid branch (#915).
 */
export function dependencyOutcomeLabel(edge: { data?: Record<string, unknown> } | null | undefined): string | null {
  const outcome = edge?.data?.outcome;
  if (typeof outcome !== "string" || outcome.length === 0) return null;
  if (outcome === "true") return "True";
  if (outcome === "false") return "False";
  return JSON.stringify(outcome);
}

/** The exit of an If/else box that a line with this label starts at (#977). */
function exitFor(label: string | null): keyof typeof EXIT_TOP {
  return label === "True" ? "true" : label === "False" ? "false" : "other";
}

/**
 * A line's colours: grey and solid for every dependency (issue 554). Blue means focus or a
 * link and green means ok (#424), so neither marks a plain dependency or a True branch. The
 * exits on an If/else box name its branches, so dashes are left for a broken line (#977).
 */
export function dependencyOutcomeTone() {
  return {
    stroke: UI_COLOR.muted,
    labelColor: UI_COLOR.fg,
    labelBg: UI_COLOR.widget,
    labelBorder: UI_COLOR.muted,
  };
}

function conditionOp(task: object): unknown {
  return (task as { data?: { condition_task?: { op?: unknown } } }).data?.condition_task?.op;
}

export function buildDagFlow(
  graph: GraphLike,
  selectedJobKey: string | null | undefined,
  parsedBundle: Bundle,
  targetName: Target,
  inspectorIssues: ReadonlyArray<TaskProblemIssue & OutcomeIssue> = [],
) {
  // Each box reads the problem list Issues uses, so the boxes add up to its count (issue 393).
  const problemsByTask = taskProblemCounts(inspectorIssues);
  const flowNodes: Array<Record<string, unknown> & { id: string }> = [];
  const flowEdges: Array<Record<string, unknown> & { id: string | undefined }> = [];
  const empty = { flowNodes, flowEdges, jobNode: null as GraphLike["nodes"][number] | null, taskCount: 0 };

  const jobNode = graph.nodes.find((n) => n.nodeType === "job" && (!selectedJobKey || n.resourceKey === selectedJobKey));
  if (!jobNode) return empty;

  const allTasks = graph.nodes.filter((n) => n.nodeType === "task" && n.parentId === jobNode.id);
  if (allTasks.length === 0) return { ...empty, jobNode };

  const taskIds = new Set(allTasks.map((task) => task.id));
  const depEdges = graph.edges.filter((e) => e.kind === "depends_on" && taskIds.has(e.target));

  // Topological level = max distance from any root
  const levelCache = taskLevels(
    allTasks.map((t) => t.id),
    depEdges,
  );

  const taskById = new Map(allTasks.map((task) => [task.id, task]));
  const incomingByTask = new Map<string, string[]>(allTasks.map((task) => [task.id, []]));
  const conditionIds = new Set(allTasks.filter((task) => (task.data as { condition_task?: unknown } | undefined)?.condition_task).map((task) => task.id));
  const needsOtherExit = new Set<string>();
  const exitsInError = new Set<string>();
  for (const edge of depEdges) {
    if (!taskIds.has(edge.source) || !taskIds.has(edge.target)) continue;
    incomingByTask.get(edge.target)?.push(edge.source);
    if (exitFor(dependencyOutcomeLabel(edge)) === "other") needsOtherExit.add(edge.source);
    if (exitFor(dependencyOutcomeLabel(edge)) === "other" && isRejectedDependency(inspectorIssues, edge)) exitsInError.add(edge.source);
  }

  // The tasks with a True and a False line from the same condition.
  const branchLines = new Set(depEdges.map((edge) => `${edge.source}\u0000${edge.target}\u0000${dependencyOutcomeLabel(edge)}`));
  const waitsOnBoth = (source: string, target: string) =>
    conditionIds.has(source) &&
    branchLines.has(`${source}\u0000${target}\u0000True`) &&
    branchLines.has(`${source}\u0000${target}\u0000False`);
  const splitEntry = new Set(depEdges.filter((edge) => waitsOnBoth(edge.source, edge.target)).map((edge) => edge.target));

  // Group by level, sort within level alphabetically.
  const byLevel = new Map<number, TaskNode[]>();
  allTasks.forEach((t) => {
    const lv = levelCache.get(t.id) ?? 0;
    const arr = byLevel.get(lv) ?? [];
    arr.push(t);
    byLevel.set(lv, arr);
  });
  byLevel.forEach((arr) => arr.sort((a, b) => a.displayName.localeCompare(b.displayName)));

  const rowByTask = new Map<string, number>();
  const occupiedRowsByLevel = new Map<number, Set<number>>();

  function isRowAvailable(levelIndex: number, row: number): boolean {
    return !(occupiedRowsByLevel.get(levelIndex) ?? new Set()).has(row);
  }

  function claimNearestRow(levelIndex: number, preferredRow: number): number {
    const occupied = occupiedRowsByLevel.get(levelIndex) ?? new Set<number>();
    let offset = 0;
    for (;;) {
      const candidates = offset === 0 ? [preferredRow] : [preferredRow + offset, preferredRow - offset];
      for (const candidate of candidates) {
        if (candidate < 0) continue;
        if (!occupied.has(candidate)) {
          occupied.add(candidate);
          occupiedRowsByLevel.set(levelIndex, occupied);
          return candidate;
        }
      }
      offset += 1;
    }
  }

  const levelIndexes = [...byLevel.keys()].sort((a, b) => a - b);
  let nextRootRow = 0;
  for (const levelIndex of levelIndexes) {
    for (const task of byLevel.get(levelIndex) ?? []) {
      const incomingRows = (incomingByTask.get(task.id) ?? [])
        .map((id) => rowByTask.get(id))
        .filter((row): row is number => typeof row === "number")
        .sort((a, b) => a - b);

      let preferredRow: number | undefined;
      if (incomingRows.length === 1) {
        preferredRow = incomingRows[0];
      } else if (incomingRows.length > 1) {
        preferredRow = incomingRows[Math.floor(incomingRows.length / 2)];
      } else {
        while (!isRowAvailable(levelIndex, nextRootRow)) nextRootRow += 1;
        preferredRow = nextRootRow;
        nextRootRow += 1;
      }

      rowByTask.set(task.id, claimNearestRow(levelIndex, preferredRow ?? 0));
    }
  }

  const maxRow = Math.max(...rowByTask.values(), 0);
  const canvasH = (maxRow + 1) * V_GAP;

  byLevel.forEach((tasks, lv) => {
    const x = START_X + lv * LEVEL_GAP;

    tasks.forEach((task) => {
      const row = rowByTask.get(task.id) ?? 0;
      const isCondition = conditionIds.has(task.id);
      const height = isCondition ? CONDITION_NODE_H : NODE_H;
      const runSettings = taskRunSettings(task);
      flowNodes.push({
        id: task.id,
        type: "task",
        position: { x, y: (canvasH - height) / 2 + (row - maxRow / 2) * V_GAP },
        width: NODE_W,
        height,
        initialWidth: NODE_W,
        initialHeight: height,
        ...(runSettings.disabled || runSettings.runIf
          ? { ariaLabel: [task.displayName, runSettings.disabled ? "disabled: true" : "", runSettings.runIf ? `run_if: ${runSettings.runIf}` : ""].filter(Boolean).join(", ") }
          : {}),
        data: {
          name: compactTaskName(task.displayName),
          fullName: task.displayName,
          kind: task.kind,
          typeLabel: task.taskTypeLabel,
          subtitle: isCondition && task.subtitle ? splitOperator(task.subtitle, conditionOp(task)).comparison : task.subtitle,
          ...(splitEntry.has(task.id) ? { splitEntry: true } : {}),
          ...(isCondition ? { branchExits: { other: needsOtherExit.has(task.id), otherIsError: exitsInError.has(task.id) } } : {}),
          ...taskBoxProblems(task, problemsByTask),
          ...runSettings,
        } satisfies TaskBoxData,
      });
    });
  });

  // Lines that leave one exit for one task share a path, so one label would hide the other.
  // They are drawn as one line, its labels joined (#914).
  const lineOf = (e: GraphEdge) =>
    `${e.source}\u0000${e.target}\u0000${conditionIds.has(e.source) ? exitFor(dependencyOutcomeLabel(e)) : ""}`;
  const labelsByLine = new Map<string, string[]>();
  for (const e of depEdges) {
    const label = dependencyOutcomeLabel(e);
    if (!label) continue;
    labelsByLine.set(lineOf(e), [...(labelsByLine.get(lineOf(e)) ?? []), label]);
  }
  // Per line, the values the checks reject: another value on the same line is not called invalid.
  const rejectedByLine = new Map<string, string[]>();
  for (const e of depEdges) {
    if (!isRejectedDependency(inspectorIssues, e)) continue;
    const label = dependencyOutcomeLabel(e);
    rejectedByLine.set(lineOf(e), [...(rejectedByLine.get(lineOf(e)) ?? []), ...(label ? [label] : [])]);
  }
  const drawnLines = new Set<string>();
  depEdges.forEach((e: GraphEdge) => {
    if (!taskById.has(e.source) || !isDrawnDependency(e, levelCache)) return;
    const line = lineOf(e);
    if (drawnLines.has(line)) return;
    drawnLines.add(line);
    const exit = conditionIds.has(e.source) ? exitFor(dependencyOutcomeLabel(e)) : null;
    const outcomeLabel = [...new Set(labelsByLine.get(line) ?? [])].join(" / ") || null;
    // The True and False exits are named on the box, so only another outcome needs words.
    const lineLabel = exit === "true" || exit === "false" ? null : outcomeLabel;
    const rejected = [...new Set(rejectedByLine.get(line) ?? [])].join(" / ");
    const greyTone = dependencyOutcomeTone();
    // Broken and red, so the mistake is seen on the line that has it.
    const broken = exit === "other" && rejectedByLine.has(line);
    const outcomeTone =
      broken
        ? { ...greyTone, stroke: UI_COLOR.error, labelBorder: UI_COLOR.error }
        : greyTone;
    flowEdges.push({
      id: e.id,
      source: e.source,
      target: e.target,
      // Curved from an exit, so the two branches part at once.
      type: exit ? "default" : "straight",
      ...(exit ? { sourceHandle: exit } : {}),
      ...(exit && exit !== "other" && waitsOnBoth(e.source, e.target) ? { targetHandle: `in-${exit}` } : {}),
      ...((broken ? rejected : lineLabel)
        ? {
            // The quotes alone do not say it is wrong.
            label: broken ? `Invalid: ${rejected}` : lineLabel,
            labelStyle: { fill: outcomeTone.labelColor, fontSize: 11, fontWeight: 700 },
            labelBgStyle: { fill: outcomeTone.labelBg, stroke: outcomeTone.labelBorder, strokeWidth: 1 },
            labelBgPadding: [6, 4],
            labelBgBorderRadius: 4,
          }
        : {}),
      style: { stroke: outcomeTone.stroke, strokeWidth: 2, ...(broken ? { strokeDasharray: "5 4" } : {}) },
      markerEnd: { type: "arrowclosed" as MarkerType.ArrowClosed, width: 14, height: 14, color: outcomeTone.stroke },
    });
  });

  return { flowNodes, flowEdges, jobNode, taskCount: allTasks.length };
}
