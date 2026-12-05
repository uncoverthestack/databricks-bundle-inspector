import { describe, expect, it } from "@jest/globals";
import { median, recordRow, report, type Measurement } from "../../perf/summary.js";

const sample = (ms: number) => ({ firstCliMs: ms, firstInspectorMs: ms, repeatCliMs: ms, repeatInspectorMs: ms, peakMemoryMb: ms });
const measurement = (ms: number, bundle = "b"): Measurement =>
  ({ bundle, cliVersion: "v1", machine: "secret chip", platform: "darwin arm64", runs: 3, tasks: 1, findings: 0, median: sample(ms) });

describe("speed measurement summary", () => {
  it("takes the middle run, so one slow run doesn't count", () => {
    expect(median([sample(10), sample(900), sample(12)])).toEqual(sample(12));
    expect(median([sample(10), sample(20)])).toEqual(sample(15));
  });

  it("records the platform, not the machine", () => {
    const row = recordRow(measurement(5), "2026-01-01", "1.0.0");
    expect(row).toContain("darwin arm64");
    expect(row).not.toContain("secret chip");
  });

  it("shows the change from an earlier measurement of the same bundle only", () => {
    expect(report(measurement(150), measurement(100))).toContain("150 ms (before 100 ms, +50%)");
    expect(() => report(measurement(1), measurement(1, "other"))).toThrow("Can't compare");
  });
});
