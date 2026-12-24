/**
 * Dynamic value references with a hyphenated name and no backticks around it (#1124).
 * Databricks reads letters, numbers and underscores in a bare name; with a hyphen the whole
 * `{{...}}` is no reference to it. In most task fields it is then passed on as text, with no
 * message from validate, deploy or the run. In a condition and a loop's inputs deploy fails.
 *
 * Yes or no: is there a hyphen, and are the backticks missing. The name itself is copied into
 * the hint and never judged. Only these forms were run live (docs/checks.md).
 */
const BARE_OR_QUOTED = "(`[^`{}]+`|[\\w-]+)";
const FORMS: readonly { pattern: RegExp; names: readonly HyphenatedName["what"][] }[] = [
  { pattern: new RegExp(`^tasks\\.${BARE_OR_QUOTED}\\.values\\.${BARE_OR_QUOTED}$`), names: ["task key", "value key"] },
  { pattern: new RegExp(`^tasks\\.${BARE_OR_QUOTED}\\.(?:result_state|error_code|run_id|output\\.rows|output\\.table_name)$`), names: ["task key"] },
  { pattern: new RegExp(`^job\\.parameters\\.${BARE_OR_QUOTED}$`), names: ["job parameter"] },
  { pattern: new RegExp(`^input\\.${BARE_OR_QUOTED}$`), names: ["input key"] },
];

export interface HyphenatedName {
  what: "task key" | "value key" | "job parameter" | "input key";
  name: string;
}

export interface UnquotedReference {
  /** The reference without its spaces: `tasks.my-load.values.rows`. */
  written: string;
  /** With backticks around each name that needs them: ``tasks.`my-load`.values.rows``. */
  corrected: string;
  /** The names that need backticks, in order. */
  names: HyphenatedName[];
}

const needsBackticks = (name: string) => !name.startsWith("`") && name.includes("-");

/** The references in a text with a hyphenated name written without backticks, in order. */
export function unquotedReferences(text: string): UnquotedReference[] {
  return [...text.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].flatMap(([, written = ""]) => {
    for (const { pattern, names } of FORMS) {
      const parts = pattern.exec(written)?.slice(1);
      if (!parts) continue;
      const found = parts.flatMap((name, index) => (needsBackticks(name) ? [{ what: names[index]!, name }] : []));
      if (!found.length) return [];
      const corrected = written.split(/(`[^`]*`|\.)/).map((part) => (needsBackticks(part) ? `\`${part}\`` : part)).join("");
      return [{ written, corrected, names: found }];
    }
    return [];
  });
}
