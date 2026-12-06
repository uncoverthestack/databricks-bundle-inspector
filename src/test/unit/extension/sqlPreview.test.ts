import { describe, expect, it } from "@jest/globals";
import { forEachItemValues, isReferenceName, runTimeReference, placeholdersIn, previewPlaceholder, previewText, quoteValue, type SqlPreviewValue } from "../../../bundle/sqlPreview.js";

// Each case matches a query text Databricks returned for a job run (Databricks CLI v1.30.0,
// 2026-12-04, scripts/stress-sql-parameters.cases.json).
const values = (entries: Record<string, string>) =>
  new Map<string, SqlPreviewValue>(Object.entries(entries).map(([name, value]) => [name, { value, source: "task parameter" }]));

describe("SQL {{name}} preview", () => {
  it.each([
    ["passed value is quoted", "SELECT {{v}} AS n;", { v: "system" }, "SELECT 'system' AS n;"],
    ["quote is escaped with a backslash", "SELECT {{v}} AS n;", { v: "O'Brien" }, "SELECT 'O\\'Brien' AS n;"],
    ["backslash is escaped", "SELECT {{v}} AS n;", { v: "a\\b" }, "SELECT 'a\\\\b' AS n;"],
    ["empty value", "SELECT {{v}} AS n;", { v: "" }, "SELECT '' AS n;"],
    ["spaces inside the braces are filled", "SELECT {{ v }} AS n;", { v: "x" }, "SELECT 'x' AS n;"],
    ["tab inside the braces is not filled", "SELECT {{\tv\t}} AS n;", { v: "x" }, "SELECT {{\tv\t}} AS n;"],
    ["dash and dot names", "SELECT {{my-cat}}, {{a.b}};", { "my-cat": "x", "a.b": "y" }, "SELECT 'x', 'y';"],
    ["case sensitive", "SELECT '{{v}}';", { V: "x" }, "SELECT '{{v}}';"],
    ["not passed stays", "SELECT {{v}};", {}, "SELECT {{v}};"],
    ["filled in comments and strings", "SELECT 'x{{v}}y'; -- {{v}}", { v: "s" }, "SELECT 'x's'y'; -- 's'"],
    ["references in the file stay", "SELECT '{{job.id}}', '{{task.name}}';", {}, "SELECT '{{job.id}}', '{{task.name}}';"],
    ["adjacent and extra braces", "SELECT {{v}}{{w}}, '{' || {{{v}}};", { v: "a", w: "b" }, "SELECT 'a''b', '{' || {'a'};"],
    ["newline in value", "SELECT {{v}};", { v: "a\nb" }, "SELECT 'a\nb';"],
  ] as Array<[string, string, Record<string, string>, string]>)("%s", (_name, sql, passed, expected) => {
    expect(previewText(sql, values(passed))).toBe(expected);
  });

  it("shows a run-time reference passed through a parameter as a placeholder", () => {
    expect(previewText("WHERE d = {{d}}", values({ d: "{{job.start_time.iso_date}}" }))).toBe("WHERE d = ‹job start time›");
    expect(previewText("LIMIT {{n}}", values({ n: "{{tasks.ingest.values.rows}}" }))).toBe("LIMIT ‹value set by task ingest›");
    expect(previewText("WHERE r = {{r}}", values({ r: "{{tasks.q.output.first_row.r}}" }))).toBe("WHERE r = ‹first row of task q›");
    expect(previewText("WHERE r = {{r}}", values({ r: "{{input.r}}" }))).toBe("WHERE r = ‹for-each item›");
  });

  it("says why a placeholder isn't filled", () => {
    const [tab] = placeholdersIn("{{\tv}}");
    expect(previewPlaceholder(tab!, values({ v: "x" })).kind).toBe("bad_padding");
    const [reference] = placeholdersIn("{{job.id}}");
    expect(previewPlaceholder(reference!, values({})).kind).toBe("reference_in_file");
    const [missing] = placeholdersIn("{{region}}");
    expect(previewPlaceholder(missing!, values({})).kind).toBe("not_passed");
  });

  it("fills a reference-like name from a parameter with that name, and leaves it otherwise", () => {
    // Live: a task parameter named job.id filled {{job.id}} with its value, not the job ID.
    expect(previewText("SELECT {{job.id}}, '{{run_id}}';", values({ "job.id": "1048291" }))).toBe("SELECT '1048291', '{{run_id}}';");
    const [old] = placeholdersIn("{{run_id}}");
    expect(previewPlaceholder(old!, values({})).kind).toBe("reference_in_file");
    expect(isReferenceName("job.id")).toBe(true);
    expect(isReferenceName("task_key")).toBe(true);
    expect(isReferenceName("input")).toBe(true);
    expect(isReferenceName("region")).toBe(false);
    // Plain words or hyphenated names starting with a namespace word are ordinary parameters.
    for (const plain of ["workspace", "job", "task", "tasks", "backfill", "job-env", "task-id", "workspace-name", "input-date"]) {
      expect(isReferenceName(plain)).toBe(false);
    }
  });

  it("quotes like Databricks", () => {
    expect(quoteValue("5")).toBe("'5'");
  });

  it("shows a target variable as a placeholder, never a guessed value", () => {
    expect(previewText("USE CATALOG {{c}}", values({ c: "${var.catalog}" }))).toBe("USE CATALOG ‹variable catalog›");
  });

  // Recorded live: preview_for_each_plain and preview_for_each_objects in scripts/stress-sql-parameters.cases.json.
  it("fills one line per for-each item written in the bundle", () => {
    const strings = forEachItemValues(values({ r: "{{input}}" }), '["eu", "us"]')!;
    expect(strings.map((v) => previewText("WHERE r = {{r}}", v))).toEqual(["WHERE r = 'eu'", "WHERE r = 'us'"]);
    const objects = forEachItemValues(values({ r: "{{input.r}}", n: "{{input.n}}" }), '[{"r": "eu", "n": 1}, {"r": "us", "n": 2}]')!;
    expect(objects.map((v) => previewText("{{r}} {{n}}", v))).toEqual(["'eu' '1.0'", "'us' '2.0'"]);
  });

  it("keeps the placeholder for for-each items not tested live", () => {
    const numbers = forEachItemValues(values({ n: "{{input}}" }), "[1, 2]")!;
    expect(previewText("{{n}}", numbers[0]!)).toBe("‹for-each item›");
    const partial = forEachItemValues(values({ n: "x_{{input}}" }), '["a"]')!;
    expect(previewText("{{n}}", partial[0]!)).toBe("‹for-each item›");
    expect(forEachItemValues(values({ n: "{{input}}" }), "{{tasks.a.values.list}}")).toBeUndefined();
    expect(forEachItemValues(values({ n: "{{input}}" }), undefined)).toBeUndefined();
  });

  it.each([
    ["{{job.start_time.iso_date}}", "job start time"],
    ["{{job.trigger.time.iso_date}}", "trigger time"],
    ["{{job.trigger.type}}", "trigger details"],
    ["{{job.run_id}}", "job run ID"],
    ["{{job.repair_count}}", "repair count"],
    ["{{job.id}}", "job ID"],
    ["{{job.name}}", "job name"],
    ["{{job.parameters.day}}", "job parameter day"],
    ["{{task.run_id}}", "task run ID"],
    ["{{task.execution_count}}", "execution count"],
    ["{{task.name}}", "task details"],
    ["{{tasks.a.output.first_row.c}}", "first row of task a"],
    ["{{tasks.a.output.rows}}", "output of task a"],
    ["{{tasks.a.result_state}}", "result of task a"],
    ["{{backfill.iso_datetime}}", "backfill date"],
    ["{{workspace.id}}", "workspace details"],
    ["{{(job.start_time.iso_date | date_add(1))}}", "date calculation"],
    ["{{something.else}}", "run-time value"],
  ])("labels %s as %s", (reference, label) => {
    expect(runTimeReference(reference)?.label).toBe(label);
  });
});
