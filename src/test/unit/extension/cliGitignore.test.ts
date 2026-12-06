import { describe, expect, test } from "@jest/globals";
import { cliGitignore } from "../../../bundle/cliGitignore.js";

describe("CLI ignore patterns use Go-style regular expressions", () => {
  test("nested repetitions do not backtrack exponentially", () => {
    expect(cliGitignore("(a+)+$").ignores("a".repeat(4000) + "b")).toBe(false);
  });
  test("retains the CLI parser's character classes and repetitions", () => {
    expect(cliGitignore("[a-z]+.py").ignores("src/abc.py")).toBe(true);
    expect(cliGitignore("[a-z]+.py").ignores("src/123.py")).toBe(false);
  });
  test("invalid RE2 syntax does not establish an exclusion", () => {
    expect(cliGitignore("[unterminated").ignores("file.py")).toBe(false);
  });
});
