/*!
 * Pattern translation adapted from sabhiram/go-gitignore, commit 525f6e181f06,
 * the parser used by Databricks CLI v1.30.0. npm `ignore` follows Git instead:
 * middle slashes anchor patterns there and `src/*` does not match `src/`.
 * Keep these differences, including matching ancestor directories before files.
 *
 * The MIT License (MIT)
 *
 * Copyright (c) 2015 Shaba Abhiram
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 */
import { RE2JS } from "re2js";

export interface CliGitignore {
  ignores(path: string): boolean;
}

/** The rules in a `.gitignore` file's text, or in a list with one rule per entry. */
export function cliGitignore(rules: string | readonly string[]): CliGitignore {
  const patterns: { expression: RE2JS; negate: boolean }[] = [];
  for (const raw of typeof rules === "string" ? rules.split("\n") : rules) {
    let line = raw.replace(/\r+$/, "");
    if (line.startsWith("#")) continue;
    line = line.replace(/^ +| +$/g, "");
    if (!line) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    if (/^\\[#!]/.test(line)) line = line.slice(1);
    if (/([^/\\+])\/.*\*\./.test(line) && !line.startsWith("/")) line = "/" + line;
    // This compiles the CLI's pattern language; backslashes and RE2 operators
    // intentionally retain their meaning. It is not a plaintext regex escaper.
    line = [...line].map(character => character === "." ? "\\." : character).join("");
    const star = "#$~";
    if (line.startsWith("/**/")) line = line.slice(1);
    line = line.replace(/\/\*\*\//g, "(/|/.+/)")
      .replace(/\*\*\//g, `(|.${star}/)`)
      .replace(/\/\*\*/g, `(|/.${star})`)
      .replace(/\\\*/g, `\\${star}`)
      .replace(/\*/g, "([^/]*)");
    line = [...line].map(character => character === "?" ? "\\?" : character).join("").replaceAll(star, "*");
    const end = line.endsWith("/") ? "(|.*)$" : "(|/.*)$";
    const expression = line.startsWith("/") ? "^(|/)" + line.slice(1) + end : "^(|.*/)" + line + end;
    // Go's regexp engine is not a backtracking JavaScript RegExp. Use RE2 so
    // nested repetitions in a repository's patterns cannot stall inspection.
    try { patterns.push({ expression: RE2JS.compile(expression), negate }); }
    catch { /* The CLI parser also drops a pattern that does not compile. */ }
  }
  return { ignores(path) {
    let ignored = false;
    for (const { expression, negate } of patterns) {
      if (expression.matcher(path).find()) ignored = !negate;
    }
    return ignored;
  } };
}
