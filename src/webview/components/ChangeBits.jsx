// @ts-check
import { Diff } from "lucide-react";
import { plural } from "../lib/changeWords";

/** @typedef {import("../lib/bundleChanges").ChangeMark} ChangeMark */

/** Old text: red and struck through. A real <del>, so a screen reader can say so too. */
/** @param {{ children: import("react").ReactNode }} props */
export function Before({ children }) {
  return <del className="text-gone decoration-1">{children}</del>;
}

/** New text: green. With a + where nothing old stands next to it, so it never rests on the colour alone. */
/** @param {{ children: import("react").ReactNode, plus?: boolean | undefined }} props */
export function After({ children, plus }) {
  return (
    <ins className="text-added no-underline">
      {plus && "+ "}
      {children}
    </ins>
  );
}

/** @param {{ before?: string | undefined, after?: string | undefined }} props */
export function OldNew({ before, after }) {
  return (
    <>
      {before !== undefined && <Before>{before}</Before>}
      {before !== undefined && after !== undefined && <span className="text-muted" role="img" aria-label="is now"> → </span>}
      {after !== undefined && <After plus={before === undefined}>{after}</After>}
    </>
  );
}

/** A name that may be new or gone. */
/** @param {{ name: string, mark?: Pick<ChangeMark, "isNew" | "gone"> | undefined }} props */
export function MarkedName({ name, mark }) {
  if (mark?.gone) return <Before>{name}</Before>;
  return mark?.isNew ? <After plus>{name}</After> : name;
}

/**
 * How many changes, in the shape of the problem badge. Never the inspector's warning sign: that
 * one means a problem was found.
 * @param {{ mark: ChangeMark | undefined }} props
 */
export function ChangeBadge({ mark }) {
  if (!mark || (mark.count === 0 && mark.title === undefined)) return null;
  const words = mark.title ?? plural(mark.count, "change");
  return (
    <span
      title={words}
      role="img"
      aria-label={words}
      data-change-badge={mark.count}
      className="flex h-5 shrink-0 items-center gap-1 rounded-full border border-line-strong px-1.5 text-[10px] font-semibold text-fg-strong"
    >
      <Diff size={11} strokeWidth={2.2} aria-hidden="true" className="text-fg-soft" />
      {mark.count > 0 && mark.count}
    </span>
  );
}

/** What a deploy may do, or what is left to fix, in words. */
/** @param {{ words: string | undefined }} props */
export function ChangeTag({ words }) {
  if (!words) return null;
  return (
    <span data-change-tag className="flex h-5 shrink-0 items-center rounded-full border border-warning/60 px-2 text-[10px] text-fg">
      {words}
    </span>
  );
}
