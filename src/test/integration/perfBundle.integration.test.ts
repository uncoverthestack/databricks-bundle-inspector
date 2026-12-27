import { afterAll, expect, test } from "@jest/globals";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspectorFindings } from "../../bundle/inspectBundle.js";
import { validateBundle } from "../../bundle/validateBundle.js";
import { privateBundleTempDir } from "../../databricksCli/restrictedExecution.js";
import { datasetsIn, expectedCounts, generateBundle } from "../perf/generateBundle.js";
import { cliIsAtLeast } from "./cliVersion.js";

const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
const created: string[] = [];

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

// `npm run perf` stops when these differ, and it isn't run on pull requests: a check that
// changes what it reports has to update the generated bundle too.
test("the speed measurement's bundle gives the findings it expects", async () => {
  // Two pipelines, so one of them has Python tables.
  const size = { jobs: 5, tasksPerJob: 6 };
  const root = await mkdtemp(path.join(os.tmpdir(), "dbi-perf-test-"));
  created.push(root, privateBundleTempDir(root));
  generateBundle(root, size);
  const result = await validateBundle(root, undefined, cli);
  if (!result.ok) throw new Error(result.error.error);
  const { graph, issues } = await inspectorFindings(result, root);
  const counts: Record<string, number> = {};
  for (const { kind } of issues) counts[kind] = (counts[kind] ?? 0) + 1;
  const expected = expectedCounts(size);
  // CLI v1.1.0 is the first to know refresh_selection. An older one drops it with an "unknown
  // field" warning for each of the two pipeline tasks, so the wrong table name isn't seen.
  const { pipeline_selection_not_found, ...others } = expected.findings;
  expect(counts).toEqual(cliIsAtLeast(1, 1, 0) ? { ...others, pipeline_selection_not_found } : { ...others, unknown_or_deprecated_field: 2 });
  expect(graph.nodes.filter((node) => node.nodeType === "task")).toHaveLength(expected.tasks);
  expect(datasetsIn(graph)).toBe(expected.datasets);
});
