import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadProbes, type Probe } from "../../liveRules/probes.js";
import { stageOf, testedRulesPage } from "../../liveRules/testedRules.js";

const root = path.resolve(__dirname, "../../../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const probes = loadProbes(path.join(root, "src/test/liveRules/probes"));

describe("docs/tested-rules.md", () => {
  test("matches the probes (npm run tested-rules:update writes it)", () => {
    expect(read("docs/tested-rules.md")).toBe(testedRulesPage(probes, read(".github/databricks-cli-version").trim()));
  });

  test.each(["README.md", "cli/README.md"])("%s has the same two numbers", (file) => {
    const past = probes.filter((probe) => stageOf(probe) !== "validate").length;
    expect(read(file)).toContain(`We made ${probes.length} mistakes on purpose and tested them on a real Databricks workspace: ${past} got past \`validate\``);
  });

  test("every probe says what the mistake is and what happens, in one table cell", () => {
    const unusable = (text: unknown) => typeof text !== "string" || text.trim() === "" || /[|\n]/.test(text);
    expect(probes.filter((probe) => unusable(probe.mistake) || unusable(probe.happens)).map((probe) => probe.id)).toEqual([]);
  });

  test("every probe says on which Databricks CLI, when and how often it was tested", () => {
    const usable = ({ tested }: Probe) => /^\d+\.\d+\.\d+$/.test(tested?.cli) && /^\d{4}-\d{2}-\d{2}$/.test(tested.date) && tested.runs >= 2;
    expect(probes.filter((probe) => !usable(probe)).map((probe) => probe.id)).toEqual([]);
  });
});

describe("where a mistake showed", () => {
  const probe = (check: string, broken: Probe["variants"][string]) => ({ check, variants: { broken } }) as unknown as Probe;

  test("a silent mistake whose bundle fails its own run is still silent", () => {
    expect(stageOf(probe("duplicate_job_parameter", { validate: "pass", deploy: "pass", run: "fail" }))).toBe("silent");
  });

  test("a mistake with several forms goes by the bundle that was run, not the check's first step", () => {
    expect(stageOf(probe("missing_pipeline_source", { validate: "pass", deploy: "pass", run: "fail" }))).toBe("run");
  });
});
