/**
 * What Databricks runs for a SQL file task's `{{name}}` text parameters. Tested by running
 * jobs on a serverless SQL warehouse, Databricks CLI v1.30.0, 2026-12-04, 2 runs each
 * (scripts/stress-sql-parameters.cases.json):
 *
 * - A passed value goes in single quotes, with `\` and `'` escaped by a backslash.
 * - Spaces may pad the name, a tab may not. The name may hold `-` and `.`.
 * - Names are case sensitive. Comments and strings are filled too.
 * - A job parameter's value is used over a task parameter's of the same name.
 * - References such as `{{job.id}}` written in the file are not filled. Passed through a
 *   parameter, they are filled when the job runs.
 */
import { classifyValue } from "./parameterValues.js";

/** One value a task passes to its SQL file. */
export interface SqlPreviewValue {
  /** As written in the bundle, after the target's variables. */
  value: string;
  /** Where it comes from, in words: "task parameter", "job parameter". */
  source: string;
  /** Set from a job parameter, so "Run now" can change it. */
  fromJobParameter?: boolean;
}

/** One `{{...}}` in a line of SQL. */
export interface SqlPlaceholder {
  /** 0-based columns: `end` is just after the closing braces. */
  start: number;
  end: number;
  /** The text between the braces, without padding spaces. */
  name: string;
  /** Padded with a tab or other whitespace that is not a space: never filled. */
  badPadding: boolean;
}

const PLACEHOLDER = /\{\{([ \t]*)([^{}\s]+)([ \t]*)\}\}/g;

/** Every `{{name}}` in the line. */
export function placeholdersIn(line: string): SqlPlaceholder[] {
  return [...line.matchAll(PLACEHOLDER)].map((match) => ({
    start: match.index!,
    end: match.index! + match[0].length,
    name: match[2]!,
    badPadding: /[^ ]/.test(match[1]! + match[3]!),
  }));
}

/** References Databricks fills only when the job runs, by the start of what is inside the braces. */
const RUN_TIME_LABELS: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
  [/^job\.parameters\.(.+)$/, (m) => `job parameter ${m[1]}`],
  [/^job\.start_time\b/, () => "job start time"],
  [/^job\.trigger\.time\b/, () => "trigger time"],
  [/^job\.trigger\b/, () => "trigger details"],
  [/^job\.run_id$/, () => "job run ID"],
  [/^job\.repair_count$/, () => "repair count"],
  [/^job\.id$/, () => "job ID"],
  [/^job\.name$/, () => "job name"],
  [/^task\.run_id$/, () => "task run ID"],
  [/^task\.execution_count$/, () => "execution count"],
  [/^task\.(name|notebook_path)$/, () => "task details"],
  [/^tasks\.([^.]+)\.values\./, (m) => `value set by task ${m[1]}`],
  [/^tasks\.([^.]+)\.output\.first_row/, (m) => `first row of task ${m[1]}`],
  [/^tasks\.([^.]+)\.output\./, (m) => `output of task ${m[1]}`],
  [/^tasks\.([^.]+)\./, (m) => `result of task ${m[1]}`],
  [/^input\b/, () => "for-each item"],
  [/^backfill\./, () => "backfill date"],
  [/^workspace\./, () => "workspace details"],
  [/^\(/, () => "date calculation"],
];

/** Names Databricks gives to its own references; written straight in a SQL file they stay as text. */
const REFERENCE_NAMESPACE = /^(job|task|tasks|workspace|backfill|input)\b|^\(/;
/** Older reference names the docs list as deprecated. */
const DEPRECATED_REFERENCES = new Set(["job_id", "run_id", "start_date", "start_time", "task_retry_count", "parent_run_id", "task_key"]);

/**
 * Whether `{{name}}` looks like one of Databricks' own references. Tested on 70 names
 * (2026-12-04): written in a SQL file they are never filled; a parameter with the same name
 * fills them with its own value, and changes nothing anywhere else.
 */
export function isReferenceName(name: string): boolean {
  return REFERENCE_NAMESPACE.test(name) || DEPRECATED_REFERENCES.has(name);
}

/** The run-time reference a value holds, such as `{{job.start_time.iso_date}}`, and a label for it. */
export function runTimeReference(value: string): { reference: string; label: string } | undefined {
  const match = /\{\{\s*([^{}]+?)\s*\}\}/.exec(value);
  if (!match) return undefined;
  for (const [pattern, label] of RUN_TIME_LABELS) {
    const found = match[1]!.match(pattern);
    if (found) return { reference: match[0], label: label(found) };
  }
  return { reference: match[0], label: "run-time value" };
}

/** The value as Databricks pastes it in: single quotes, `\` and `'` escaped. */
export function quoteValue(value: string): string {
  return `'${value.replace(/[\\']/g, (ch) => `\\${ch}`)}'`;
}

export type PlaceholderPreview =
  | { kind: "filled"; text: string; value: SqlPreviewValue }
  | { kind: "run_time"; text: string; value: SqlPreviewValue; reference: string; label: string }
  | { kind: "variable"; text: string; value: SqlPreviewValue; variable: string }
  | { kind: "not_passed" }
  | { kind: "reference_in_file" }
  | { kind: "bad_padding" };

/** What one `{{name}}` becomes. */
export function previewPlaceholder(placeholder: SqlPlaceholder, values: ReadonlyMap<string, SqlPreviewValue>): PlaceholderPreview {
  if (placeholder.badPadding) return { kind: "bad_padding" };
  const value = values.get(placeholder.name);
  if (!value) return isReferenceName(placeholder.name) ? { kind: "reference_in_file" } : { kind: "not_passed" };
  const resolved = classifyValue(value.value);
  switch (resolved.state) {
    case "unresolved":
      // Only a variable is read from the text; an unknown job parameter stays a reference.
      if (resolved.reason === "variable") return { kind: "variable", text: `‹variable ${resolved.variable}›`, value, variable: resolved.variable };
      break;
    case "known":
      return { kind: "filled", text: quoteValue(resolved.value), value };
  }
  const runTime = runTimeReference(value.value)!;
  return { kind: "run_time", text: `‹${runTime.label}›`, value, ...runTime };
}

/** The text with every `{{name}}` Databricks fills replaced as it would be; the rest as written. */
export function previewText(text: string, values: ReadonlyMap<string, SqlPreviewValue>): string {
  return text
    .split("\n")
    .map((line) => {
      let out = "";
      let at = 0;
      for (const placeholder of placeholdersIn(line)) {
        const preview = previewPlaceholder(placeholder, values);
        out += line.slice(at, placeholder.start) + ("text" in preview ? preview.text : line.slice(placeholder.start, placeholder.end));
        at = placeholder.end;
      }
      return out + line.slice(at);
    })
    .join("\n");
}

/**
 * The values for each for-each item, when the inputs are written in the bundle as a JSON list.
 * Only a value that is exactly `{{input}}` or `{{input.key}}` is filled. Tested live
 * (2026-12-04): strings as written; whole numbers inside objects arrive as `1.0`. Other
 * items (numbers in a plain list, booleans, nested values) were not tested, so they stay
 * as the run-time placeholder.
 */
export function forEachItemValues(
  values: ReadonlyMap<string, SqlPreviewValue>,
  inputs: string | undefined,
): Array<Map<string, SqlPreviewValue>> | undefined {
  if (inputs === undefined) return undefined;
  let items: unknown;
  try {
    items = JSON.parse(inputs);
  } catch {
    return undefined;
  }
  if (!Array.isArray(items) || items.length === 0) return undefined;
  return items.map((item) => {
    const filled = new Map(values);
    for (const [name, value] of values) {
      const match = /^\{\{\s*input(?:\.([^{}\s]+))?\s*\}\}$/.exec(value.value);
      if (!match) continue;
      const key = match[1];
      const raw = key === undefined ? item : typeof item === "object" && item !== null && !Array.isArray(item) ? (item as Record<string, unknown>)[key] : undefined;
      const text = typeof raw === "string" && (key !== undefined || typeof item === "string")
        ? raw
        : key !== undefined && typeof raw === "number" && Number.isInteger(raw)
          ? `${raw}.0`
          : undefined;
      if (text !== undefined) filled.set(name, { ...value, value: text, source: `${value.source}, for-each item` });
    }
    return filled;
  });
}
