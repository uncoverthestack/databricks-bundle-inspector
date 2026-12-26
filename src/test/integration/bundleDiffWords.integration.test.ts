import { beforeAll, describe, expect, test } from "@jest/globals";
import { buildBundleOverview } from "../../bundle/bundleOverview.js";
import { compareVersions } from "../../bundle/diff/compareVersions.js";
import { WrittenBundle } from "../../bundle/diff/writtenBundle.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../bundle/graph/bundleGraph.js";
import { changeAsText, placeChanges, scopeOf } from "../../bundle/diff/words/bundleChanges.js";
import { placeSettings } from "../../bundle/diff/words/bundleSettings.js";
import { OWN_NAMES } from "../../bundle/diff/ownNames.js";
import { changesAsText } from "../../bundle/diff/words/changesAsText.js";
import { changesMarkdown } from "../../bundle/diff/words/changesMarkdown.js";
import { sentenceOf } from "../../bundle/diff/words/changeWords.js";
import type { ComparedDiff } from "../../shared/changesMessages.js";
import { BundleSchema, databricksCli, inParallel, valuePairs } from "./bundleSchemaSettings.js";
import { cliIsAtLeast } from "./cliVersion.js";

/** Every setting of every resource type, from the CLI's own schema, must have words and a box in the Bundle Changes tab. */
const describeDiff = cliIsAtLeast(1, 26, 0) ? describe : describe.skip;

let schema: BundleSchema;
beforeAll(async () => {
  schema = await BundleSchema.read();
});

const bundleOf = (type: string, resource: unknown) => ({ bundle: { name: "b" }, targets: { dev: {} }, resources: { [type]: { r: resource } } }) as unknown as ParsedBundleConfig;
function version(name: "old" | "new", config: ParsedBundleConfig) {
  return { config, written: new WrittenBundle(name, [{ file: "databricks.yml", text: JSON.stringify(config) }], (text) => text), warnings: [] };
}

/** What is wrong with the two texts the tab copies for a comparison: a change that isn't told, or told with a hole in it. */
function wrongInCopies(diff: ComparedDiff, target: string | null, { old, now }: Record<"old" | "now", ParsedBundleConfig>): string[] {
  const [changes, settings] = [placeChanges(scopeOf(diff, target), () => true, now), placeSettings(diff, target, () => true)];
  const texts = [
    changesAsText({ bundleName: "b", comparedWith: "main", commit: "c", target, allTargets: 1, kind: "all", changes, settings, more: [], notes: [], now, noChanges: "Nothing in view." }),
    changesMarkdown({ version: "1", bundles: [{ path: ".", name: "b", diff, versions: { old, now } }] }),
  ];
  return texts.flatMap((text) => {
    const lines = text.split("\n").filter((line) => /^ *- |^\| (?!Resource|---)/.test(line));
    const isEmpty = changes.length + settings.length > 0 && (lines.length === 0 || /Nothing in view|\*\*0 |: 0 /.test(text));
    return [...(isEmpty ? [`nothing told: ${text}`] : []), ...lines.filter((line) => /undefined|\[object|~~~~|: $|\(\)|\.\.(?!\/)| {2}\S/.test(line.replace(/^ *- /, "")))];
  });
}

describeDiff(`the words of the Bundle Changes tab (${databricksCli})`, () => {
  test("the settings whose names people choose are the ones in the schema", () => {
    const chosen = new Set(schema.types().flatMap((type) => schema.settings(type).flatMap(({ path }) => path.flatMap((part, index) => (path[index + 1] === "{k}" ? [part] : [])))));
    expect([...chosen].sort()).toEqual(Object.keys(OWN_NAMES).sort());
  });

  test("every type of resource has a box", async () => {
    const boxless = await inParallel(schema.types(), async (type) => {
      const graph = await extractBundleGraph(bundleOf(type, { name: "x" }), undefined);
      const ids = buildBundleOverview(graph).groups.flatMap(({ items }) => items.map(({ id }) => id));
      return ids.includes(`resources.${type}.r`) ? [] : [type];
    });
    expect(boxless.flat()).toEqual([]);
  });

  test("every change of every setting has a sentence with a name in it", () => {
    const problems: string[] = [];
    let sentences = 0;
    for (const type of schema.types()) {
      for (const setting of schema.settings(type)) {
        const [pair] = valuePairs(setting);
        if (!pair) continue;
        const without = bundleOf(type, schema.resourceWith(setting));
        const [one, two] = pair.map((value) => bundleOf(type, schema.resourceWith(setting, { value }))) as [ParsedBundleConfig, ParsedBundleConfig];
        for (const [old, now] of [[one, two], [without, two], [one, without]] as const) {
          const compared = compareVersions({ old: version("old", old), new: version("new", now), cliVersion: "v1.33.0" });
          const diff: ComparedDiff = { schemaVersion: 1, status: "compared", base: { commit: "c" }, ...compared };
          const changes = placeChanges(scopeOf(diff, null), () => false, now);
          problems.push(...wrongInCopies(diff, null, { old, now }).map((line) => `copied ${type}.${setting.path.join(".")}: ${line}`));
          for (const change of changes) {
            sentences++;
            const { name, holdsValue } = sentenceOf(change);
            const text = changeAsText(change, 1);
            const isTold = holdsValue ? change.before !== undefined || change.after !== undefined : name !== "";
            if (!isTold || /undefined|\[object|\{k\}|~~~~|: $/.test(text)) problems.push(`${type}.${setting.path.join(".")}: ${text}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
    expect(sentences).toBeGreaterThan(3000);
  }, 180_000);

  test("every change of the bundle's own settings has a sentence that names its section, or its kind", () => {
    const problems: string[] = [];
    let sentences = 0;
    for (const where of ["top", "target"] as const) {
      for (const setting of schema.bundleSettings(where)) {
        const [section] = setting.path as [string];
        const [pair] = valuePairs(setting);
        if (!pair || section === "include") continue;
        const bundleWith = (value?: { value: unknown }) => {
          const block = schema.bundleWith(where, setting, value);
          return (where === "top" ? { targets: { dev: {} }, ...block, bundle: { name: "b", ...(block.bundle as object) } } : { bundle: { name: "b" }, variables: { k: { default: "x" } }, targets: { dev: block } }) as unknown as ParsedBundleConfig;
        };
        const [without, one, two] = [undefined, ...pair.map((value) => ({ value }))].map(bundleWith) as [ParsedBundleConfig, ParsedBundleConfig, ParsedBundleConfig];
        for (const [old, now] of [[one, two], [without, two], [one, without]] as const) {
          const compared = compareVersions({ old: version("old", old), new: version("new", now), cliVersion: "v1.33.0" });
          const diff: ComparedDiff = { schemaVersion: 1, status: "compared", base: { commit: "c" }, ...compared };
          problems.push(...wrongInCopies(diff, "dev", { old, now }).map((line) => `copied ${where} ${setting.path.join(".")}: ${line}`));
          for (const change of placeSettings(diff, "dev", () => false)) {
            sentences++;
            const text = changeAsText(change, 1);
            const named = { variables: "variable k", artifacts: "artifact k", scripts: "script k" }[section] ?? section;
            const isTold = text.includes(named) || (section === "permissions" && text.startsWith("permission ")) || (setting.path[1] === "scripts" && text.startsWith("script "));
            if (!isTold || /undefined|\[object|\{k\}|~~~~/.test(text)) problems.push(`${where} ${setting.path.join(".")}: ${text}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
    expect(sentences).toBeGreaterThan(200);
  });
});
