// @ts-check
import { useState } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { alikeRuns } from "../lib/alikeFindings";
import { kindMeta } from "../lib/kindMeta";
import { issueAndNoteWords, severityMeta, splitNotes } from "../lib/issueSeverity";
import { hasTextSelection } from "../lib/textSelection";
import SeverityIcon from "./SeverityIcon";

/**
 * A row in the panel: a task, file or other item (no source location), or an issue.
 * @typedef {(import("../lib/headerItems").PanelItem & { file?: undefined, fixHint?: undefined })
 *   | import("../lib/issueItems").IssueItem
 *   | import("../lib/notCheckedItems").NotCheckedItem} ChipItem
 */

/**
 * @param {{
 *   title: string,
 *   items: ChipItem[],
 *   onClose: () => void,
 *   onSelectItem: (item: ChipItem) => void,
 * }} props
 */
export default function HeaderChipPanel({ title, items, onClose, onSelectItem }) {
  // Which folded runs are open, by the id of the run's first row.
  const [openRuns, setOpenRuns] = useState(/** @type {ReadonlySet<string>} */ (new Set()));
  /** @param {string} id */
  const toggleRun = (id) =>
    setOpenRuns((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  // A list of findings puts errors and warnings first and notes under their own heading: a
  // note is not an issue (issue 1008). Other lists (tasks, files, not checked) have no severity.
  const findings = items.some((item) => item.severity);
  const split = findings ? splitNotes(items) : { issues: items, notes: [] };
  /** @param {ChipItem[]} list */
  const groupsOf = (list) => {
    /** @type {Map<string, ChipItem[]>} */
    const groups = new Map();
    for (const item of list) {
      const groupItems = groups.get(item.group) ?? [];
      groupItems.push(item);
      groups.set(item.group, groupItems);
    }
    return [...groups.entries()];
  };

  /** @param {ChipItem} item */
  const row = (item) => {
    const clickable = Boolean(item.taskId || item.file);
    const meta = kindMeta(item.kind);
    return (
      // A div, not a button: text inside a button cannot be selected and copied.
      <div
        key={item.id}
        role={clickable ? "button" : undefined}
        tabIndex={clickable ? 0 : undefined}
        title={clickable ? "Open source location" : undefined}
        onClick={
          clickable
            ? () => {
                if (hasTextSelection()) return;
                onSelectItem(item);
              }
            : undefined
        }
        onKeyDown={
          clickable
            ? (event) => event.key === "Enter" && onSelectItem(item)
            : undefined
        }
        className={[
          "flex w-full items-start gap-2 px-3 py-2 text-left outline-none",
          clickable
            ? "cursor-pointer hover:bg-hover focus:bg-hover"
            : "cursor-default",
        ].join(" ")}
      >
        {item.kind === "notChecked" ? null : item.severity ? (
          <SeverityIcon
            severity={item.severity}
            aria-label={severityMeta(item.severity).label}
            className={`mt-0.5 shrink-0 ${severityMeta(item.severity).colorClass}`}
          />
        ) : (
          <span
            className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: meta.color }}
          />
        )}
        <span className="min-w-0">
          <span title={item.title} className="block line-clamp-2 text-xs text-fg">
            {item.title}
          </span>
          {item.subtitle && (
            <span className="mt-0.5 block truncate text-[11px] text-muted">
              {item.subtitle}
            </span>
          )}
          {item.fixHint && (
            <span className="mt-1 block whitespace-pre-line text-[11px] leading-snug text-fg-soft">
              {item.fixHint}
            </span>
          )}
          {"step" in item && item.step && (
            <span className="mt-1 block text-[11px] font-medium text-fg-soft" data-not-checked-step>
              {item.step}
            </span>
          )}
        </span>
      </div>
    );
  };

  /** @param {ChipItem[]} list */
  const sections = (list) =>
    groupsOf(list).map(([group, groupItems]) => (
            <section key={group} className="py-1">
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
                {group} · {groupItems.length}
              </div>
              {alikeRuns(groupItems).map((run) => {
                const open = openRuns.has(run.first.id);
                return (
                  <div key={run.first.id}>
                    {row(run.first)}
                    {run.rest.length > 0 && (
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => toggleRun(run.first.id)}
                        className="flex w-full items-center gap-1 py-1.5 pl-8 pr-3 text-left text-xs font-medium text-link outline-none hover:bg-hover hover:text-link-active focus:bg-hover focus:ring-1 focus:ring-accent"
                      >
                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        {open ? "Show fewer" : `${run.rest.length} more like this`}
                      </button>
                    )}
                    {open && run.rest.map(row)}
                  </div>
                );
              })}
            </section>
          ));

  return (
    // Never taller than the space below the header, so it fits a short webview.
    <div className="absolute right-4 top-14 z-30 flex max-h-[calc(100%-4.5rem)] w-[360px] flex-col overflow-hidden rounded-lg border border-line-strong bg-widget shadow-popover">
      <div className="flex shrink-0 items-center justify-between border-b border-line px-3 py-2">
        <div>
          <div className="text-xs font-semibold text-fg">{title}</div>
          <div className="text-[11px] text-muted">
            {findings
              ? issueAndNoteWords(split.issues.length, split.notes.length)
              : `${items.length} ${items.length === 1 ? "item" : "items"}`}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-fg focus:ring-1 focus:ring-accent"
          aria-label={`Close ${title}`}
        >
          <X size={14} />
        </button>
      </div>
      <div className="max-h-[420px] min-h-0 flex-1 overflow-auto overscroll-contain py-1">
        {items.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted">
            {title === "Bundle Issues"
              ? "No issues found in this bundle."
              : `No ${title.toLowerCase()} found for this job.`}
          </div>
        ) : (
          <>
            {sections(split.issues)}
            {split.notes.length > 0 && (
              <>
                <div
                  data-notes-heading
                  className="mt-1 border-t border-line px-3 pb-1.5 pt-2.5 text-[13px] font-semibold text-info"
                >
                  Notes · {split.notes.length}
                </div>
                {sections(split.notes)}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
