import { describe, expect, test } from "@jest/globals";
import { withoutValues } from "../../../bundle/diff/hiddenValues.js";

/** The CLI's own texts for a mistake in the YAML (v1.34.0), with `hunter` where it has a text from the file. */
const FILE = "/work/my shop (old)/databricks.yml";

describe("the CLI's words about a file it can't read, without the values in it", () => {
  test.each([
    ["invalid int value: hunter", "invalid int value"],
    ["invalid timestamp value: hunter: 2\nhunter", "invalid timestamp value"],
    ["unknown tag: !hunter", "unknown tag"],
    ["cyclic reference to anchor \"hunter\"", "cyclic reference to anchor"],
    ["key is not a scalar", "key is not a scalar"],
  ])("with its place: %s", (words, expected) => {
    const place = `failed to load ${FILE}: yaml (${FILE}:4:14): `;
    expect(withoutValues(`${place}${words}`)).toBe(`${place}${expected}`);
  });

  test.each([
    ["unknown anchor 'hunter' referenced", "unknown anchor"],
    ["did not find expected ',' or '}'", "did not find expected ',' or '}'"],
    ["mapping values are not allowed in this context", "mapping values are not allowed in this context"],
    ["found character that cannot start any token", "found character that cannot start any token"],
  ])("with its line: %s", (words, expected) => {
    for (const place of [`failed to load ${FILE}: yaml: line 5: `, "yaml: line 5: ", "yaml: "]) expect(withoutValues(`${place}${words}`)).toBe(`${place}${expected}`);
  });

  test("what isn't about the YAML stays whole", () => {
    const words = `${FILE}: no such file: 'resources/jobs.yml'`;
    expect(withoutValues(words)).toBe(words);
  });
});
