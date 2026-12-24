import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { mayBeDeleted } from "../../../bundle/diff/deployWarnings.js";
import { RECREATE_SETTINGS } from "../../../bundle/diff/recreateSettings.js";

/**
 * The delete and recreate warnings say what the Databricks CLI was seen to do: their lists agree
 * with the record of it (#1137), which `npm run cli-facts:update` makes from a real CLI.
 */
const lines = readFileSync(path.resolve(__dirname, "../../../../docs/databricks-cli-facts.txt"), "utf-8").split(/\r?\n/);
const factsOf = (kind: string) =>
  lines.filter((line) => line.startsWith(`${kind} `)).map((line) => {
    const [name, answer] = line.slice(kind.length + 1).split(" | ");
    return { name: name!, answer: answer! };
  });

/** Nothing is lost when these two are recreated: a run is started again, and a schedule holds no data. */
const NO_WARNING = ["job_runs", "postgres_snapshot_schedules"];
/** On the list for the releases before the one that updates them (`deployWarnings.ts`). */
const ONLY_IN_EARLIER_RELEASES = ["registered_models.name", "schemas.name"];

describe("the record of what a deploy does", () => {
  test("a type has the delete warning when a deploy deletes it", () => {
    const types = factsOf("type");
    expect(types.length).toBeGreaterThan(40);
    expect(types.filter(({ name }) => mayBeDeleted(name)).map(({ name }) => name)).toEqual(types.filter(({ answer }) => answer.startsWith("deletes it")).map(({ name }) => name));
  });

  test("a setting or block has the recreate warning when changing, adding or removing it recreates the resource", () => {
    const recreates = [...factsOf("setting"), ...factsOf("block")].flatMap(({ name, answer }) => {
      if (NO_WARNING.includes(name.split(".")[0]!)) return [];
      const how = answer === "recreates" ? ["changed", "added", "removed"] : answer.split(", ").flatMap((part) => (part.endsWith(": recreates") ? [part.split(":")[0]!] : []));
      return how.length > 0 ? [`${name}: ${how.join(", ")}`] : [];
    });
    const listed = Object.entries(RECREATE_SETTINGS).flatMap(([type, settings]) => Object.entries(settings).map(([setting, how]) => `${type}.${setting}: ${how.join(", ")}`));
    expect(listed.filter((line) => !ONLY_IN_EARLIER_RELEASES.includes(line.split(":")[0]!)).sort()).toEqual(recreates.sort());
  });
});
