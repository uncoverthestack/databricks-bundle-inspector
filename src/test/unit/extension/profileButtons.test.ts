import { describe, expect, it } from "@jest/globals";
import { profileButtons } from "../../../webview/lib/profileButtons.js";

describe("one button per matching profile (#983)", () => {
  it("two or three names get a button each", () => {
    expect(profileButtons(["dev", "dev-sp"])).toBe(true);
    expect(profileButtons(["a", "b", "c"])).toBe(true);
  });
  it("near miss: four or more, one, or none keep the single Choose profile button", () => {
    expect(profileButtons(["a", "b", "c", "d"])).toBe(false);
    expect(profileButtons(["a"])).toBe(false);
    expect(profileButtons([])).toBe(false);
  });
});
