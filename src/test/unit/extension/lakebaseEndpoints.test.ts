import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { InspectorIssue } from "../../../bundle/analysis/findings.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

const ROOT = path.resolve("src/test/fixtures/lakebase-endpoints");

describe("read_write_endpoint_exists (#1251)", () => {
  let found: InspectorIssue[];
  beforeAll(async () => {
    const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    found = buildInspectorIssues(await extractBundleGraph(bundle, ROOT), bundle, [], ROOT).filter(({ kind }) => kind === "read_write_endpoint_exists");
  });

  test("says which settings take over the endpoint a new branch comes with, on the line to change", () => {
    const at = ({ file, line }: InspectorIssue) => readFileSync(file!, "utf8").split(/\r?\n/)[line! - 1]!.trim();
    const both = "Set endpoint_id: primary and replace_existing: true.";
    // Those whose answer depends on the target are in the test below.
    const said = found.filter(({ resourceId }) => !resourceId!.endsWith("_in_prod")).map((issue) => [issue.resourceId!.split(".").pop(), /"(.*?)"/.exec(issue.title)![1], at(issue), /^.*?\.(?= This)/.exec(issue.fixHint!)![0]]);
    expect(Object.fromEntries(said.map(([key, ...rest]) => [key, rest]))).toEqual({
      other_id: ["staging", "endpoint_id: main-rw", both],
      id_only: ["staging", "endpoint_id: primary", "Set replace_existing: true."],
      replace_only: ["staging", "endpoint_id: main-rw", "Set endpoint_id: primary."],
      replace_false: ["staging", "replace_existing: false", "Set replace_existing: true."],
      on_production: ["production", "endpoint_id: main-rw", both],
      on_taken_over: ["prod", "endpoint_id: main-rw", both],
      from_variable: ["staging", "endpoint_id: ${var.endpoint}", both],
    });
    expect(new Set(found.map(({ severity }) => severity))).toEqual(new Set(["warning"]));
  });

  test("counts what each target sets, and names the targets when others are fine (#1285)", () => {
    const at = ({ file, line }: InspectorIssue) => `${line} ${readFileSync(file!, "utf8").split(/\r?\n/)[line! - 1]!.trim()}`;
    const inProd = found.filter(({ resourceId }) => resourceId!.endsWith("_in_prod"));
    expect(inProd.map((issue) => [issue.resourceId!.split(".").pop(), at(issue), /to create this one(.*)\.$/.exec(issue.title)![1], /^.*?\.(?= This)/.exec(issue.fixHint!)![0]])).toEqual([
      ["half_in_prod", "128 endpoint_id: half-rw", ' on target "dev"', "Set endpoint_id: primary and replace_existing: true."],
      ["half_in_prod", "128 endpoint_id: half-rw", ' on target "prod"', "Set endpoint_id: primary."],
      ["set_in_prod", "119 endpoint_id: primary", ' on target "dev"', "Set replace_existing: true."],
      ["wrong_in_prod", "23 endpoint_id: prod-rw", ' on target "prod"', "Set endpoint_id: primary."],
      // Only prod has it, so there is no target it is fine on.
      ["only_in_prod", "28 endpoint_id: only-rw", "", "Set endpoint_id: primary and replace_existing: true."],
    ]);
    expect(new Set(found.map(({ id }) => id)).size).toBe(found.length);
  });

  test("near miss (read_write_endpoint_exists): one taken over, also by each target, a read-only one, and branches made elsewhere stay quiet", () => {
    expect(found.filter(({ resourceId }) => resourceId!.includes(".ok_"))).toEqual([]);
  });
});
