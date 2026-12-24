// @ts-check
import { Handle, Position } from "@xyflow/react";
import { ChangeBadge, MarkedName } from "./ChangeBits";
import ProblemBadge from "./ProblemBadge";
import TypeDot from "./TypeDot";
import { EXIT_TOP, RUN_IF_LABELS } from "../lib/dagFlow";
import { badgeCounts, problemWords } from "../lib/taskProblems";
import { UI_COLOR } from "../lib/vscodeTheme";

// A ring where a branch line starts. Nothing can be dragged from it: the graph is read-only.
const EXIT_DOT = { width: 9, height: 9, background: UI_COLOR.widget, border: `1.5px solid ${UI_COLOR.fg}` };
/** A disabled task's stripes, from the text colour so they show in light and dark themes (issue 930). */
const DISABLED_STRIPES = `repeating-linear-gradient(135deg, color-mix(in srgb, ${UI_COLOR.fg} 7%, transparent) 0 6px, transparent 6px 12px)`;

/**
 * @param {{
 *   data: import("../lib/dagFlow").TaskBoxData & { focusState?: import("../lib/displayNodes").FocusState, mark?: import("../../bundle/diff/words/bundleChanges").ChangeMark | undefined },
 *   selected?: boolean,
 * }} props `mark`: what changed in the task, on the Bundle Changes tab (issue 1145).
 */
export default function TaskNode({ data, selected }) {
  // Red for an error, amber for warnings only, from the problem list Issues uses (issue 393).
  const tone = data.problemTone ?? "none";
  const toneColor = tone === "error" ? UI_COLOR.error : tone === "warning" ? UI_COLOR.warning : undefined;
  const dimmed = data.focusState === "dimmed";
  // Issues and notes get a badge each, so a note never adds to the warning count (issue 1046).
  const { issues: issueCount, notes: noteCount } = badgeCounts(data.issueCounts);
  const exits = data.branchExits;
  // An If/else box shows its comparison alone: its exits already say what kind of task it is.
  const secondLine = exits
    ? data.subtitle || data.typeLabel
    : [data.typeLabel, data.subtitle].filter(Boolean).join(" · ");
  // Keep the exact values on hover, with a short run_if label on the box (issue 930).
  const hoverText = [data.fullName ?? data.name, data.disabled ? "disabled: true" : "", data.runIf ? `run_if: ${data.runIf}` : ""]
    .filter(Boolean)
    .join("\n");
  return (
    <div
      style={{
        width: 260,
        borderColor: toneColor
          ? toneColor
          : selected
            ? UI_COLOR.accent
            : data.focusState === "related"
              ? `color-mix(in srgb, ${UI_COLOR.accent} 60%, transparent)`
              : UI_COLOR.boxLine,
        // Tints over the widget colour, so a box never shows the canvas dots through it.
        backgroundColor: toneColor
          ? `color-mix(in srgb, ${toneColor} 8%, ${UI_COLOR.widget})`
          : selected
            ? `color-mix(in srgb, ${UI_COLOR.accent} 10%, ${UI_COLOR.widget})`
            : UI_COLOR.widget,
        // Faint stripes, the usual "switched off" look, seen even when zoomed out (issue 930).
        ...(data.disabled ? { backgroundImage: DISABLED_STRIPES } : {}),
        opacity: dimmed ? 0.48 : 1,
      }}
      title={hoverText}
      data-problem-tone={tone}
      className={`flex items-center gap-2.5 ${exits ? "h-16" : "h-12"} rounded-xl border px-3 cursor-pointer transition-all hover:border-fg-soft`}
    >
      {/* First, so a line that names no way in uses it. */}
      <Handle type="target" position={Position.Left} style={{ opacity: 0 }} />
      {data.splitEntry && (
        <>
          <Handle id="in-true" type="target" position={Position.Left} style={{ opacity: 0, top: "28%" }} />
          <Handle id="in-false" type="target" position={Position.Left} style={{ opacity: 0, top: "72%" }} />
        </>
      )}
      <TypeDot kind={data.kind} dot />
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-medium text-fg truncate leading-none mb-0.5">
          <span><MarkedName name={data.name} mark={data.mark} /></span>
        </div>
        {data.disabled ? (
          // A label in heading capitals, first, so it never reads as part of the type text.
          <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted leading-none">
            <span data-task-disabled className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.12em] text-fg-soft">
              Disabled
            </span>
            {secondLine && (
              <>
                <span aria-hidden="true">·</span>
                <span className="min-w-0 truncate">{secondLine}</span>
              </>
            )}
          </div>
        ) : (
          secondLine && (
            <div className="text-[11px] text-muted truncate leading-none">
              {secondLine}
            </div>
          )
        )}
        {data.runIf && (
          <div data-task-run-if className="mt-0.5 truncate text-[10px] leading-none text-fg-soft">
            {RUN_IF_LABELS[data.runIf]}
          </div>
        )}
      </div>
      <ChangeBadge mark={data.mark} />
      {issueCount > 0 && (
        <ProblemBadge
          count={issueCount}
          tone={tone}
          title={problemWords({ errors: data.issueCounts?.errors ?? 0, warnings: data.issueCounts?.warnings ?? 0 })}
        />
      )}
      {noteCount > 0 && <ProblemBadge count={noteCount} tone="none" title={problemWords({ errors: 0, warnings: 0, infos: noteCount })} />}
      {exits ? (
        <>
          <div className="flex shrink-0 flex-col items-end gap-3.5 text-[10px] font-semibold leading-[10px] text-fg-soft">
            <span>True</span>
            <span>False</span>
          </div>
          <Handle id="true" type="source" position={Position.Right} style={{ ...EXIT_DOT, top: EXIT_TOP.true }} />
          <Handle id="false" type="source" position={Position.Right} style={{ ...EXIT_DOT, top: EXIT_TOP.false }} />
          {exits.other && (
            <Handle
              id="other"
              type="source"
              position={Position.Right}
              // A crossed ring for a wrong or missing outcome: the line has no exit to attach to.
              style={{
                ...EXIT_DOT,
                top: EXIT_TOP.other,
                ...(exits.otherIsError ? { width: 12, height: 12, borderColor: UI_COLOR.error } : {}),
              }}
            >
              {exits.otherIsError && (
                <svg data-broken-exit viewBox="0 0 10 10" className="pointer-events-none block h-full w-full" aria-hidden="true">
                  <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" stroke={UI_COLOR.error} strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              )}
            </Handle>
          )}
        </>
      ) : (
        <Handle type="source" position={Position.Right} style={{ opacity: 0 }} />
      )}
    </div>
  );
}
