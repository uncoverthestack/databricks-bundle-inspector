import { describe, expect, test } from "@jest/globals";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";

/** The whole panel, bundled as the webview build does. */
const App = (() => {
  const file = path.resolve("src/webview/App.jsx");
  const result = buildSync({
    entryPoints: [file], bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic",
    external: ["react", "react-dom", "lucide-react"], loader: { ".css": "empty" }, logLevel: "error",
  });
  const mod = { exports: {} as { default: React.ComponentType<Record<string, unknown>> } };
  new Function("require", "module", "exports", result.outputFiles[0]!.text)(createRequire(file), mod, mod.exports);
  return mod.exports.default;
})();

/** What the CLI printed for a bundle with jobs. */
const recorded = JSON.parse(readFileSync("src/test/fixtures/multi-job-dag/validated-bundle.json", "utf8")) as ParsedBundleConfig;

const copyButton = async (parsedBundle: ParsedBundleConfig) => {
  const markup = renderToStaticMarkup(React.createElement(App, {
    parsedBundle, bundleRoot: "/repo", graph: await extractBundleGraph(parsedBundle), inspectedTargetMode: "probe",
    onCopyReviewSummary: () => {}, onCopyReviewReport: () => {},
  }));
  return /<button[^>]*aria-label="Copy review"[^>]*>/.exec(markup)?.[0];
};

describe("Copy review with no job open copies the whole bundle's report (#1311)", () => {
  test("on the bundle overview", async () => {
    expect(await copyButton(recorded)).toContain('title="Copy the full bundle report as Markdown"');
  });

  test("with nothing to draw, such as jobs defined in Python: never a job that isn't there", async () => {
    expect(await copyButton({ ...recorded, resources: {} })).toContain('title="Copy the full bundle report as Markdown"');
  });
});
