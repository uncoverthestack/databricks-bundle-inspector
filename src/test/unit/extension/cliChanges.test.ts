import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { changesReport, cliChanges, messagesOf, type CliChange } from "../../liveRules/cliChanges.js";

const passes = { stops: false, messages: [] };
const change = (bundle: string, before: CliChange["before"], after: CliChange["after"]): CliChange => ({ check: bundle.split("/")[0]!, bundle, before, after });

describe("what validate says on two CLI versions (#744)", () => {
  test("reads the CLI's messages, without the temporary folder", () => {
    // From CLI v1.33.0's own output on resource_key_has_dot/broken, and a path as Windows writes it.
    const output = [
      'Error: resource key "probe.x" must not contain "." or "["',
      "  in databricks.yml:9:5",
      "",
      'Warning: file C:\\Temp\\dbi\\a.py is odd  ',
      "Name: dbi-probe",
      "Found 1 error",
    ].join("\r\n");
    expect(messagesOf(output, ["C:/Temp/dbi"])).toEqual([
      'Error: resource key "probe.x" must not contain "." or "["',
      "Warning: file ./a.py is odd",
    ]);
  });

  test("only bundles that got another answer count", () => {
    const warns = { stops: false, messages: ["Warning: a"] };
    const results = [
      change("same/broken", passes, passes),
      change("same_message/broken", warns, { ...warns, messages: [...warns.messages] }),
      change("now_stops/broken", passes, { stops: true, messages: ["Error: b"] }),
      change("other_words/broken", warns, { stops: false, messages: ["Warning: c"] }),
    ];
    expect(cliChanges(results).map((result) => result.bundle)).toEqual(["now_stops/broken", "other_words/broken"]);
  });

  test("the report lists what the CLI newly stops first, and only the messages that differ", () => {
    const shared = "Warning: shared";
    const report = changesReport([
      change("a_words/broken", { stops: false, messages: [shared, "Warning: old"] }, { stops: false, messages: [shared, "Warning: x | y"] }),
      change("z_stops/broken", passes, { stops: true, messages: ["Error: no"] }),
    ], { before: "1.32.0", after: "1.33.0" });
    expect(report.split("\n").filter((line) => line.startsWith("| `"))).toEqual([
      "| `z_stops` | z_stops/broken | Passes | Stops<br>`Error: no` |",
      "| `a_words` | a_words/broken | Passes<br>`Warning: old` | Passes<br>`Warning: x \\| y` |",
    ]);
    expect(report).toContain("set `.github/databricks-cli-version` to `1.33.0`");
  });

  test("no difference gives no report", () => {
    expect(changesReport([], { before: "1.32.0", after: "1.33.0" })).toBe("");
  });

  test("the version last reviewed is a plain version", () => {
    expect(readFileSync(path.resolve(".github/databricks-cli-version"), "utf8").trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
