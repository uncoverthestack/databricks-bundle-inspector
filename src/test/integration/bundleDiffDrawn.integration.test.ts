import { afterAll, beforeAll, expect, test } from "@jest/globals";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildBundleOverview } from "../../bundle/bundleOverview.js";
import { compareVersions } from "../../bundle/diff/compareVersions.js";
import { versionToDraw } from "../../bundle/diff/drawnVersion.js";
import { SecretNames } from "../../bundle/diff/secretNames.js";
import { WrittenBundle } from "../../bundle/diff/writtenBundle.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../bundle/graph/bundleGraph.js";
import { buildJobUses } from "../../bundle/jobUses.js";
import { buildDagFlow } from "../../webview/lib/dagFlow.js";
import { buildSearchItems, displayResolvedValue } from "../../webview/lib/headerItems.js";
import { itemNote } from "../../webview/lib/overviewView.js";
import { BundleSchema, inParallel } from "./bundleSchemaSettings.js";

/**
 * The CLI prints a text setting as text, whatever it is written as. The comparison fills in a
 * target's variables itself, so it can meet a number, or a whole block, where text belongs. Every
 * text setting in the CLI's schema is compared and drawn with each of those: none may stop the view.
 */

let empty: string;
beforeAll(async () => {
  empty = await mkdtemp(path.join(os.tmpdir(), "bundle-inspector-drawn-"));
});
afterAll(() => rm(empty, { recursive: true, force: true }));

function version(name: "old" | "new", config: ParsedBundleConfig) {
  return { config, written: new WrittenBundle(name, [{ file: "databricks.yml", text: JSON.stringify(config) }], (text) => text), warnings: [] };
}

/** The view gets its graph as a message, so its functions take a looser type. */
const asSent = <Graph>(graph: unknown) => graph as Graph;

test("every text setting can be compared and drawn with a variable of another kind", async () => {
  const schema = await BundleSchema.read();
  const settings = schema.types().flatMap((type) => schema.settings(type).filter(({ kind }) => kind === "string" || kind === "any"));
  expect(settings.length).toBeGreaterThan(1000);

  const stopped = [7, true, ["a"], { a: "b" }].flatMap((value) => settings.map((setting) => ({ value, setting })));
  const problems = await inParallel(stopped, async ({ value, setting }) => {
    const { type, path: steps } = setting;
    const config = (resource: unknown): ParsedBundleConfig => ({
      bundle: { name: "b" },
      variables: { n: { default: value } },
      targets: { dev: {} },
      resources: { [type]: { r: resource } } as NonNullable<ParsedBundleConfig["resources"]>,
    });
    try {
      const [old, now] = [version("old", config(schema.resourceWith(setting))), version("new", config(schema.resourceWith(setting, { value: "${var.n}" })))];
      compareVersions({ old, new: now });
      const drawn = versionToDraw(now, "dev", new SecretNames([]));
      const show = (text: string) => String(displayResolvedValue(text, drawn, "dev"));
      const graph = await extractBundleGraph(drawn, empty, { target: "dev" });
      const overview = buildBundleOverview(graph, [], show);
      for (const item of overview.groups.flatMap((group) => group.items)) itemNote(overview, item);
      if (type === "jobs") {
        const { jobNode } = buildDagFlow(asSent(graph), "r", drawn, "dev", []);
        buildSearchItems(asSent(graph), jobNode!, drawn, "dev", []);
        buildJobUses(graph, "resources.jobs.r", show);
      }
      return [];
    } catch (error) {
      return [`${type}.${steps.join(".")} = ${JSON.stringify(value)}: ${error instanceof Error ? error.message : String(error)}`];
    }
  });
  expect(problems.flat()).toEqual([]);
}, 180_000);
