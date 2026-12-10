import { describe, expect, test } from "@jest/globals";
import { buildSync as esbuildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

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

const Banner = loadWebviewComponent("src/webview/components/ProfileChoiceBanner.jsx");
/** The banner's sentence and its buttons' labels. */
function shown(names: string[]): { text: string; buttons: string[] } {
  const html = renderToStaticMarkup(React.createElement(Banner, { names, onChooseProfile: () => {} }));
  const plain = (part: string) => part.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "");
  return {
    text: plain(/<span>(.*?)<\/span>/.exec(html)?.[1] ?? ""),
    buttons: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => plain(match[1]!)),
  };
}

describe("the several-profiles banner (#983)", () => {
  test("two profiles: a button each, and the sentence no longer repeats the names", () => {
    expect(shown(["dev", "dev-sp"])).toEqual({
      text: "Several Databricks sign-in profiles match this workspace. Choose the one to use for this target.",
      buttons: ["Use dev", "Use dev-sp"],
    });
  });
  test("three profiles: three buttons", () => {
    expect(shown(["a", "b", "c"]).buttons).toEqual(["Use a", "Use b", "Use c"]);
  });
  test("near miss, four profiles: the names in the sentence and one Choose profile button, as before", () => {
    expect(shown(["a", "b", "c", "d"])).toEqual({
      text: "Several Databricks sign-in profiles match this workspace (a, b, c, d). Choose the one to use for this target.",
      buttons: ["Choose profile"],
    });
  });
  test("near miss, no names reported: one Choose profile button", () => {
    expect(shown([])).toEqual({
      text: "Several Databricks sign-in profiles match this workspace. Choose the one to use for this target.",
      buttons: ["Choose profile"],
    });
  });
});
