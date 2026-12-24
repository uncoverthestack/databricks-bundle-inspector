import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadProbes, type Probe } from "../../liveRules/probes.js";
import { stageOf, testedOn, testedRulesPage } from "../../liveRules/testedRules.js";

const root = path.resolve(__dirname, "../../../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const probes = loadProbes(path.join(root, "src/test/liveRules/probes"));

describe("docs/tested-rules.md", () => {
  test("matches the probes (npm run tested-rules:update writes it)", () => {
    expect(read("docs/tested-rules.md")).toBe(testedRulesPage(probes, read(".github/databricks-cli-version").trim()));
  });

  test("every probe says what the mistake is and what happens, in one table cell", () => {
    const unusable = (text: unknown) => typeof text !== "string" || text.trim() === "" || /[|\n]/.test(text);
    expect(probes.filter((probe) => unusable(probe.mistake) || unusable(probe.happens)).map((probe) => probe.id)).toEqual([]);
  });

  test("every probe's note has the Databricks CLI version it was tested on", () => {
    expect(probes.filter((probe) => !testedOn(probe.note)).map((probe) => probe.id)).toEqual([]);
  });
});

describe("where and when a mistake showed", () => {
  const probe = (check: string, broken: Probe["variants"][string]) => ({ check, variants: { broken } }) as unknown as Probe;

  test("a silent mistake whose bundle fails its own run is still silent", () => {
    expect(stageOf(probe("duplicate_job_parameter", { validate: "pass", deploy: "pass", run: "fail" }))).toBe("silent");
  });

  test("a mistake with several forms goes by the bundle that was run, not the check's first step", () => {
    expect(stageOf(probe("missing_pipeline_source", { validate: "pass", deploy: "pass", run: "fail" }))).toBe("run");
  });

  test("a version mentioned before the tested one isn't taken with its date", () => {
    expect(testedOn("as written since CLI v1.13.0, fails (Databricks CLI v1.28.0, 2026-11-26)")).toEqual({ cli: "1.28.0", date: "2026-11-26" });
    expect(testedOn("deploy fails (CLI v1.32.0).")).toEqual({ cli: "1.32.0" });
  });
});
