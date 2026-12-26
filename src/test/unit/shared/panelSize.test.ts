import { describe, expect, test } from "@jest/globals";
import { panelSizeIn } from "../../../shared/panelSize.js";

describe("the side panel's size from the page, or from an older version (#1271)", () => {
  test.each([
    [{ width: 480 }, { width: 480 }],
    [{ width: 480.6, height: 300.2 }, { width: 481, height: 300 }],
    // The normal size of both: what a double-click leaves.
    [{}, {}],
    // One that can't be a size doesn't take the other one with it.
    [{ width: "480", height: 300 }, { height: 300 }],
    [{ width: Number.NaN, height: 0 }, {}],
    [{ width: Number.POSITIVE_INFINITY, height: -20 }, {}],
    [{ width: 1e9 }, {}],
    [{ width: null, depth: 3 }, {}],
  ])("%j is %j", (value, size) => {
    expect(panelSizeIn(value)).toEqual(size);
  });

  test.each([undefined, null, 480, "480"])("%j is no size", (value) => {
    expect(panelSizeIn(value)).toBeUndefined();
  });
});
