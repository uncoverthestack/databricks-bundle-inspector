import { afterAll, describe, expect, test } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { validateBundle } from "../../bundle/validateBundle.js";

/**
 * Text the inspector reads out of the Databricks CLI's messages. When a new CLI words one
 * differently, users see the CLI's own line again and nothing breaks, so only this test says so.
 */
const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
const created: string[] = [];

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function notesFor(file: string, resources: string[]): Promise<string[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cli-wording-"));
  created.push(dir);
  await mkdir(path.join(dir, "resources"));
  await writeFile(path.join(dir, "databricks.yml"), "bundle:\n  name: cli_wording\ninclude:\n  - resources/*\ntargets:\n  dev: {}\n");
  await writeFile(path.join(dir, "resources", file), ["resources:", ...resources, ""].join("\n"));
  const result = await validateBundle(dir, undefined, cli);
  if (!result.ok) throw new Error(`bundle validate failed: ${JSON.stringify(result.error)}`);
  return (result.issues ?? []).flatMap((issue) => issue.diagnostics ?? []).map((diagnostic) => diagnostic.message);
}

describe(`the Databricks CLI's wording (${cli})`, () => {
  test.each([
    {
      file: "two.volume.yml",
      resources: ["  volumes:", "    a: {name: a, catalog_name: main, schema_name: s}", "    b: {name: b, catalog_name: main, schema_name: s}"],
      expected: "You have defined more than one volume in this file. Define a single volume in a file with the .volume.yml extension.",
    },
    {
      file: "wrong.pipeline.yaml",
      resources: ["  jobs:", "    a: {name: a}"],
      expected: "You have defined another type of resource in this file. Define a single pipeline in a file with the .pipeline.yaml extension.",
    },
    {
      file: "mixed.job.yml",
      resources: ["  jobs:", "    a: {name: a}", "  pipelines:", "    b: {name: b}"],
      expected: "You have defined another type of resource in this file. Define a single job in a file with the .job.yml extension.",
    },
  ])("one resource per file: $file", async ({ file, resources, expected }) => {
    const notes = await notesFor(file, resources);
    if (notes.length !== 1 || notes[0] !== expected) {
      throw new Error([
        "The Databricks CLI may have changed its \"define a single ...\" advice, or the list under it.",
        "Update SINGLE_RESOURCE_RE, RESOURCE_LIST_HEADER or RESOURCE_LIST_LINE_RE in src/bundle/parseBundleDiagnostics.ts.",
        `Expected: ${expected}`,
        `Received: ${JSON.stringify(notes)}`,
      ].join("\n"));
    }
    expect(notes).toEqual([expected]);
  });
});
