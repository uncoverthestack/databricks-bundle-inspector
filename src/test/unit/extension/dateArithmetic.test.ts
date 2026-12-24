import { describe, expect, test } from "@jest/globals";
import { dateArithmeticMistakes } from "../../../bundle/dateArithmetic.js";

/** Each form was run live, twice: Databricks CLI v1.33.0, serverless, 2026-12-24 (#1216, docs/checks.md). */
const YESTERDAY = "{{(job.start_time - 1.day).iso_date}}";
const only = (text: string) => {
  const found = dateArithmeticMistakes(text);
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe("date arithmetic in a reference", () => {
  test.each([
    YESTERDAY,
    "{{(job.start_time-1.day).iso_date}}",
    "{{ ( job.start_time - 1.day ).iso_date }}",
    "{{(job.trigger.time + 2.weeks).iso_datetime}}",
    "day={{(job.start_time - 1.day).iso_date}}/x",
    ...["year", "month", "week", "day", "hour", "minute"].flatMap((unit) => [`{{(job.start_time - 1.${unit}).iso_datetime}}`, `{{(job.start_time - 1.${unit}s).iso_datetime}}`]),
    ...["iso_date", "iso_datetime", "year", "month", "day", "hour", "minute", "second", "iso_weekday", "is_weekday", "timestamp_ms"].map((end) => `{{(job.start_time - 1.day).${end}}}`),
  ])("near miss: %s was worked out", (text) => {
    expect(dateArithmeticMistakes(text)).toEqual([]);
  });

  test.each([
    ["{{(job.start_time - 1day).iso_date}}", "A unit is required after the amount, such as 1.day", YESTERDAY],
    ["{{(job.start_time - 1).iso_date}}", "A unit is required after the amount, such as 1.day", YESTERDAY],
    ["{{(job.start_time - day).iso_date}}", "A unit is required after the amount, such as 1.day", undefined],
    ["{{(job.start_time - 1.quarter).iso_date}}", "'quarter' is not a supported unit", undefined],
    ["{{(job.start_time - 1.Day).iso_date}}", "'Day' is not a supported unit", YESTERDAY],
    ["{{(job.start_time - 1.DAYS).iso_date}}", "'DAYS' is not a supported unit", "{{(job.start_time - 1.days).iso_date}}"],
    ["{{(job.start_time - 01.day).iso_date}}", "The amount must be a positive integer without leading zeros.", YESTERDAY],
    ["{{(job.start_time - 1.day).isodate}}", "'isodate' is unknown.", YESTERDAY],
    ["{{(job.start_time.iso_date - 1.day).iso_date}}", "Date arithmetic is not supported for this reference", YESTERDAY],
    ["{{(job.parameters.d - 1.day).iso_date}}", "Date arithmetic is not supported for this reference", undefined],
  ])("%s was refused by deploy", (text, refusal, corrected) => {
    const found = only(text);
    expect([found.written, found.refusal, found.corrected]).toEqual([text, refusal, corrected]);
  });

  test.each([
    ["{{job.start_time - 1.day.iso_date}}", YESTERDAY],
    ["{{(job.start_time - 1.day)}}", YESTERDAY],
    ["{{job.start_time - 1.day}}", YESTERDAY],
    ["{{job.start_time.iso_date - 1.day}}", YESTERDAY],
    ["{{job.start_time.iso_date - 1}}", YESTERDAY],
    ["{{(job.start_time.iso_date - 1.day)}}", YESTERDAY],
    ["{{(job.start_time - 1 day).iso_date}}", YESTERDAY],
    ["{{(job.start_time - 1.day)iso_date}}", YESTERDAY],
    ["{{(job.start_time - 1.day) .iso_date}}", YESTERDAY],
    ["{{(job.start_time - 1.day).[iso_date]}}", YESTERDAY],
    ["{{job.trigger.time - 1.day.iso_date}}", "{{(job.trigger.time - 1.day).iso_date}}"],
    ["{{job.start_time.day - 1}}", "{{(job.start_time - 1.day).day}}"],
    ["{{(job.start_time - 1.day - 1.hour).iso_date}}", undefined],
    ["{{(job.start_time - 1.5.days).iso_date}}", undefined],
    ["{{(job.start_time * 2.day).iso_date}}", undefined],
    ["{{(job.start_time / 2.day).iso_date}}", undefined],
    ["{{(job.start_time - -1.day).iso_date}}", undefined],
    ["{{(job.start_time - {{job.parameters.n}}.days).iso_date}}", undefined],
    ["{{job.parameters.d - 1.day}}", undefined],
    ["{{(job.parameters.d - 1.day)}}", undefined],
  ])("%s was passed on as text", (text, corrected) => {
    const found = only(text);
    expect([found.written, found.refusal, found.corrected]).toEqual([text, undefined, corrected]);
  });

  test("a part of a date with a bare number suggests that part's unit, and more than one of it", () => {
    expect(only("{{job.start_time.month - 1}}").corrected).toBe("{{(job.start_time - 1.month).month}}");
    expect(only("{{job.start_time - 7}}").corrected).toBe("{{(job.start_time - 7.days).iso_date}}");
    expect(only("{{job.start_time.timestamp_ms - 1000}}").corrected).toBeUndefined();
  });

  test("every suggestion is itself a form that was worked out", () => {
    const written = ["{{job.start_time - 1.day.iso_date}}", "{{job.start_time.month - 1}}", "{{job.start_time - 7}}", "{{(job.start_time - 1.DAYS).isodate}}", "{{job.trigger.time.hour + 2}}"];
    for (const text of written) expect(dateArithmeticMistakes(only(text).corrected!)).toEqual([]);
  });

  test("each mistake in a text is found, in order, with the reference as written", () => {
    expect(dateArithmeticMistakes(`a={{ job.start_time - 1.day }} b=${YESTERDAY} c={{(job.start_time - 2day).iso_date}}`).map(({ written }) => written))
      .toEqual(["{{job.start_time - 1.day}}", "{{(job.start_time - 2day).iso_date}}"]);
  });

  test.each([
    ["a plain time", "{{job.start_time.iso_date}}"],
    ["a word after a hyphen", "{{job.start_time.iso-date}}"],
    ["a hyphen in a parameter's name, which needs backticks instead", "{{job.parameters.run-2}} {{job.parameters.run-1d}}"],
    ["another reference with a number", "{{tasks.load.values.n - 1}} {{input - 1}} {{job.id - 1}}"],
    ["a part to read that we don't know", "{{(job.start_time - 1.day).epoch}}"],
    ["a variable that isn't resolved yet", "{{(job.start_time - ${var.n}.days).iso_date}}"],
    ["a time that wasn't run live", "{{job.trigger.table_update.commit_timestamp - 1.day}}"],
    ["text outside a reference", "job.start_time - 1.day {{job.id}} - 1"],
    ["broken braces", "{{job.start_time - 1.day} {{{{}}}} {{"],
  ])("near miss: %s", (_case, text) => {
    expect(dateArithmeticMistakes(text)).toEqual([]);
  });

  test("a long text of open braces and spaces is read quickly", () => {
    const start = performance.now();
    for (const text of ["{{".repeat(20_000), `{{job.start_time${" ".repeat(50_000)}x}}`, `{{(job.start_time - 1${".1".repeat(20_000)}).iso_date}}`]) dateArithmeticMistakes(text);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
