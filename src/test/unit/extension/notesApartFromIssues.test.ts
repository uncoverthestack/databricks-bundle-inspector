import { describe, expect, test } from "@jest/globals";
import { buildSync as esbuildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isNote, issueAndNoteWords, splitNotes } from "../../../webview/lib/issueSeverity.js";

/** A panel component, bundled as the webview build does and rendered to HTML. */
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

describe("a note is not an issue (#1008)", () => {
  test("only an information-level finding is a note; an unknown level counts as an issue", () => {
    expect(isNote("info")).toBe(true);
    expect(isNote("warning")).toBe(false);
    expect(isNote("error")).toBe(false);
    expect(isNote(undefined)).toBe(false);
  });

  test("splits findings in two, each in the order found, and the two add up", () => {
    const found = [{ id: "n1", severity: "info" }, { id: "e", severity: "error" }, { id: "n2", severity: "info" }, { id: "w", severity: "warning" }];
    const { issues, notes } = splitNotes(found);
    expect(issues.map((item) => item.id)).toEqual(["e", "w"]);
    expect(notes.map((item) => item.id)).toEqual(["n1", "n2"]);
    expect(issues.length + notes.length).toBe(found.length);
  });

  test("the words never call a note an issue", () => {
    expect(issueAndNoteWords(0, 1)).toBe("1 note");
    expect(issueAndNoteWords(2, 13)).toBe("2 issues, 13 notes");
    expect(issueAndNoteWords(1, 0)).toBe("1 issue");
    expect(issueAndNoteWords(0, 0)).toBe("No issues");
  });
});

describe("the header's Issues switch (#1008)", () => {
  const Toggle = loadWebviewComponent("src/webview/components/GraphModeToggle.jsx");
  const html = (props: Record<string, unknown>) =>
    renderToStaticMarkup(React.createElement(Toggle, { value: "all", onChange: () => {}, ...props }));
  const count = (markup: string, name: string) => new RegExp(`data-${name}-count="[^"]*"[^>]*>(\\d+)`).exec(markup)?.[1];

  test("counts errors and warnings as issues and notes beside them", () => {
    const markup = html({ issueCount: 2, noteCount: 13 });
    expect(count(markup, "issue")).toBe("2");
    expect(count(markup, "note")).toBe("13");
    expect(markup).toContain('title="13 notes"');
  });

  test("with only notes there is no issue count, and Issues can still be used to find them", () => {
    const markup = html({ issueCount: 0, noteCount: 1, nothingToFilterNote: undefined });
    expect(count(markup, "issue")).toBeUndefined();
    expect(count(markup, "note")).toBe("1");
    expect(markup).toContain('title="1 note"');
    expect(markup).not.toContain("aria-disabled");
  });

  test("with neither, Issues is dimmed as before", () => {
    const markup = html({ issueCount: 0, noteCount: 0, nothingToFilterNote: "No problems found in this job." });
    expect(markup).toContain('aria-disabled="true"');
    expect(count(markup, "note")).toBeUndefined();
  });
});

describe("the Issues list (#1008)", () => {
  const Panel = loadWebviewComponent("src/webview/components/HeaderChipPanel.jsx");
  const item = (id: string, group: string, severity?: string) =>
    ({ id, group, title: `finding ${id}`, subtitle: undefined, severity, kind: "file", file: "/b/job.yml", line: 1 });
  const html = (items: unknown[]) =>
    renderToStaticMarkup(React.createElement(Panel, { title: "Issues in This Job", items, onClose: () => {}, onSelectItem: () => {} }));

  test("errors and warnings come first, notes under their own heading, however they were found", () => {
    const markup = html([item("n", "Unused Parameters", "info"), item("e", "Missing Files", "error"), item("w", "Runtime", "warning")]);
    expect(markup).toContain("2 issues, 1 note");
    expect(markup).toContain("Notes · 1");
    const at = (text: string) => markup.indexOf(text);
    expect(at("finding e")).toBeLessThan(at("Notes · 1"));
    expect(at("finding w")).toBeLessThan(at("Notes · 1"));
    expect(at("Notes · 1")).toBeLessThan(at("finding n"));
  });

  test("only notes: no issue is counted", () => {
    const markup = html([item("n", "Unused Parameters", "info")]);
    expect(markup).toContain(">1 note<");
    expect(markup).not.toContain("1 issue");
  });

  test("near miss: no notes, no Notes heading; a list that isn't findings still counts items", () => {
    expect(html([item("e", "Missing Files", "error")])).not.toContain("Notes ·");
    const tasks = html([item("t1", "Tasks"), item("t2", "Tasks")]);
    expect(tasks).toContain("2 items");
    expect(tasks).not.toContain("Notes ·");
  });
});
