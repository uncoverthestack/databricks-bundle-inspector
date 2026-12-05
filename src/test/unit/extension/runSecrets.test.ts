import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildJobUses } from "../../../bundle/jobUses.js";
import { taskRuntimeSecrets } from "../../../bundle/runtimeSecrets.js";

// Expected answers: `%run` puts the notebook's code in the caller, and `dbutils.notebook.run`
// starts a new run (docs.databricks.com/aws/en/notebooks/notebook-workflows).
const bundleRoot = path.resolve(__dirname, "../../fixtures/run-secrets");
const JOB = "resources.jobs.run_secrets";
const TASK = `${JOB}.tasks.parent`;

async function graph() {
  const config = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  return enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
}

describe("secret reads in %run notebooks (issue 605)", () => {
  test("the task uses the scopes its %run notebooks read, once each, and not a notebook.run's", async () => {
    const uses = buildJobUses(await graph(), JOB).filter((item) => item.kind === "secret_scope");
    expect(uses.map((item) => `${item.label} ${item.taskNames.join(",")}`)).toEqual([
      "deep parent",
      "direct parent",
      "sensitive parent",
      "shared parent",
      "Set at run time parent",
    ]);
  });

  test("each link names the file and line that read the scope", async () => {
    const built = await graph();
    const names = new Map(built.nodes.map((node) => [node.id, node.displayName]));
    const links = built.edges
      .filter((edge) => edge.kind === "references" && names.has(edge.target) && edge.target.startsWith("secret:"))
      .map((edge) => `${names.get(edge.target)} ${path.basename(edge.data!.file as string)}:${edge.data!.line as number}`);
    expect(links.sort()).toEqual([
      "deep grandchild.py:6",
      "direct parent.py:6",
      "sensitive child.py:6",
      "shared child.py:7",
      "shared parent.py:7",
    ]);
  });

  test("a scope a %run notebook doesn't name is set at run time, at that notebook's line", async () => {
    const reads = taskRuntimeSecrets(await graph(), TASK);
    expect(reads.map((read) => `${path.basename(read.file!)}:${read.line}`)).toEqual(["child.py:9"]);
  });
});
