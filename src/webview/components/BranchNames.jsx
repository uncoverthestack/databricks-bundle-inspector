// @ts-check
import { ChevronDown, GitBranch } from "lucide-react";
import { oldVersionWords } from "../../shared/comparedWith";
import { useKeptFocus } from "../hooks/useKeptFocus";

/** @typedef {import("../../shared/changesMessages").ComparedWith} ComparedWith */

const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";
/** Leads to another view: as heavy as "and 3 more", so it isn't passed over beside plain text. */
export const GO = `max-w-full rounded text-left text-[13px] font-medium text-link wrap-anywhere hover:text-link-active ${FOCUS}`;

/** A branch in a sentence. Its name can be any word: the icon says that it is a branch. No frame, which is for the ones that can be clicked. @param {{ name: string }} props */
export function BranchName({ name }) {
  return (
    // No flex: selected and copied, a sentence would break into a line before the name and one after it.
    <span title={name} data-branch-name className="inline-block max-w-full truncate align-bottom font-semibold text-fg">
      <GitBranch size={11} aria-hidden="true" className="mr-0.5 inline align-[-1px]" />
      {name}
    </span>
  );
}

/** Before a full stop or a comma: a name that fills its line keeps it beside it. @param {{ name: string, mark?: string }} props */
export const LastBranchName = ({ name, mark = "." }) => (
  <span className="inline-block max-w-full whitespace-nowrap pr-1 align-bottom">
    <BranchName name={name} />
    {mark}
  </span>
);

/**
 * What a list was opened for, as a button with the list behind it.
 * @param {{ words: string, isBranch: boolean, does: string, title: string, onClick: () => void } & Record<`data-${string}`, string>} props `does` is what clicking it does, for a screen reader.
 */
function Pick({ words, isBranch, does, title, onClick, ...data }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={`${words}: ${does}`}
      {...data}
      className={`inline-flex max-w-full items-center gap-1 rounded border border-line bg-widget px-1 align-middle text-[11px] font-medium leading-4 text-fg hover:border-line-strong hover:bg-hover ${FOCUS}`}
    >
      {isBranch && <GitBranch size={11} aria-hidden="true" className="shrink-0" />}
      <span className="truncate">{words}</span>
      <ChevronDown size={11} aria-hidden="true" className="shrink-0 text-muted" />
    </button>
  );
}

/**
 * Which branch the changes are on, and which one they are compared with. Each opens VS Code's own
 * list: one to check out another branch, one to compare with another.
 * @param {{ comparedWith: ComparedWith, onSwitch: () => void, onPick: () => void }} props
 */
export function Branches({ comparedWith, onSwitch, onPick }) {
  const { choice, branch, current, showsAhead } = comparedWith;
  const words = oldVersionWords(comparedWith);
  const isBranch = choice !== "lastCommit" && branch !== undefined;
  return (
    <dl className="my-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1">
      {current !== undefined && (
        <>
          <dt className="text-muted">You are on</dt>
          <dd className="min-w-0">
            <Pick words={current} isBranch does="switch to another branch" title={`${current}. Click to switch to another branch.`} onClick={onSwitch} data-you-are-on={current} />
          </dd>
        </>
      )}
      <dt className="text-muted">{showsAhead ? "Looking at" : "Compared with"}</dt>
      <dd className="min-w-0">
        <Pick
          words={isBranch ? branch : words}
          isBranch={isBranch}
          does="compare with another branch"
          title={`Compared with ${words}. Click to pick another branch.`}
          onClick={onPick}
          data-compared-with={words}
        />
      </dd>
    </dl>
  );
}

/** Across the top while the tab shows what another branch has: whose changes these are, and the way back. @param {{ comparedWith: ComparedWith, onBack: () => void }} props */
export function AheadStrip({ comparedWith: { branch, current }, onBack }) {
  const back = useKeptFocus();
  const name = branch ?? "another branch";
  return (
    <div data-ahead-strip className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-hover px-4 py-2 text-[13px] text-fg">
      <span role="status" className="min-w-0 max-w-full">
        Ahead on{" "}
        {current === undefined ? (
          <BranchName name={name} />
        ) : (
          <>
            <LastBranchName name={name} mark="," /> not on <BranchName name={current} /> yet
          </>
        )}
      </span>
      <button ref={back} type="button" data-back-to-own className={`ml-auto ${GO}`} onClick={onBack}>
        ‹ Back to your changes
      </button>
    </div>
  );
}
