// @ts-check
import { Fragment, useState } from "react";
import FoldedSection from "./FoldedSection";
import SettingsList from "./SettingsList";
import SeverityIcon from "./SeverityIcon";
import ThanksCard from "./ThanksCard";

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
 *   fileLabel?: string | undefined,
 *   onOpenFile?: ((file: string, line?: number | null, column?: number | null, resourceType?: string) => void) | undefined,
 *   openSections?: Set<string> | undefined,
 *   onToggleSection?: ((title: string) => void) | undefined,
 *   onCloseThanks?: (() => void) | undefined,
 * }} props
 */
export default function BundleSettingsPanel({ bundle, hasTarget = false, fileLabel, onOpenFile, openSections, onToggleSection, onCloseThanks }) {
  const [narrowOpen, setNarrowOpen] = useState(false);
  const file = bundle.settings.file;
  // The path from the open folder says which of many bundles this is (issue 1254).
  const fileName = fileLabel || (file ? file.split(/[\\/]/).pop() : "");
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
            className="max-w-full self-start break-words text-left text-xs text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {/* A line may end after a slash, never inside a folder's name that fits on one. */}
            {fileName?.split("/").map((part, index) => (
              <Fragment key={index}>
                {index > 0 && <>/<wbr /></>}
                {part}
              </Fragment>
            ))}
          </button>
        )}
        {hasSettings ? (
          <div data-bundle-settings-sections className="flex flex-col">
            {bundle.settings.sections.map((section) => (
              <FoldedSection
                key={section.title}
                section={section}
                open={Boolean(openSections?.has(section.title))}
                onToggle={() => onToggleSection?.(section.title)}
              />
            ))}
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
