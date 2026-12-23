// @ts-check
import { useState } from "react";
import SettingsList, { SettingRows } from "./SettingsList";
import SeverityIcon from "./SeverityIcon";
import ThanksCard from "./ThanksCard";

/** @typedef {import("../../bundle/computeSettings").SettingSection} SettingSection */

/**
 * What a folded section shows on its one line: the value when it has one row, else how many.
 * @param {SettingSection} section
 */
function sectionSummary(section) {
  const [first] = section.rows;
  if (section.rows.length === 1 && first) return { text: first.value, grey: Boolean(first.expression), opens: Boolean(first.lines) };
  return { text: `${section.rows.length} set`, grey: false, opens: true };
}

/**
 * The bundle's worst problem as an icon, no number: the bundle's own count is not the Issues
 * count (that adds every resource's problems too), so a number here would look like a mismatch.
 * Nothing when the bundle itself has no problem.
 * @param {{ problems: import("../../bundle/bundleOverview").ProblemCounts }} props
 */
export function BundleProblemIcon({ problems }) {
  if (problems.errors + problems.warnings === 0) return null;
  const severity = problems.errors > 0 ? "error" : "warning";
  const words = severity === "error" ? "The bundle has errors. See Issues." : "The bundle has warnings. See Issues.";
  return (
    <span role="img" title={words} aria-label={words} data-bundle-problem={severity} className="flex shrink-0">
      <SeverityIcon severity={severity} size={13} strokeWidth={2.2} aria-hidden="true" className={severity === "error" ? "text-error" : "text-warning"} />
    </span>
  );
}

/**
 * The bundle's own settings (issue 903), shown on the overview whenever no box is selected.
 * Each section is one line and opens on click, so a big bundle does not fill the panel.
 * A bundle-wide problem shows as an icon only; the problems themselves are in Issues. In a narrow panel the card is
 * one line until opened.
 * @param {{
 *   bundle: import("../../bundle/bundleOverview").OverviewBundle,
 *   hasTarget?: boolean | undefined,
 *   onOpenFile?: ((file: string, line?: number | null, column?: number | null, resourceType?: string) => void) | undefined,
 *   openSections?: Set<string> | undefined,
 *   onToggleSection?: ((title: string) => void) | undefined,
 *   onCloseThanks?: (() => void) | undefined,
 * }} props
 */
export default function BundleSettingsPanel({ bundle, hasTarget = false, onOpenFile, openSections, onToggleSection, onCloseThanks }) {
  const [narrowOpen, setNarrowOpen] = useState(false);
  const file = bundle.settings.file;
  const fileName = file ? file.split(/[\\/]/).pop() : "";
  const hasSettings = bundle.settings.sections.length > 0 || bundle.settings.alsoSet.length > 0;
  const openFile = (/** @type {string | undefined} */ targetFile, /** @type {number | undefined} */ line) =>
    targetFile && onOpenFile?.(targetFile, line, undefined, "bundle");
  const badge = <BundleProblemIcon problems={bundle.problems} />;
  const heading = "text-[10px] font-semibold uppercase tracking-[0.16em] text-muted";

  return (
    <aside
      aria-label={`Bundle ${bundle.label} settings`}
      data-bundle-settings-panel=""
      className={`flex min-h-0 shrink-0 flex-col border-t border-line bg-panel @5xl:max-h-none @5xl:w-80 @5xl:border-l @5xl:border-t-0 ${narrowOpen ? "max-h-[45%]" : ""}`}
    >
      {onCloseThanks && <ThanksCard onClose={onCloseThanks} />}
      <button
        type="button"
        data-bundle-settings-toggle
        aria-expanded={narrowOpen}
        onClick={() => setNarrowOpen((open) => !open)}
        className="flex items-center gap-2 px-4 py-2.5 text-left hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent @5xl:hidden"
      >
        <span className={heading}>Bundle settings</span>
        {badge}
        <span aria-hidden="true" className="ml-auto text-xs text-muted">
          {narrowOpen ? "⌄" : "⌃"}
        </span>
      </button>
      <div
        data-bundle-settings-body
        className={`${narrowOpen ? "flex" : "hidden"} min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-4 @5xl:flex @5xl:pt-4`}
      >
        <div className="min-w-0">
          <div className="text-[11px] text-muted">Bundle</div>
          <div className="flex min-w-0 items-center gap-2">
            <div className="truncate text-base font-semibold text-fg" title={bundle.label}>
              {bundle.label}
            </div>
            <span className="hidden @5xl:inline-flex">{badge}</span>
          </div>
        </div>
        {!hasTarget && (
          <div data-bundle-target-note className="text-xs leading-5 text-fg-soft">
            Pick a target to see its values.
          </div>
        )}
        {file && (
          <button
            type="button"
            onClick={() => openFile(file, 1)}
            data-overview-open-file
            className="max-w-full self-start break-all text-left text-xs text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {fileName}
          </button>
        )}
        {hasSettings ? (
          <div data-bundle-settings-sections className="flex flex-col">
            {bundle.settings.sections.map((section) => {
              const summary = sectionSummary(section);
              const open = summary.opens && Boolean(openSections?.has(section.title));
              const value = (
                <span className={`min-w-0 flex-1 truncate text-xs ${summary.grey ? "text-muted" : "text-fg"}`}>{summary.text}</span>
              );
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
              return (
                <div key={section.title} data-bundle-section={section.title} className="border-t border-line">
                  {summary.opens ? (
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => onToggleSection?.(section.title)}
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
                    </div>
                  )}
                  {open && (
                    <div className="pb-2">
                      <SettingRows rows={section.rows} />
                    </div>
                  )}
                </div>
              );
            })}
            {bundle.settings.alsoSet.length > 0 && (
              <div className="border-t border-line pt-2">
                <SettingsList settings={{ ...bundle.settings, sections: [] }} onOpenFile={openFile} />
              </div>
            )}
          </div>
        ) : (
          <div data-bundle-settings-empty className="text-xs leading-5 text-muted">
            No top-level bundle settings are set.
          </div>
        )}
      </div>
    </aside>
  );
}
