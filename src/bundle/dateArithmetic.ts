import { suggestName } from "./nameSuggestion.js";

/**
 * Date arithmetic in a dynamic value reference (Beta, #1216): `{{(job.start_time - 1.day).iso_date}}`
 * is yesterday. Databricks works out one form only. A mistake inside that form is refused, and
 * anything that isn't in that form is passed on as text, with no message from validate, deploy or the run.
 *
 * Yes or no: a job's start or trigger time, or a job parameter, with a number added or taken away.
 * Anything else gets no finding. Each form was run live (docs/checks.md).
 */
const UNITS = ["year", "month", "week", "day", "hour", "minute"];
/** What can be read from a time. Each was run live after the parentheses. */
const ENDINGS = ["iso_date", "iso_datetime", "year", "month", "day", "hour", "minute", "second", "iso_weekday", "is_weekday", "timestamp_ms"];

/** A `{{...}}`, with at most another one inside it. */
const REFERENCE = /\{\{((?:[^{}]|\{\{[^{}]*\}\})*)\}\}/g;
/** What is shifted, a part read too early, the operator, and the rest. */
const SHIFTED = /^\(?\s*(job\.(?:start_time|trigger\.time|parameters\.\w+))(?:\.(\w+))?\s*([-+*/])\s*(.*)$/s;
/** The form Databricks reads as date arithmetic: it refuses a mistake in here. */
const READ = /^\(\s*[\w.]+\s*[-+]\s*(\w+(?:\.\w+)?)\s*\)\.(\w+)$/;
const RIGHT_AMOUNT = new RegExp(`^[1-9]\\d*\\.(?:${UNITS.join("|")})s?$`);
/** A whole number, its unit and the part to read, however they are joined. */
const LOOSE_REST = /^(\d+)\s*\.?\s*([A-Za-z]+)?\s*\)?\s*\.?\s*(?:\[?(\w+)\]?)?\s*\)?$/;
const WRITTEN_UNIT = new RegExp(`^\\d+\\s*\\.?\\s*(?:${UNITS.join("|")})s?\\b`, "i");

export const DATE_ARITHMETIC_EXAMPLE = "{{(job.start_time - 1.day).iso_date}}";

export interface DateArithmeticMistake {
  /** The whole reference, without spaces at its ends: `{{job.start_time - 1.day.iso_date}}`. */
  written: string;
  /** The form Databricks works out, when what is written leaves one clear reading. */
  corrected?: string;
  /** What deploy says about it. Without one, it is passed on as text. */
  refusal?: string;
  /** A job parameter can't be shifted, whatever the form. */
  parameter: boolean;
  /** The number comes from another reference. */
  nested: boolean;
}

const unitOf = (word: string) => UNITS.find((unit) => [unit, `${unit}s`].includes(word.toLowerCase()));
const endingOf = (word: string) => (ENDINGS.includes(word) ? word : suggestName(word, ENDINGS));

function correctedFrom(time: string, early: string | undefined, operator: string, rest: string): string | undefined {
  const [, amount = "", unit, late] = LOOSE_REST.exec(rest) ?? [];
  const number = amount.replace(/^0+/, "");
  if (!number || !"+-".includes(operator) || (unit !== undefined && !unitOf(unit))) return undefined;
  const written = late ?? early;
  const ending = written === undefined ? "iso_date" : endingOf(written);
  if (ending === undefined) return undefined;
  // "month - 1" is last month, and "iso_date - 1" is yesterday. One less than a second or a timestamp is neither.
  const guessed = unitOf(ending) ?? (["second", "timestamp_ms"].includes(ending) ? undefined : "day");
  const shift = unit?.toLowerCase() ?? (guessed && `${guessed}${number === "1" ? "" : "s"}`);
  return shift && `{{(${time} ${operator} ${number}.${shift}).${ending}}}`;
}

/** What deploy says about a mistake inside the form it reads; `""` when the ending is one we don't know. */
function refusalOf(isTime: boolean, amount: string, ending: string): string | undefined {
  if (!isTime) return "Date arithmetic is not supported for this reference";
  if (!RIGHT_AMOUNT.test(amount)) {
    const [number = "", unit] = amount.split(".");
    if (unit === undefined || !/^\d+$/.test(number)) return "A unit is required after the amount, such as 1.day";
    return unitOf(unit) === unit.toLowerCase().replace(/s$/, "") && unit === unit.toLowerCase()
      ? "The amount must be a positive integer without leading zeros."
      : `'${unit}' is not a supported unit`;
  }
  // Databricks may read a part we don't know yet, so only a near miss of a known one counts.
  return !ENDINGS.includes(ending) && endingOf(ending) !== undefined ? `'${ending}' is unknown.` : undefined;
}

/** The references in a text that shift a date in a way Databricks doesn't work out, in order. */
export function dateArithmeticMistakes(text: string): DateArithmeticMistake[] {
  return [...text.matchAll(REFERENCE)].flatMap(([, inside = ""]) => {
    const body = inside.trim();
    const [, base = "", early, operator = "", rest = ""] = SHIFTED.exec(body) ?? [];
    const nested = rest.startsWith("{{");
    const parameter = base.startsWith("job.parameters.");
    // A parameter's name can hold a hyphen, so only a written unit makes it a date.
    const [, amount, ending] = READ.exec(body) ?? [];
    if (!base || (parameter ? !WRITTEN_UNIT.test(rest) : amount === undefined && !nested && !/^-?\d/.test(rest))) return [];
    const refusal = amount === undefined || ending === undefined ? undefined : refusalOf(!parameter && early === undefined, amount, ending);
    if (amount !== undefined && refusal === undefined) return [];
    const corrected = parameter ? undefined : correctedFrom(base, early, operator, rest);
    return [{ written: `{{${body}}}`, parameter, nested, ...(corrected ? { corrected } : {}), ...(refusal ? { refusal } : {}) }];
  });
}
