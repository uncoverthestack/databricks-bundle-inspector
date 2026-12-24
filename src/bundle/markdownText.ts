import { withVisibleDirectionControls } from "./visibleText.js";

/**
 * Bundle text (names, messages, values) for the review reports, which people paste into
 * GitHub or GitLab. Shown as the text it is: never a link, an image, HTML or emphasis, and
 * never a mention that notifies someone (#473).
 */

/** `@name` and `@org/team` with a zero-width space after the `@`, so they notify no one. */
export function withoutMentions(text: string): string {
  return text.replace(/@(?=[\w-])/g, "@​");
}

/**
 * Web addresses with a zero-width space where GitHub would start a link: after the `:` of
 * `http:`/`https:` (any letter case) and before the `.` of `www.`. Checked with GitHub's own
 * Markdown renderer (`POST /markdown`, gfm): `https://example.com` and `www.example.com` become
 * links, `https:` + U+200B + `//example.com` and `www` + U+200B + `.example.com` stay text.
 * Emails need nothing here: {@link withoutMentions} already breaks them after the `@`.
 */
export function withoutAutolinks(text: string): string {
  return text.replace(/\b(https?):(?=\/\/)/gi, "$1:​").replace(/\b(www)(?=\.)/gi, "$1​");
}

/**
 * `#12` with a zero-width space after the `#`, so GitHub doesn't link it to an issue or pull
 * request. Checked with GitHub's renderer: a backslash before the `#` still links, the space
 * doesn't. `owner/repository#12` and `user#12` can be links to another repository, and `GH-12` is
 * the same as `#12`.
 */
export function withoutIssueReferences(text: string): string {
  return text.replace(/#(?=\d)/g, "#\u200b").replace(/\b(GH)-(?=\d)/gi, "$1\u200b-");
}

/**
 * GitHub shows `$x^2$` and `$$x$$` as a formula, also with a backslash before the `$`. With a zero-width
 * space on both sides of it, it stays text. `${var.a}.${var.b}` never becomes a formula, so it is left as it is.
 * Two of the bundle's own `$${var.a}` on a line can.
 */
export function withoutFormulas(text: string): string {
  return text.replace(/\$(?!\{)/g, "\u200b$$\u200b");
}

/**
 * The name prefix the CLI gives a resource in development mode, `[dev <user name>]`, as
 * `[development]`, so a copied review doesn't carry the user's name. The bundle report has
 * always done this.
 */
export function withoutDevUser(text: string): string {
  // `[` is left out of the name too, so text with many `[dev ` and no `]` stays linear (CodeQL).
  return text.replace(/\[dev [^[\]]+\]/g, "[development]");
}

/** HTML and Markdown escaped, on one line. `|` too, for table cells. Not for code spans, which show text as it is. */
export function escapeMarkdown(text: string): string {
  return withoutFormulas(withoutIssueReferences(withoutAutolinks(
    withoutMentions(
      withVisibleDirectionControls(text)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        // `~` too: GitHub shows `~text~` and `~~text~~` struck through.
        .replace(/[\\`*_[\]~]/g, "\\$&")
        .replaceAll("|", "\\|")
        .replace(/\r\n?|\n/g, " "),
    ),
  )));
}

/** Inline code on one line. Table cells need a GFM pipe escape; prose code spans do not. */
export function markdownCode(text: string, { tableCell = true }: { tableCell?: boolean } = {}): string {
  // GFM consumes a backslash before a table pipe even inside a code span. Other
  // backslashes are literal code and must remain unchanged (e.g. Windows paths).
  const flat = Array.from(text.replace(/\r\n?|\n/g, " "), (character) =>
    tableCell && character === "|" ? "\\|" : character,
  ).join("");
  const runs = flat.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  // CommonMark removes one space from both ends when the content is not all spaces.
  // Pad such values so their own leading and trailing spaces survive rendering.
  const needsPadding = runs.length > 0 || (flat.startsWith(" ") && flat.endsWith(" ") && /[^ ]/.test(flat));
  return needsPadding ? `${fence} ${flat} ${fence}` : `${fence}${flat}${fence}`;
}
