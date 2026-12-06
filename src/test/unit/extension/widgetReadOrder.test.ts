import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { detectWidgetUsageInFile } from "../../../bundle/taskFileDetections.js";

const HEADER = "# Databricks notebook source\n";
const CELL = "\n# COMMAND ----------\n";
const CREATE = 'dbutils.widgets.text("region", "eu")';
const READ = 'dbutils.widgets.get("region")';

describe("widget reads before the widget is created (#807)", () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "dbi-order-")); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  async function usage(main: string, child?: string) {
    if (child !== undefined) await fs.writeFile(path.join(dir, "setup.py"), HEADER + child + "\n");
    const file = path.join(dir, "main.py");
    await fs.writeFile(file, HEADER + main + "\n");
    return detectWidgetUsageInFile(file);
  }
  const early = async (main: string, child?: string) => (await usage(main, child)).reads.filter((read) => read.beforeCreate).length;

  test("near miss (widget_not_set): OF used as a JSON column is not a parameter marker", async () => {
    expect((await usage("# MAGIC %sql\n# MAGIC SELECT of:field FROM t")).reads).toEqual([]);
    expect((await usage("# MAGIC %sql\n# MAGIC SELECT * FROM t VERSION AS OF :v")).reads).toMatchObject([{ name: "v" }]);
  });

  test.each([
    ["a plain read", `${READ}\n${CREATE}`],
    ["a read inside a call and an f-string", `print(f'{${READ}}')\n${CREATE}`],
    ["an assignment in an earlier cell", `x = ${READ}${CELL}${CREATE}`],
  ])("marks %s", async (_case, code) => expect(await early(code)).toBe(1));

  test.each([
    ["near miss (widget_not_set): created first", `${CREATE}\n${READ}`],
    ["a read in a function called after the creation", `def f():\n    return ${READ}\n${CREATE}\nf()`],
    ["a read in a try", `try:\n    ${READ}\nexcept Exception:\n    pass\n${CREATE}`],
    ["a read in a branch", `if ready:\n    ${READ}\n${CREATE}`],
    ["a read in a loop", `for i in range(2):\n    ${READ}\n${CREATE}`],
    ["a conditional expression", `x = ${READ} if ready else None\n${CREATE}`],
    ["a short-circuited read", `x = ready and ${READ}\n${CREATE}`],
    ["created before and again after", `${CREATE}\n${READ}\n${CREATE}`],
  ])("stays quiet: %s", async (_case, code) => expect(await early(code)).toBe(0));

  test("marks a read before the %run that creates the widget", async () => {
    expect(await early(`${READ}${CELL}# MAGIC %run ./setup`, CREATE)).toBe(1);
    expect(await early(`# MAGIC %run ./setup${CELL}${READ}`, CREATE)).toBe(0);
  });

  test("reports a run notebook that reads before it creates, unless the caller made the widget before %run", async () => {
    const child = `${READ}\n${CREATE}`;
    expect((await usage("# MAGIC %run ./setup", child)).unsetRunReads).toMatchObject([{ name: "region", beforeCreate: true }]);
    expect((await usage(`${CREATE}${CELL}# MAGIC %run ./setup`, child)).unsetRunReads).toEqual([]);
    // Creating the widget below %run is too late for the child's read.
    expect((await usage(`# MAGIC %run ./setup${CELL}${CREATE}`, child)).unsetRunReads).toMatchObject([{ name: "region", beforeCreate: true }]);
  });

  test("near miss (widget_not_set): a run notebook inherits a widget even when it creates no default", async () => {
    expect((await usage(`${CREATE}${CELL}# MAGIC %run ./setup`, READ)).unsetRunReads).toEqual([]);
    expect((await usage(`# MAGIC %run ./setup${CELL}${CREATE}`, READ)).unsetRunReads).toMatchObject([{ name: "region" }]);
  });

  test("a widget removed before %run is not inherited", async () => {
    expect((await usage(`${CREATE}\ndbutils.widgets.remove("region")${CELL}# MAGIC %run ./setup`, READ)).unsetRunReads).toMatchObject([{ name: "region" }]);
    expect((await usage(`${CREATE}\ndbutils.widgets.removeAll()${CELL}# MAGIC %run ./setup`, READ)).unsetRunReads).toMatchObject([{ name: "region" }]);
  });

  test("near miss (widget_not_set): inherited widgets reach a nested %run", async () => {
    await fs.writeFile(path.join(dir, "nested.py"), HEADER + READ);
    expect((await usage(`${CREATE}${CELL}# MAGIC %run ./setup`, "# MAGIC %run ./nested")).unsetRunReads).toEqual([]);
    expect((await usage("# MAGIC %run ./setup", "# MAGIC %run ./nested")).unsetRunReads).toMatchObject([{ name: "region" }]);
  });
});
