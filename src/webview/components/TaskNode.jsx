// @ts-check
import { Handle, Position } from "@xyflow/react";
import ProblemBadge from "./ProblemBadge";
import TypeDot from "./TypeDot";
import { EXIT_TOP } from "../lib/dagFlow";
import { badgeCounts, problemWords } from "../lib/taskProblems";
import { UI_COLOR } from "../lib/vscodeTheme";

// A ring where a branch line starts. Nothing can be dragged from it: the graph is read-only.
const EXIT_DOT = { width: 9, height: 9, background: UI_COLOR.widget, border: `1.5px solid ${UI_COLOR.fg}` };

/**
 * @param {{
 *   data: import("../lib/dagFlow").TaskBoxData & { focusState?: import("../lib/displayNodes").FocusState },
 *   selected?: boolean,
 * }} props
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
        opacity: dimmed ? 0.48 : 1,
      }}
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
      {/* With a tag, the name keeps room for a few letters; the tags shorten instead. */}
      <div className={`flex-1 ${data.disabled || data.runIf ? "min-w-[4.5rem]" : "min-w-0"}`}>
        <div className="text-[13px] font-medium text-fg truncate leading-none mb-0.5">
          <span title={data.fullName ?? data.name} style={data.disabled ? { textDecoration: "line-through" } : undefined}>{data.name}</span>
        </div>
        {secondLine && (
          <div className="text-[11px] text-muted truncate leading-none">
            {secondLine}
          </div>
        )}
      </div>
      {/* Grey tags, never faded: a dimmed box already means "not selected" (issue 930). */}
      {data.disabled && <RunTag text="DISABLED" title="disabled: true" />}
      {data.runIf && <RunTag text={data.runIf} title={`run_if: ${data.runIf}`} />}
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

/** @param {{ text: string, title: string }} props */
function RunTag({ text, title }) {
  return (
    <span data-task-run-tag={text} title={title} className="min-w-0 truncate rounded border border-line px-1 text-[10px] font-semibold leading-4 text-fg-soft">
      {text}
    </span>
  );
}
