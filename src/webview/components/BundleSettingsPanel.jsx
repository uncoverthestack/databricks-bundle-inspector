// @ts-check
import SettingsList from "./SettingsList";
import { BUNDLE_BOX_ID } from "../lib/overviewView";
import { problemWords as wordsForProblems } from "../lib/taskProblems";

/**
 * Top-level bundle settings panel shown when the bundle box is selected (issue 903).
 * @param {{
 *   bundle: import("../../bundle/bundleOverview").OverviewBundle,
 *   hasTarget?: boolean | undefined,
 *   onOpenFile?: ((file: string, line?: number | null, column?: number | null, resourceType?: string) => void) | undefined,
 *   onClose: () => void,
 * }} props
 */
export default function BundleSettingsPanel({ bundle, hasTarget = false, onOpenFile, onClose }) {
  const file = bundle.settings.file;
  const fileName = file ? file.split(/[\\/]/).pop() : "";
  const problemTotal = bundle.problems.errors + bundle.problems.warnings;
  const hasSettings = bundle.settings.sections.length > 0 || bundle.settings.alsoSet.length > 0;

  return (
    <aside
      aria-label={`Bundle ${bundle.label}`}
      data-overview-details={BUNDLE_BOX_ID}
      data-bundle-settings-panel=""
      className="flex max-h-[45%] min-h-0 shrink-0 flex-col gap-3 overflow-y-auto border-t border-line bg-panel p-4 @5xl:max-h-none @5xl:w-80 @5xl:border-l @5xl:border-t-0"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-muted">Bundle</div>
          <div className="truncate text-base font-semibold text-fg" title={bundle.label}>
            {bundle.label}
          </div>
        </div>
        <button
          type="button"
          aria-label="Close details"
          onClick={onClose}
          className="rounded-md px-1.5 text-sm text-muted hover:bg-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          ×
        </button>
      </div>
      {!hasTarget && (
        <div data-bundle-target-note className="text-xs leading-5 text-fg-soft">
          Pick a target to see its values.
        </div>
      )}
      {file && (
        <button
          type="button"
          onClick={() => onOpenFile?.(file, 1, undefined, "bundle")}
          data-overview-open-file
          className="max-w-full self-start break-all text-left text-xs text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {fileName}
        </button>
      )}
      {problemTotal > 0 && (
        <div data-bundle-problems-summary className="text-xs text-fg-soft">
          {wordsForProblems(bundle.problems)}. The Problems panel lists them.
        </div>
      )}
      {hasSettings ? (
        <SettingsList
          settings={bundle.settings}
          onOpenFile={(targetFile, line) => targetFile && onOpenFile?.(targetFile, line, undefined, "bundle")}
        />
      ) : (
        <div data-bundle-settings-empty className="text-xs leading-5 text-muted">
          No top-level bundle settings are set.
        </div>
      )}
    </aside>
  );
}
