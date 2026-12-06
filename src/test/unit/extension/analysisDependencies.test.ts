import { describe, expect, test } from "@jest/globals";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const sourceRoot = path.resolve(__dirname, "../../..");
const analysisRoot = path.join(sourceRoot, "bundle/analysis");

describe("shared analysis dependency direction", () => {
  test("analysis and its rule dependencies cannot import graph, extension or webview code, including type-only imports", () => {
    const visited = new Set<string>();
    const violations: string[] = [];
    function visit(file: string) {
      if (visited.has(file)) return;
      visited.add(file);
      for (const dependency of ts.preProcessFile(readFileSync(file, "utf8"), true, true).importedFiles) {
        const name = dependency.fileName;
        if (/^(vscode|react)(\/|$)/.test(name)) violations.push(`${file}: ${name}`);
        if (!name.startsWith(".")) continue;
        const resolved = path.resolve(path.dirname(file), name.replace(/\.js$/, ".ts"));
        if (!existsSync(resolved)) continue;
        const relative = path.relative(sourceRoot, resolved).split(path.sep).join("/");
        if (/^(bundle\/graph|extension|webview|cli)(\/|\.)/.test(relative)) violations.push(`${path.relative(sourceRoot, file)}: ${relative}`);
        else visit(resolved);
      }
    }
    for (const name of readdirSync(analysisRoot)) if (name.endsWith(".ts")) visit(path.join(analysisRoot, name));
    expect(visited.size).toBeGreaterThan(5);
    expect(violations).toEqual([]);
  });
});
