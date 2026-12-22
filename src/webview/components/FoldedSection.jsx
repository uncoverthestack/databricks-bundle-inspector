// @ts-check
import { useState } from "react";
import { FieldLink, SettingRows } from "./SettingsList";

/** @typedef {import("../../bundle/computeSettings").SettingSection} SettingSection */

const heading = "text-[10px] font-semibold uppercase tracking-[0.16em] text-muted";

/** How many of a section's rows show before "Show N more", where its keys are the user's own. */
const MAX_KEYED_ROWS = 5;

/**
 * What a folded section shows on its one line: the value when it has one row, else how many.
 * @param {SettingSection} section
 */
function sectionSummary(section) {
  const [first] = section.rows;
  if (section.rows.length === 1 && first && !section.keyed) return { text: first.value, grey: Boolean(first.expression), opens: Boolean(first.lines) };
  return { text: `${section.rows.length} set`, grey: false, opens: true };
}

/**
 * One section of settings as a line that opens on click, so many settings do not fill the
 * panel (issues 903, 542). A section with one plain value shows it and does not open.
 * Its YAML fields, when given, are links to their lines: under the rows, or on the line itself.
 * @param {{
 *   section: SettingSection,
 *   open: boolean,
 *   onToggle: () => void,
 *   file?: string | undefined,
 *   onOpenFile?: ((file: string | undefined, line?: number) => void) | undefined,
 * }} props
 */
export default function FoldedSection({ section, open: wantsOpen, onToggle, file, onOpenFile }) {
  const [allRows, setAllRows] = useState(false);
  const summary = sectionSummary(section);
  const open = summary.opens && wantsOpen;
  const hidden = section.keyed ? Math.max(0, section.rows.length - MAX_KEYED_ROWS) : 0;
  const value = <span className={`min-w-0 flex-1 truncate text-xs ${summary.grey ? "text-muted" : "text-fg"}`}>{summary.text}</span>;
  // A typed name (an artifact's) goes on its own line, as written, so it is never cut; a
  // section that opens drops its "N set" count there, since opening shows the rows.
  const line = section.named ? (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={heading}>{section.named.kind}</span>
        <span data-bundle-section-name className="text-xs text-fg [overflow-wrap:anywhere]">{section.named.name}</span>
      </span>
      {!summary.opens && value}
    </>
  ) : (
    <>
      <span className={`max-w-[45%] shrink-0 truncate ${heading}`}>{section.title}</span>
      {value}
    </>
  );
  const links = section.fields?.map((field) => <FieldLink key={field.field} field={field} file={file} onOpenFile={onOpenFile} />);
  return (
    <div data-bundle-section={section.title} className="border-t border-line">
      {summary.opens ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex w-full items-center gap-2 py-2 text-left hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {line}
          <span aria-hidden="true" className="shrink-0 text-xs text-muted">
            {open ? "⌄" : "›"}
          </span>
        </button>
      ) : (
        <div className="flex items-center gap-2 py-2" title={section.rows[0] ? `${section.rows[0].label}: ${section.rows[0].value}` : undefined} data-yaml-path={section.rows[0]?.yamlPath}>
          {line}
          {links && <span className="shrink-0">{links}</span>}
        </div>
      )}
      {open && (
        <div className="pb-2">
          <SettingRows rows={hidden > 0 && !allRows ? section.rows.slice(0, MAX_KEYED_ROWS) : section.rows} />
          {hidden > 0 && (
            <button
              type="button"
              data-section-more
              aria-expanded={allRows}
              onClick={() => setAllRows((all) => !all)}
              className="mt-1 text-left text-[11px] text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {allRows ? "Show fewer" : `Show ${hidden} more`}
            </button>
          )}
          {links && <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-1">{links}</div>}
        </div>
      )}
    </div>
  );
}
