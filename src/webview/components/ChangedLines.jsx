// @ts-check
import { useState } from "react";
import { BaseEdge } from "@xyflow/react";
import { CHANGED_COLOR, CHANGED_WORD } from "../lib/changedDrawing";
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
/** @param {{ x: number, y: number, text: string, color: string, fill: string, bold?: boolean }} props */
function Words({ x, y, text, color, fill, bold = false }) {
  const width = text.length * 5.8 + 14;
  // Kept inside the drawing for a line along its left edge.
  const middle = Math.max(x, width / 2 + 2);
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
 * The sign of one changed line on the overview: + or −, which opens into a word while the pointer
 * is on the line. A line that is left on an old name says so all the time.
 * @param {{ d: string, change: LinkChange, faded: boolean }} props
 */
export function LineSign({ d, change, faded }) {
  const [open, setOpen] = useState(false);
  const { x, y } = middleOf(d);
  if (change.state === "oldName") {
    const { oldName } = change;
    return (
      <g opacity={faded ? 0.3 : 1} data-line-change="oldName" style={{ pointerEvents: "all" }}>
        <title>{`Still uses the old name ${oldName}`}</title>
        <Words x={x} y={y} text={oldName.length > 7 ? "uses old name" : `still uses ${oldName}`} color={UI_COLOR.warning} fill={UI_COLOR.fg} />
      </g>
    );
  }
  const color = CHANGED_COLOR[change.state];
  return (
    <g opacity={faded ? 0.3 : 1} data-line-change={change.state} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      {/* A wide, unseen line under the pointer: the drawn one is too thin to hit. */}
      <path d={d} fill="none" stroke="transparent" strokeWidth="12" style={{ pointerEvents: "stroke" }} />
      <g style={{ pointerEvents: "all" }}>
        {open ? (
          <Words x={x} y={y} text={CHANGED_WORD[change.state]} color={color} fill={color} bold />
        ) : (
          <>
            <circle cx={x} cy={y} r="7" fill={UI_COLOR.surface} stroke={color} />
            <path d={`M${x - 3.5} ${y} h7${change.state === "added" ? ` M${x} ${y - 3.5} v7` : ""}`} stroke={color} strokeWidth="1.6" />
          </>
        )}
      </g>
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
