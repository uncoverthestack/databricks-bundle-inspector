// The one reading of `{{name}}` in SQL, shared by the preview and the checks (#829). What the
// SQL around it means is decided by each of them.

/** One `{{...}}` in SQL text. */
export interface SqlPlaceholder {
  /** 0-based offsets in the text (columns, for one line): `end` is just after the closing braces. */
  start: number;
  end: number;
  /** The text between the braces, without padding spaces. */
  name: string;
  /** Padded with a tab or other whitespace that is not a space: never filled. */
  badPadding: boolean;
}

const PLACEHOLDER = /\{\{([ \t]*)([^{}\s]+)([ \t]*)\}\}/g;

/** Every `{{name}}` in the text. */
export function placeholdersIn(line: string): SqlPlaceholder[] {
  return [...line.matchAll(PLACEHOLDER)].map(toPlaceholder);
}

function toPlaceholder(match: RegExpMatchArray): SqlPlaceholder {
  return {
    start: match.index!,
    end: match.index! + match[0].length,
    name: match[2]!,
    badPadding: /[^ ]/.test(match[1]! + match[3]!),
  };
}

/** The `{{name}}` that starts exactly at `offset`, if one does. */
export function placeholderAt(text: string, offset: number): SqlPlaceholder | undefined {
  const sticky = new RegExp(PLACEHOLDER.source, "y");
  sticky.lastIndex = offset;
  const match = sticky.exec(text);
  return match ? toPlaceholder(match) : undefined;
}
