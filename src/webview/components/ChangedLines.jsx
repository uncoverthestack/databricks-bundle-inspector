// @ts-check
import { BaseEdge } from "@xyflow/react";
import { CHANGED_COLOR, lineWords } from "../lib/changedDrawing";
import { UI_COLOR } from "../lib/vscodeTheme";

/** @typedef {import("../lib/changedDrawing").LinkChange} LinkChange */

/** The middle of a line drawn as one curve. */
/** @param {string} d */
function middleOf(d) {
  const n = (d.match(/-?[\d.]+/g) ?? []).map(Number);
  const at = (/** @type {number} */ i) => ((n[i] ?? 0) + 3 * (n[i + 2] ?? 0) + 3 * (n[i + 4] ?? 0) + (n[i + 6] ?? 0)) / 8;
  return { x: at(0), y: at(1) };
}

/** A short text on a line, in a rounded box as wide as the text. */
/** @param {{ x: number, y: number, right: number, text: string, color: string, fill: string, bold?: boolean }} props `right` is where the drawing ends. */
function Words({ x, y, right, text, color, fill, bold = false }) {
  const width = text.length * 5.8 + 14;
  // Kept inside the drawing for a line along one of its edges.
  const middle = Math.max(Math.min(x, right - width / 2 - 2), width / 2 + 2);
  return (
    <>
      <rect x={middle - width / 2} y={y - 9} width={width} height="18" rx="9" fill={UI_COLOR.surface} stroke={color} />
      <text x={middle} y={y + 3.5} textAnchor="middle" fontSize="10.5" fontWeight={bold ? 600 : 400} fill={fill}>
        {text}
      </text>
    </>
  );
}

/**
 * What happened to a line, while the pointer is on it. Drawn over every sign and box, so none covers it.
 * A line along the edge of a column has other boxes beside its middle, so there the words are beside
 * the box they are about: the one that uses the other.
 * @param {{ d: string, change: LinkChange, right: number, isInColumn: boolean }} props
 */
export function LineWord({ d, change, right, isInColumn }) {
  const middle = middleOf(d);
  const color = change.state === "oldName" ? UI_COLOR.warning : CHANGED_COLOR[change.state];
  return (
    <g data-line-word className="pointer-events-none">
      <Words x={middle.x} y={isInColumn ? Number(d.match(/^M\S+ (\S+)/)?.[1]) : middle.y} right={right} text={lineWords(change)} color={color} fill={color} bold />
    </g>
  );
}

/**
 * The sign of one changed line on the overview: + or −. A line that is left on an old name says so
 * all the time, where it has the room: between the two columns.
 * @param {{ d: string, line: string, change: LinkChange, faded: boolean, right: number, hasRoom: boolean }} props
 */
export function LineSign({ d, line, change, faded, right, hasRoom }) {
  const { x, y } = middleOf(d);
  if (change.state === "oldName" && !hasRoom) return null;
  return (
    <g opacity={faded ? 0.3 : 1} data-line-change={change.state} data-line={line} style={{ pointerEvents: "all" }}>
      {change.state === "oldName" ? (
        <Words x={x} y={y} right={right} text={change.oldName.length > 7 ? "uses old name" : `still uses ${change.oldName}`} color={UI_COLOR.warning} fill={UI_COLOR.fg} />
      ) : (
        <>
          <circle cx={x} cy={y} r="7" fill={UI_COLOR.surface} stroke={CHANGED_COLOR[change.state]} />
          <path d={`M${x - 3.5} ${y} h7${change.state === "added" ? ` M${x} ${y - 3.5} v7` : ""}`} stroke={CHANGED_COLOR[change.state]} strokeWidth="1.6" />
        </>
      )}
    </g>
  );
}

/** Half a task box, from where its lines start and end (dagFlow.ts). */
const HALF_WIDTH = 130;
const HALF_HEIGHT = 26;

/**
 * A wait that was removed while both tasks are still here: drawn over the tops of the boxes, so it
 * never hides a line of today.
 * @param {import("@xyflow/react").EdgeProps} props
 */
export function GoneBackEdge({ sourceX, sourceY, targetX, targetY, style, markerEnd, label, labelStyle, labelBgStyle, labelBgPadding, labelBgBorderRadius }) {
  const [x1, y1, x2, y2] = [sourceX - HALF_WIDTH, sourceY - HALF_HEIGHT, targetX + HALF_WIDTH, targetY - HALF_HEIGHT];
  const top = Math.min(y1, y2) - 58;
  return (
    <BaseEdge
      path={`M ${x1},${y1} C ${x1},${top} ${x2},${top} ${x2},${y2}`}
      labelX={(x1 + x2) / 2}
      labelY={(y1 + y2 + 6 * top) / 8}
      label={label}
      labelShowBg
      {...(style ? { style } : {})}
      {...(markerEnd ? { markerEnd } : {})}
      {...(labelStyle ? { labelStyle } : {})}
      {...(labelBgStyle ? { labelBgStyle } : {})}
      {...(labelBgPadding ? { labelBgPadding } : {})}
      {...(labelBgBorderRadius !== undefined ? { labelBgBorderRadius } : {})}
    />
  );
}
