import { describe, expect, test } from "@jest/globals";
import { suggestName } from "../../../bundle/nameSuggestion.js";

describe("name suggestions (#948)", () => {
  test.each([
    ["laod", "load"],
    ["lod", "load"],
    ["loadd", "load"],
    ["loaf", "load"],
    ["xload", "load"],
    ["loadx", "load"],
    ["Load", "load"],
    ["run-date", "run_date"],
    ["rundate", "run_date"],
    ["RUN-DTAE", "run_date"],
    ["rowcount", "row_count"],
    ["step_1", "Step-1"],
  ])("suggests %s → %s in either direction", (name, candidate) => {
    expect(suggestName(name, ["unrelated", candidate])).toBe(candidate);
    expect(suggestName(candidate, ["unrelated", name])).toBe(name);
  });

  test.each([
    ["from_date", "to_date"],
    ["catalog", "target_catalog"],
    ["step_1", "step_2"],
    ["step_1", "step_12"],
    ["step_12", "step_21"],
    ["step", "step1"],
    ["123", "124"],
    ["leading_zero", "q_leading_zero"],
    ["leading_zero", "leading_q_zero"],
    ["leading_zero", "leading_zero_q"],
    ["leadingzero", "q-leading-zero"],
    ["load", "x_load"],
    ["aaaend", "aa_a_aend"],
    ["load", "load_x"],
    ["load", "lxoadx"],
    ["load", "laox"],
    ["ab", "abc"],
    ["x", "y"],
    ["ID", "id"],
    ["", "load"],
    ["_-", "load"],
    ["load", "lo  ad"],
  ])("rejects %s / %s in either direction", (name, candidate) => {
    expect(suggestName(name, [candidate])).toBeUndefined();
    expect(suggestName(candidate, [name])).toBeUndefined();
  });

  test.each([
    ["laod", ["load", "laid"]],
    ["load", ["LOAD", "loaf"]],
    ["run-date", ["run_date", "RunDate"]],
  ])("suggests nothing for ambiguous %s, regardless of order", (name, candidates) => {
    expect(suggestName(name, candidates)).toBeUndefined();
    expect(suggestName(name, [...candidates].reverse())).toBeUndefined();
  });

  test("repeated copies of the same candidate are one name", () => {
    expect(suggestName("laod", ["load", "load"])).toBe("load");
  });

  test("no candidates means no suggestion", () => {
    expect(suggestName("load", [])).toBeUndefined();
  });
});
