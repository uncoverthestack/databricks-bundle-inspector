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

const Banner = loadWebviewComponent("src/webview/components/SignInBanner.jsx");
const nothing = () => {};

/** The banner's stage, its words without the buttons, and its buttons' labels. */
function shown(signIn: Record<string, unknown>, props: Record<string, unknown> = {}) {
  const html = renderToStaticMarkup(
    React.createElement(Banner, {
      signIn: { target: "prod", ...signIn },
      onOpenTerminal: nothing,
      onCheckAgain: nothing,
      onOpenGuide: nothing,
      onChooseProfile: nothing,
      ...props,
    }),
  );
  return {
    stage: /data-sign-in-stage="([^"]*)"/.exec(html)?.[1],
    title: / title="([^"]*)"/.exec(html)?.[1],
    // The text between the tags, with each button left out.
    text: html
      .split(/<button[^>]*>[^<]*<\/button>/)
      .flatMap((part) => [...part.matchAll(/>([^<]+)/g)].map((match) => match[1]))
      .join("")
      .replaceAll("&#x27;", "'")
      .trim(),
    buttons: [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]!),
    warns: html.includes("bg-warning/10"),
  };
}

describe("the sign-in banner, one state at a time", () => {
  test("needs a sign-in: opens the terminal, checks again, explains itself", () => {
    expect(shown({ stage: "needed" }, { fallbackMessage: "no token" })).toEqual({
      stage: "needed",
      title: "Databricks CLI: no token",
      text: "Couldn't check prod. Sign in to try again.",
      buttons: ["Open Sign-in Terminal", "Check prod again", "What does this do?"],
      warns: true,
    });
  });

  test("the terminal is open, the sign-in is saved, the target is being checked", () => {
    expect(shown({ stage: "terminal" })).toMatchObject({
      text: "Press Enter in the terminal to start sign-in.",
      buttons: ["Check prod again", "What does this do?"],
      warns: false,
    });
    expect(shown({ stage: "updated" })).toMatchObject({
      text: "The Databricks CLI saved a sign-in.",
      buttons: ["Check prod again"],
      warns: false,
    });
    expect(shown({ stage: "checking" })).toEqual({ stage: "checking", title: undefined, text: "Checking prod…", buttons: [], warns: false });
  });

  test("a sign-in that can't work here says why, and never offers the terminal, whatever the stage", () => {
    for (const stage of ["needed", "terminal"]) {
      expect(shown({ stage, blockedReason: "the bundle names no workspace" })).toMatchObject({
        stage: "blocked",
        text: "Couldn't check prod: you need to sign in, and the bundle names no workspace.",
        buttons: ["Check prod again", "What does this do?"],
        warns: true,
      });
    }
  });

  test("before the click it names the profile, and offers to change only the one from the settings", () => {
    const setting = shown({ stage: "needed", signsInAs: { profile: "team", source: "setting" } });
    expect(setting.text).toContain("Signs in as team, the profile in your settings.");
    expect(setting.buttons).toContain("Change");
    const existing = shown({ stage: "needed", signsInAs: { profile: "team", source: "existing" } });
    expect(existing.text).toContain("Signs in again as team, your profile for this workspace.");
    expect(existing.buttons).not.toContain("Change");
    // Only before the click: once the terminal is open the name is in it.
    expect(shown({ stage: "terminal", signsInAs: { profile: "team", source: "setting" } }).text).not.toContain("team");
  });
});
