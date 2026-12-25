// @ts-check
import { GitBranch } from "lucide-react";
import { oldVersionWords, versusWords } from "../../shared/comparedWith";
import { cannotCompareWords } from "../../bundle/diff/words/compareWords";

/** @typedef {import("../../shared/changesMessages").ChangesMessage} ChangesMessage */
/** @typedef {import("../../shared/changesMessages").CompareChoice} CompareChoice */

const BUTTON =
  "rounded-md border border-line bg-widget px-2.5 py-1 text-xs font-medium text-fg hover:border-line-strong hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

/** @param {ChangesMessage["comparedWith"]} comparedWith @returns {Record<CompareChoice, string>} */
const offerWords = ({ startBranch }) => ({
  start: `Compare with ${startBranch}`,
  branch: "Another branch…",
  lastCommit: "Last commit",
});

/** What went wrong, in words. Nothing while a comparison is running. */
/** @param {ChangesMessage} message @returns {import("../../bundle/diff/words/compareWords").CannotCompareWords | undefined} */
function wordsOf(message) {
  if (message.state === "cannotCompare") return cannotCompareWords(message.reason, message.comparedWith);
  if (message.state === "failed") return { title: "The inspector couldn't finish the comparison.", next: "This is a fault in the inspector, not in the bundle.", message: message.message, offers: [] };
  return undefined;
}

/**
 * Why there is no comparison, or no newer one, and what to do about it. `asRow` stands above the
 * last comparison that worked; without it, this is all the tab shows.
 * @param {{
 *   message: ChangesMessage,
 *   asRow?: boolean,
 *   onCompareWith: (choice: CompareChoice, branch?: string) => void,
 *   onCompareAgain: () => void,
 *   onOpenLocation: (location: import("../../bundle/diff/bundleDiff").DiffLocation) => void,
 * }} props
 */
export default function CompareMessage({ message, asRow = false, onCompareWith, onCompareAgain, onOpenLocation }) {
  const words = wordsOf(message);
  if (!words) {
    return asRow ? null : (
      <div role="status" data-compare-state={message.state} className="flex flex-1 items-center justify-center p-6 text-sm text-fg-soft">
        {versusWords(message.comparedWith) ? `Comparing with ${oldVersionWords(message.comparedWith)}…` : "Comparing…"}
      </div>
    );
  }
  const { title, next, message: own, location, offers, branches = [] } = words;
  const offered = offerWords(message.comparedWith);
  const content = (
    <>
      {asRow ? (
        <div className="wrap-anywhere">
          Still showing the last comparison. {title} <span className="text-fg-soft">{next}</span>
        </div>
      ) : (
        <>
          <div className="wrap-anywhere text-sm font-semibold text-fg">{title}</div>
          <div className="text-xs leading-5 text-fg-soft">{next}</div>
        </>
      )}
      {own && <div className="max-h-40 max-w-full overflow-auto whitespace-pre-wrap font-mono text-[11px] text-fg-soft wrap-anywhere">{own}</div>}
      {location && (
        <button type="button" onClick={() => onOpenLocation(location)} className="max-w-full self-start break-all text-left text-xs text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          {location.file}:{location.line}
        </button>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        {branches.map((name) => (
          <button key={`branch ${name}`} type="button" data-compare-with-branch={name} className={`${BUTTON} inline-flex max-w-full items-center gap-1.5`} onClick={() => onCompareWith("branch", name)}>
            <GitBranch size={13} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{name}</span>
          </button>
        ))}
        {offers.map((choice) => (
          <button key={choice} type="button" data-compare-with={choice} className={BUTTON} onClick={() => onCompareWith(choice)}>
            {offered[choice]}
          </button>
        ))}
        {branches.length === 0 && (
          <button type="button" data-compare-again className={BUTTON} onClick={onCompareAgain}>
            Compare again
          </button>
        )}
      </div>
    </>
  );
  if (asRow) {
    return (
      <div role="status" data-compare-state={message.state} className="flex shrink-0 flex-col gap-1 border-b border-warning/40 bg-warning/10 px-4 py-2 text-xs text-fg">
        {content}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
      <div role="status" data-compare-state={message.state} className="flex max-w-xl flex-col gap-2">
        {content}
      </div>
    </div>
  );
}
