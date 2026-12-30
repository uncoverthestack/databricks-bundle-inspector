import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { scheduleProblem } from "../../../bundle/scheduleChecks.js";
import { signedOutConfig } from "../../signedOutCli.js";

describe("a schedule Databricks refuses (#1432)", () => {
  // Each was deployed: refused as written, and accepted as suggested or in the same form.
  test.each([
    ["0 8 * * *", "0 0 8 * * ?"],
    ["0  8 * * *", "0 0 8 * * ?"],
    ["*/15 * * * *", "0 */15 * * * ?"],
    ["0 6,18 * * *", "0 0 6,18 * * ?"],
    ["30 8 1 * *", "0 30 8 1 * ?"],
    ["0 8 * * 1-5", "0 0 8 ? * MON-FRI"],
    ["0 8 * * 0", "0 0 8 ? * SUN"],
    ["0 8 * * 7", "0 0 8 ? * SUN"],
    ["0 8 * 1-3 mon,Wed,FRI", "0 0 8 ? 1-3 MON,WED,FRI"],
    ["0 8 * * 0-2", "0 0 8 ? * SUN-TUE"],
    // Past the end of Quartz's week, which is Saturday (#1438).
    ["0 8 * * 5-7", "0 0 8 ? * FRI,SAT,SUN"],
    ["0 8 * * 6-7", "0 0 8 ? * SAT,SUN"],
    ["0 8 * * fri-mon", "0 0 8 ? * FRI,SAT,SUN,MON"],
    ["0 8 * * 1-3,6-7", "0 0 8 ? * MON-WED,SAT,SUN"],
    // Every day: `SUN-SUN` is accepted too, and is only Sunday.
    ["0 8 * * 0-7", "0 0 8 * * ?"],
    ["0 8 * * 1-7", "0 0 8 * * ?"],
    ["0 8 * * 0-6", "0 0 8 * * ?"],
    // The highest step each part has.
    ["*/59 * * * *", "0 */59 * * * ?"],
    ["0 */23 * * *", "0 0 */23 * * ?"],
    ["0 8 */31 */12 *", "0 0 8 */31 */12 ?"],
    ["0 0 8 * * *", "0 0 8 * * ?"],
    ["0 0 8 1 * *", "0 0 8 1 * ?"],
    ["0 0 8 * * MON", "0 0 8 ? * MON"],
    ["0 0/15 8-17 * * mon-fri", "0 0/15 8-17 ? * MON-FRI"],
    ["0 0 8 * * FRI-SUN", "0 0 8 ? * FRI,SAT,SUN"],
    ["0 0 8 ? * ?", "0 0 8 * * ?"],
    ["0 0 8 * * * 2027", "0 0 8 * * ? 2027"],
  ])("%s: write %s", (cron, suggestion) => {
    expect(scheduleProblem(cron)?.suggestion).toBe(suggestion);
    expect(scheduleProblem(suggestion)).toBeUndefined();
  });

  test.each([
    ["0 8 * *", "has 4 parts, not 6 or 7"],
    ["@daily", "has 1 part, not 6 or 7"],
    ["0 0 8 * * ? 2027 1", "has 8 parts, not 6 or 7"],
    // Two days at once: the usual cron runs on either, which Quartz can't say.
    ["0 8 1 * 1", "has 5 parts, not 6 or 7"],
    ["0 0 8 1 * MON", 'has no "?" for the day of month or the day of week'],
    // Forms the two kinds of cron may read differently.
    ["0 8 * * 1#2", "has 5 parts, not 6 or 7"],
    ["0 8 * * */2", "has 5 parts, not 6 or 7"],
    ["0 8 * * abc", "has 5 parts, not 6 or 7"],
    ["H 8 * * *", "has 5 parts, not 6 or 7"],
    // Quartz reads 1-5 as Sunday to Thursday, and refuses 0 (#1438).
    ["0 0 8 * * 1-5", 'has no "?" for the day of month or the day of week'],
    ["0 0 8 * * 0", 'has no "?" for the day of month or the day of week'],
    ["0 0 8 * * abc", 'has no "?" for the day of month or the day of week'],
    // Refused with a "?" as well: Quartz doesn't have these numbers or steps.
    ["*/60 * * * *", "has 5 parts, not 6 or 7"],
    ["0 */24 * * *", "has 5 parts, not 6 or 7"],
    ["0 24 * * *", "has 5 parts, not 6 or 7"],
    ["60 8 * * *", "has 5 parts, not 6 or 7"],
    ["0 8 0 * *", "has 5 parts, not 6 or 7"],
    ["0 8 1 13 *", "has 5 parts, not 6 or 7"],
    ["*/0 * * * *", "has 5 parts, not 6 or 7"],
    ["0 0 24 * * *", 'has no "?" for the day of month or the day of week'],
  ])("%s: %s, with nothing suggested", (cron, what) => {
    expect(scheduleProblem(cron)).toEqual({ what });
  });

  test.each(["0 0 8 * * ?", "  0  0 8 * * ?  ", "0 0/30 8 ? * MON-FRI 2027-2030", "0 0 8 L * ?", "0 0 8 ? * 6#3", "${var.cron}", "0 ${var.hour} * * *", "{{job.parameters.cron}}", ""])(
    "near miss (invalid_schedule): %s",
    (cron) => { expect(scheduleProblem(cron)).toBeUndefined(); },
  );

  describe("in a bundle", () => {
    let root: string;
    beforeAll(() => { root = mkdtempSync(path.join(tmpdir(), "dbi-schedule-")); });
    afterAll(() => { rmSync(root, { recursive: true, force: true }); });

    async function found(yaml: string, target?: string, config = yaml) {
      writeFileSync(path.join(root, "databricks.yml"), yaml);
      const bundle = signedOutConfig([config]);
      if (target) delete bundle.targets;
      const graph = await extractBundleGraph(bundle, root, target ? { target } : {});
      return buildInspectorIssues(graph, bundle, [], root, target).filter((issue) => issue.kind === "invalid_schedule");
    }
    const job = (cron: string, before = "") => `bundle:\n  name: shop\n${before}resources:\n  jobs:\n    nightly:\n      schedule:\n        quartz_cron_expression: "${cron}"\n        timezone_id: UTC\n`;

    test("a job's is an error on its line, with a quick fix", async () => {
      const [issue, ...more] = await found(job("0 8 * * *"));
      expect(more).toEqual([]);
      expect(issue).toMatchObject({
        severity: "error",
        line: 7,
        resourceId: "resources.jobs.nightly",
        yamlPath: "resources.jobs.nightly.schedule.quartz_cron_expression",
        title: 'Schedule "0 8 * * *" of job "nightly" has 5 parts, not 6 or 7, so deploy may fail. Did you mean "0 0 8 * * ?"?',
      });
      expect(issue!.fixHint).toMatch(/^Write "0 0 8 \* \* \?" for the same times\./);
      expect(JSON.stringify(issue!.fix)).toContain("0 0 8 * * ?");
    });

    test("an alert's, and one in a job's list of triggers", async () => {
      const yaml = 'bundle:\n  name: shop\nresources:\n  alerts:\n    low:\n      schedule: { quartz_cron_schedule: "0 8 * * *" }\n  jobs:\n    nightly:\n      triggers:\n        - periodic: { interval: 1, unit: DAYS }\n        - schedule: { quartz_cron_expression: "0 0 8 1 * MON" }\n';
      expect((await found(yaml)).map(({ line, yamlPath }) => [line, yamlPath])).toEqual([
        [11, "resources.jobs.nightly.triggers[1].schedule.quartz_cron_expression"],
        [6, "resources.alerts.low.schedule.quartz_cron_schedule"],
      ]);
    });

    test("a target's own is checked in its place, and names the targets when others are fine", async () => {
      const own = (cron: string) => `    resources:\n      jobs:\n        nightly:\n          schedule: { quartz_cron_expression: "${cron}" }\n`;
      expect((await found(job("0 0 8 * * ?", `targets:\n  dev: {}\n  prod:\n${own("0 8 * * *")}`))).map(({ line, title }) => [line, title.includes('on target "prod"')])).toEqual([[9, true]]);
      expect((await found(job("0 8 * * *", `targets:\n  dev: {}\n  prod:\n${own("0 0 8 * * ?")}`))).map(({ line, title }) => [line, title.includes('on target "dev"')])).toEqual([[14, true]]);
      expect(await found(job("0 8 * * *", `targets:\n  prod:\n${own("0 0 8 * * ?")}`))).toEqual([]);
    });

    test("from a variable: the line that uses it, with no quick fix, and nothing when its value isn't known", async () => {
      const variable = (value: string) => job("${var.cron}", `variables:\n  cron:\n    ${value}\n`);
      expect((await found(variable('default: "0 8 * * *"'))).map(({ line, fix }) => [line, fix])).toEqual([[10, undefined]]);
      expect(await found(variable("description: When to run"))).toEqual([]);
    });

    test("with a target picked", async () => {
      const yaml = job("0 8 * * *", "targets:\n  dev: {}\n");
      expect((await found(yaml, "dev", yaml.replace("name: shop", "name: shop\n  target: dev"))).map(({ line }) => line)).toEqual([9]);
    });
  });
});
