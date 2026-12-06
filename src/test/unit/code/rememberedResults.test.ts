import { afterAll, describe, expect, test } from "@jest/globals";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { tokenizeSql } from "../../../bundle/code/sqlTokenizer.js";
import { textMemo } from "../../../bundle/code/textMemo.js";
import {
  detectSecretInNotebook,
  detectSqlParameterMarkersInFile,
  detectWidgetUsageInFile,
} from "../../../bundle/taskFileDetections.js";

// Results remembered between checks (#858): an edited file must never get an old answer.

const folders: string[] = [];
afterAll(async () => {
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});
async function folder(): Promise<string> {
  const made = await mkdtemp(path.join(tmpdir(), "dbi-remembered-"));
  folders.push(made);
  return made;
}

describe("textMemo", () => {
  test("works a key out once, and a new key again", () => {
    const memo = textMemo<string[]>(4);
    let computed = 0;
    const compute = (text: string) => () => {
      computed += 1;
      return text.split(" ");
    };
    const first = memo("a b", compute("a b"));
    expect(memo("a b", compute("a b"))).toBe(first);
    expect(memo("a c", compute("a c"))).toEqual(["a", "c"]);
    expect(computed).toBe(2);
  });

  test("drops the least recently used key first", () => {
    const memo = textMemo<number>(2);
    let computed = 0;
    const get = (key: string) => memo(key, () => ++computed);
    get("a");
    get("b");
    get("a"); // used again: "b" is now the oldest
    get("c"); // drops "b"
    expect(computed).toBe(3);
    get("a");
    expect(computed).toBe(3);
    get("b");
    expect(computed).toBe(4);
  });
});

describe("tokenizeSql", () => {
  test("the same text gives the same tokens, changed text new ones, blank text none", () => {
    expect(tokenizeSql("SELECT :a")).toBe(tokenizeSql("SELECT :a"));
    expect(tokenizeSql("SELECT :b").map((token) => token.value)).toEqual(["SELECT", ":", "b"]);
    expect(tokenizeSql("  \n\n  ")).toEqual([]);
  });
});

describe("a file's checks see each edit (#858)", () => {
  test("a SQL file edited, then edited back to the exact old text", async () => {
    const file = path.join(await folder(), "q.sql");
    const markers = async (text: string) => {
      await writeFile(file, text, "utf8");
      return (await detectSqlParameterMarkersInFile(file)).map((marker) => marker.name);
    };
    expect(await markers("SELECT :first_marker\n")).toEqual(["first_marker"]);
    expect(await markers("SELECT :second_marker\n")).toEqual(["second_marker"]);
    expect(await markers("SELECT :first_marker\n")).toEqual(["first_marker"]);
  });

  test("a notebook edited between checks", async () => {
    const file = path.join(await folder(), "nb.py");
    const reads = async (name: string) => {
      await writeFile(file, `# Databricks notebook source\nv = dbutils.widgets.get("${name}")\n`, "utf8");
      return JSON.stringify(await detectWidgetUsageInFile(file));
    };
    expect(await reads("before_edit")).toContain("before_edit");
    const after = await reads("after_edit");
    expect(after).toContain("after_edit");
    expect(after).not.toContain("before_edit");
  });

  test("the same text in a Python file and a SQL file is read as each language", async () => {
    const dir = await folder();
    const text = 'x = dbutils.secrets.get(scope="same_text_scope", key="k")\n';
    await writeFile(path.join(dir, "same.py"), text, "utf8");
    await writeFile(path.join(dir, "same.sql"), text, "utf8");
    expect((await detectSecretInNotebook(path.join(dir, "same.py"))).map((read) => read.scope)).toEqual(["same_text_scope"]);
    expect(await detectSecretInNotebook(path.join(dir, "same.sql"))).toEqual([]);
  });
});
