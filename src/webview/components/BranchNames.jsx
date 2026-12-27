// @ts-check
import { ChevronDown, GitBranch, GitCommitHorizontal, Tag } from "lucide-react";
import { checkedOut, comparedName, oldVersionWords } from "../../shared/comparedWith";
import { useKeptFocus } from "../hooks/useKeptFocus";

/** @typedef {import("../../shared/changesMessages").ComparedWith} ComparedWith */
/** @typedef {import("../../shared/comparedWith").CheckedOut["kind"]} Kind */

const ICONS = { branch: GitBranch, tag: Tag, commit: GitCommitHorizontal };

const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";
/** Leads to another view: as heavy as "and 3 more", so it isn't passed over beside plain text. */
export const GO = `max-w-full rounded text-left text-[13px] font-medium text-link wrap-anywhere hover:text-link-active ${FOCUS}`;

/** A branch in a sentence, or a tag or commit. Its name can be any word: the icon says what it is. No frame, which is for the ones that can be clicked. @param {{ name: string, kind?: Kind }} props */
export function BranchName({ name, kind = "branch" }) {
  const Icon = ICONS[kind];
  return (
    // No flex: selected and copied, a sentence would break into a line before the name and one after it.
    <span title={name} data-branch-name className="inline-block max-w-full truncate align-bottom font-semibold text-fg">
      <Icon size={11} aria-hidden="true" className="mr-0.5 inline align-[-1px]" />
      {name}
    </span>
  );
}

/** Before a full stop or a comma: a name that fills its line keeps it beside it. @param {{ name: string, kind?: Kind, mark?: string }} props */
export const LastBranchName = ({ name, kind = "branch", mark = "." }) => (
  <span className="inline-block max-w-full whitespace-nowrap pr-1 align-bottom">
    <BranchName name={name} kind={kind} />
    {mark}
  </span>
);

/**
 * What a list was opened for, as a button with the list behind it.
 * @param {{ words: string, kind: Kind | undefined, does: string, title: string, onClick: () => void } & Record<`data-${string}`, string>} props `does` is what clicking it does, for a screen reader.
 */
function Pick({ words, kind, does, title, onClick, ...data }) {
  const Icon = kind && ICONS[kind];
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={`${words}: ${does}`}
      {...data}
      className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded border border-line bg-widget px-1 align-middle text-[11px] font-medium leading-4 text-fg hover:border-line-strong hover:bg-hover ${FOCUS}`}
    >
      {Icon && <Icon size={11} aria-hidden="true" className="shrink-0" />}
      <span className="truncate">{words}</span>
      <ChevronDown size={11} aria-hidden="true" className="shrink-0 text-muted" />
    </button>
  );
}

/**
 * What the changes are on, a branch or else the tag or commit checked out, and which branch or tag
 * they are compared with. Each opens VS Code's own list: one to check out another branch, one to
 * compare with another branch or tag.
 * @param {{ comparedWith: ComparedWith, onSwitch: () => void, onPick: () => void }} props
 */
export function Branches({ comparedWith, onSwitch, onPick }) {
  const { choice, showsAhead } = comparedWith;
  const on = checkedOut(comparedWith);
  const words = oldVersionWords(comparedWith);
  const other = choice === "lastCommit" ? undefined : comparedName(comparedWith);
  return (
    <dl className="my-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1">
      {on && (
        <>
          <dt className="text-muted">You are on</dt>
          <dd className="flex min-w-0 items-center gap-1">
            <Pick
              words={on.name}
              kind={on.kind}
              does={on.kind === "branch" ? "switch to another branch" : "switch to a branch"}
              title={`${on.name}. Click to switch to ${on.kind === "branch" ? "another" : "a"} branch.`}
              onClick={onSwitch}
              data-you-are-on={on.name}
            />
            {on.kind !== "branch" && <span className="shrink-0 text-muted">· no branch</span>}
          </dd>
        </>
      )}
      <dt className="text-muted">{showsAhead ? "Looking at" : "Compared with"}</dt>
      <dd className="min-w-0">
        <Pick
          words={other?.name ?? words}
          kind={other?.kind}
          does="compare with another branch or tag"
          title={`Compared with ${words}. Click to pick another branch or tag.`}
          onClick={onPick}
          data-compared-with={words}
        />
      </dd>
    </dl>
  );
}

/** Across the top while the tab shows what another branch or tag has: whose changes these are, and the way back. @param {{ comparedWith: ComparedWith, onBack: () => void }} props */
export function AheadStrip({ comparedWith, onBack }) {
  const back = useKeptFocus();
  const other = comparedName(comparedWith) ?? { name: "another branch", kind: "branch" };
  const on = checkedOut(comparedWith);
  return (
    <div data-ahead-strip className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-hover px-4 py-2 text-[13px] text-fg">
      <span role="status" className="min-w-0 max-w-full">
        Ahead on{" "}
        {on === undefined ? (
          <BranchName {...other} />
        ) : (
          <>
            <LastBranchName {...other} mark="," /> not on <BranchName {...on} /> yet
          </>
        )}
      </span>
      <button ref={back} type="button" data-back-to-own className={`ml-auto ${GO}`} onClick={onBack}>
        ‹ Back to your changes
      </button>
    </div>
  );
}
