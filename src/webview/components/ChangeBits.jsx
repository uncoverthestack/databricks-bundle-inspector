// @ts-check
import { ChevronDown, ChevronUp, Diff } from "lucide-react";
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
 * one means a problem was found. Where only a variable was edited, quiet words name it instead.
 * @param {{ mark: ChangeMark | undefined }} props
 */
export function ChangeBadge({ mark }) {
  if (!mark) return null;
  if (mark.count === 0 && mark.title === undefined) {
    if (!mark.via) return null;
    return (
      <span title={`Only changed ${mark.via}`} data-change-via className="max-w-[40%] shrink-0 truncate text-[10px] text-muted">
        {mark.via}
      </span>
    );
  }
  const words = mark.title ?? `${plural(mark.count, "change")}${mark.via ? `, and more ${mark.via}` : ""}`;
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

/** The old and the new file side by side. A real button: as a link it was missed. */
/** @param {{ file: string, words?: string, onOpen: (file: string) => void }} props */
export function OpenDiff({ file, words = "Open diff", onOpen }) {
  return (
    <button
      type="button"
      data-open-diff={file}
      title={`See the old and the new ${file} side by side`}
      onClick={() => onOpen(file)}
      className="inline-flex max-w-full shrink-0 items-center gap-1.5 self-start rounded-md border border-line-strong bg-widget px-2 py-1 text-left text-xs font-medium text-fg hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Diff size={13} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-all">{words}</span>
    </button>
  );
}

/**
 * Opens the rest of a list where it is. Heavier than the links around it, with an arrow, so it isn't
 * read as one more name.
 * @param {{ open: boolean, count: number, noun?: string, sayNoun?: boolean, onOpen: (open: boolean) => void } & Record<`data-${string}`, string | boolean | undefined>} props `noun` is what there are more of, read out by a screen reader, and shown with `sayNoun`.
 */
export function MoreButton({ open, count, noun = "", sayNoun = false, onOpen, ...data }) {
  const Arrow = open ? ChevronUp : ChevronDown;
  const words = open ? "Show fewer" : `and ${count} more`;
  return (
    <button
      type="button"
      {...data}
      data-more
      aria-expanded={open}
      {...(noun && !sayNoun ? { "aria-label": `${words} ${noun}` } : {})}
      onClick={() => onOpen(!open)}
      className="flex items-center gap-1 self-start rounded text-left text-xs font-semibold text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {words}
      {sayNoun && ` ${noun}`}
      <Arrow size={14} aria-hidden="true" className="shrink-0" />
    </button>
  );
}
