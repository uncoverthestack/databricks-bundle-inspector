import { describe, expect, it } from "@jest/globals";
import { showsYearEndThanks } from "../../../extension/yearEndThanks.js";

describe("showsYearEndThanks (#1132)", () => {
  it("shows over the holidays, until the end of January 10", () => {
    expect(showsYearEndThanks(false, new Date(2026, 11, 23))).toBe(true);
    expect(showsYearEndThanks(false, new Date(2027, 0, 10, 23, 59, 59))).toBe(true);
  });

  it("stops by itself after January 10", () => {
    expect(showsYearEndThanks(false, new Date(2027, 0, 11))).toBe(false);
    expect(showsYearEndThanks(false, new Date(2028, 11, 23))).toBe(false);
  });

  it("never shows again once closed", () => {
    expect(showsYearEndThanks(true, new Date(2026, 11, 23))).toBe(false);
  });
});
