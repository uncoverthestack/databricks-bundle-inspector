// @ts-check
import { Before } from "./ChangeBits";
import { UI_COLOR } from "../lib/vscodeTheme";

/**
 * A task only the old version has, in the frame of the task details (issue 1145). Its files and
 * settings are not listed: the old ones aren't on disk, so each would look missing.
 * @param {{ name: string, type?: string | undefined, onClose: () => void, children: import("react").ReactNode }} props
 */
export default function RemovedTask({ name, type, onClose, children }) {
  return (
    <aside
      aria-label={`Removed task ${name}`}
      data-removed-task={name}
      className="flex w-[400px] shrink-0 flex-col overflow-hidden border-l border-line"
      style={{ backgroundColor: UI_COLOR.panel }}
    >
      <div className="flex items-start justify-between border-b border-line px-5 pb-4 pt-5">
        <div className="min-w-0">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Task</div>
          <div className="truncate text-[17px] font-semibold leading-tight" title={name}>
            <Before>{name}</Before>
          </div>
          {type && (
            <div className="mt-3 flex">
              <span className="rounded-md border border-line bg-widget px-2 py-0.5 text-[11px] text-fg-soft">{type}</span>
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="Close details"
          onClick={onClose}
          className="mt-0.5 flex h-7 w-7 items-center justify-center rounded-full text-xs text-muted transition hover:bg-hover hover:text-fg-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          ✕
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-5 overflow-auto p-5">
        <div className="text-xs text-fg-soft">Only in the old version.</div>
        {children}
      </div>
    </aside>
  );
}
