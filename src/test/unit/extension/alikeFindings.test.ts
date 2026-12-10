import { describe, expect, test } from "@jest/globals";
import { buildSync as esbuildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { alikeRuns } from "../../../webview/lib/alikeFindings.js";

const finding = (id: string, severity?: string) => ({ id, severity });
const shape = (items: Array<{ id: string; severity?: string | undefined }>) =>
  alikeRuns(items).map((run) => [run.first.id, run.rest.map((item) => item.id)]);

describe("findings that repeat under one heading (#986)", () => {
  test("three or more of one severity: the first is shown, the others fold behind it", () => {
    expect(shape([finding("a", "warning"), finding("b", "warning"), finding("c", "warning")])).toEqual([["a", ["b", "c"]]]);
  });
  test("near miss: two alike stay two rows", () => {
    expect(shape([finding("a", "warning"), finding("b", "warning")])).toEqual([["a", []], ["b", []]]);
  });
  test("a different severity under the same heading is not folded in, and keeps its place", () => {
    expect(shape([finding("a", "warning"), finding("x", "error"), finding("b", "warning"), finding("c", "warning")]))
      .toEqual([["a", ["b", "c"]], ["x", []]]);
  });
  test("rows with no severity (tasks, files) are never folded", () => {
    expect(shape([finding("a"), finding("b"), finding("c")])).toEqual([["a", []], ["b", []], ["c", []]]);
  });
});

function loadWebviewComponent(relativePath: string): React.ComponentType<Record<string, unknown>> {
  const result = esbuildSync({
    entryPoints: [path.resolve(relativePath)],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    jsx: "automatic",
    external: ["react", "react-dom", "lucide-react"],
  });
  const mod = { exports: {} as { default?: React.ComponentType<Record<string, unknown>> } };
  const req = createRequire(path.resolve(relativePath));
  const fn = new Function("require", "module", "exports", result.outputFiles[0]!.text);
  fn(req, mod, mod.exports);
  return mod.exports.default!;
}

describe("the Issues panel, as first drawn (#986)", () => {
  const Panel = loadWebviewComponent("src/webview/components/HeaderChipPanel.jsx");
  const item = (id: string, group: string, severity: string) =>
    ({ id, group, title: `finding ${id}`, subtitle: undefined, severity, kind: "file", file: "/b/job.yml", line: 1 });
  const html = renderToStaticMarkup(React.createElement(Panel, {
    title: "Issues",
    items: [
      ...["a", "b", "c", "d"].map((id) => item(id, "Notebook Paths", "warning")),
      item("x", "Dependencies", "error"),
      item("y", "Dependencies", "error"),
    ],
    onClose: () => {},
    onSelectItem: () => {},
  })).replace(/<!--.*?-->/g, "");

  test("four alike: one row and a line that says how many more", () => {
    expect(html).toContain("finding a");
    expect(html).not.toContain("finding b");
    expect(html).toContain("3 more like this");
  });
  test("the heading and the panel still count every finding", () => {
    expect(html).toContain("Notebook Paths · 4");
    expect(html).toContain("6 items");
  });
  test("near miss: two alike under another heading are both shown, with no fold line", () => {
    expect(html).toContain("finding x");
    expect(html).toContain("finding y");
    expect(html.match(/more like this/g)).toHaveLength(1);
  });
});
