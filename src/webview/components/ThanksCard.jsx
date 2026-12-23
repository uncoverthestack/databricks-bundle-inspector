// @ts-check
import { X } from "lucide-react";

/**
 * The year-end thank-you (issue 1132): a card at the bottom of the overview's side panel, or
 * one line above the folded settings in a narrow panel. The words hold before and after New Year.
 * @param {{ onClose: () => void }} props
 */
export default function ThanksCard({ onClose }) {
  return (
    <div
      role="note"
      aria-label="Thank you"
      data-thanks-card
      className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-1 text-xs leading-[18px] @5xl:order-last @5xl:mx-4 @5xl:mb-4 @5xl:mt-auto @5xl:items-start @5xl:gap-2.5 @5xl:rounded-lg @5xl:border @5xl:bg-widget @5xl:py-3 @5xl:pl-3 @5xl:pr-2"
    >
      <span aria-hidden="true" className="shrink-0 text-sm @5xl:text-lg @5xl:leading-5">
        🎉
      </span>
      <div className="min-w-0 flex-1 text-fg">
        Thanks for using Bundle Inspector in 2026.
        <div className="hidden text-muted @5xl:block">Here&apos;s to 2027.</div>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close the thank-you note"
        title="Close"
        className="flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}
