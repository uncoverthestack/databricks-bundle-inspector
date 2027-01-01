import { describe, expect, test } from "@jest/globals";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComparedWith } from "../../../shared/changesMessages.js";
import { changedBundle } from "../../changedBundle.js";

/** The tab as it opens: a bundle with more boxes than fit opens on **Changed**, a small one on **All**. */
const ChangesApp = (() => {
  const file = path.resolve("src/webview/ChangesApp.jsx");
  const { outputFiles } = buildSync({ entryPoints: [file], bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", external: ["react", "react-dom", "lucide-react"], loader: { ".css": "empty" } });
  const mod = { exports: {} as { default: React.ComponentType<Record<string, unknown>> } };
  new Function("require", "module", "exports", outputFiles[0]!.text)(createRequire(file), mod, mod.exports);
  return mod.exports.default;
})();

async function opened(old: Parameters<typeof changedBundle>[0], now: Parameters<typeof changedBundle>[1], options: Parameters<typeof changedBundle>[2] = {}, comparedWith: ComparedWith = { choice: "branch", branch: "main" }) {
  const { diff, drawn } = await changedBundle(old, now, options);
  const view = { state: "compared", bundleName: "shop", comparedWith, target: null, diff, drawn };
  const html = renderToStaticMarkup(React.createElement(ChangesApp, { latest: view, view, post: () => {} }));
  return {
    html,
    boxes: [...html.matchAll(/data-overview-item="([^"]+)"/g)].map(([, id]) => id!.replace("resources.", "")),
    words: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
  };
}

const many = (count: number, each: (index: number) => string) => Array.from({ length: count }, (_, index) => each(index + 1)).join("\n");
/** Forty jobs that take their node type from a variable, and a schema and a volume in the catalog of another. */
const bundle = ({ catalog = "shop", node = "small", retries = 1 } = {}) => `variables:
  catalog: { default: ${catalog} }
  node: { default: ${node} }
resources:
  schemas: { raw: { name: raw, catalog_name: "\${var.catalog}" } }
  jobs:
${many(40, (index) => `    job_${index}: { max_concurrent_runs: ${index === 1 ? retries : 1}, tasks: [{ task_key: t, new_cluster: { node_type_id: "\${var.node}", num_workers: 1, spark_version: x }, notebook_task: { notebook_path: ./a.py } }] }`)}
targets: { dev: {}, prod: {} }
`;

describe("the Bundle Changes tab when it opens on a big bundle", () => {
  test("shows all that changed when nobody edited anything but variables, warnings or not", async () => {
    const { boxes, words } = await opened(bundle(), bundle({ catalog: "store", node: "big" }));
    expect(boxes).toEqual(expect.arrayContaining(["schemas.raw", "jobs.job_1", "jobs.job_40"]));
    expect(words).not.toContain("with no changes");
  });

  test("names ten resources of a kind in one warning, and says how many more there are", async () => {
    const text = (catalog: string) => `variables: { catalog: { default: ${catalog} } }
resources:
  schemas:
${many(23, (index) => `    s${index}: { name: s${index}, catalog_name: "\${var.catalog}" }`)}
  volumes: { v1: { name: v1, schema_name: s, catalog_name: "\${var.catalog}" } }
targets: { dev: {} }
`;
    const { words, html } = await opened(text("shop"), text("store"));
    expect(html.match(/data-joined-check="24"/g)).toHaveLength(1);
    expect(html).not.toContain("data-change-card");
    expect(words).toContain("Variable catalog shop → store The next deploy may delete and recreate 23 schemas and 1 volume. Everything in them may be lost. databricks.yml:1 Schemas s1 s2 s3 s4 s5 s6 s7 s8 s9 s10 and 13 more Volume v1");
  });

  test("gives every \"and 3 more\" an arrow and a click that shows them", async () => {
    // More than fits of everything: files, code files, targets with changes of their own, warnings, folded and single resources.
    const text = (value: number): Record<string, string> => ({
      "databricks.yml": `include: [parts/*.yml]
variables: { catalog: { default: shop${value} }, node: { default: size${value} } }
resources:
  schemas:
${many(12, (index) => `    s${index}: { name: s${index}, catalog_name: "\${var.catalog}" }`)}
targets:
${many(7, (index) => `  t${index}: { resources: { jobs: { own_${index}: { name: own${value} } } } }`)}
`,
      ...Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`parts/p${index}.yml`, `resources: { jobs: { job_${index}: { name: "job ${index * value}", description: "\${var.node}" } } }\n`])),
    });
    const { html } = await opened(text(1), text(2), { changedFiles: Array.from({ length: 9 }, (_, index) => ({ file: `src/f${index}.py`, change: "changed" as const })) });
    const all = html.match(/and \d+ more/g)!.length;
    const buttons = [...html.matchAll(/<button[^>]*data-more="true"[^>]*>(?:(?!<\/button>).)*<\/button>/gs)].map(([button]) => button);
    const words = buttons.map((button) => [...button.matchAll(/>([^<]+)/g)].map(([, text]) => text).join("").trim());
    // The targets, the files, the schemas to check, what uses each variable, the single resources and the code files.
    expect(words).toEqual(["and 4 more targets", "and 9 more", "and 2 more", "and 9 more", "and 11 more", "and 3 more", "and 4 more"]);
    // Once shown and, for all but the targets, once more with what they are, for a screen reader.
    expect(all).toBe(words.length + 6);
    for (const button of buttons) {
      expect(button).toContain('aria-expanded="false"');
      expect(button).toContain("<svg");
    }
  });

  test("shows a changed file on what uses it, once in the list of files, and the rest apart", async () => {
    const { words, html, boxes } = await opened(bundle(), bundle(), { changedFiles: [{ file: "a.py", change: "changed", lines: { added: 12, removed: 3 } }, { file: "lib/x.py", change: "added", lines: { added: 5, removed: 0 } }] });
    expect(boxes).toContain("jobs.job_40");
    expect(words).toContain("Compared with main 1 change.");
    expect(words).toContain("Changed files a.py +12 −3 Open diff");
    expect(words).toContain("40 jobs, same change in task t a.py changed +12 −3 job_1 job_2 job_3 and 37 more");
    expect(words).toContain("Not compared 1 code file changed that no resource names. Code that runs may still use it: lib/x.py + new +5");
    expect(html).toContain('aria-label="12 lines added, 3 removed"');
    expect(html.match(/data-open-diff="a\.py"/g)).toHaveLength(1);
  });

  test("lists a file that went with its task among the changed files, and counts it as no change of its own", async () => {
    const text = (...tasks: string[]) => `resources: { jobs: { a: { tasks: [${tasks.map((key) => `{ task_key: ${key}, notebook_task: { notebook_path: ${key}.py } }`).join(", ")}] } } }\ntargets: { dev: {} }\n`;
    const { words } = await opened(text("load", "export"), text("load"), { changedFiles: [{ file: "export.py", change: "removed", lines: { added: 0, removed: 4 } }] });
    expect(words).toContain("Compared with main 1 change.");
    expect(words).toContain("Changed files databricks.yml 1 change Open diff export.py Removed file −4 Open file");
    expect(words).not.toContain("Not compared");
  });

  test("says that a file is new or gone, and offers to open it, with no diff to show", async () => {
    const jobs = (...names: string[]) => `resources: { jobs: { ${names.map((name) => `${name}: { name: ${name} }`).join(", ")} } }\n`;
    const root = "include: [jobs/*.yml]\ntargets: { dev: {} }\n";
    const { words } = await opened(
      { "databricks.yml": root, "jobs/gone.yml": jobs("gone"), "jobs/kept.yml": jobs("kept") },
      { "databricks.yml": root, "jobs/kept.yml": jobs("kept", "more"), "jobs/new.yml": jobs("one", "two") },
      { bundleFiles: [{ file: "jobs/gone.yml", change: "removed" }, { file: "jobs/new.yml", change: "added" }] },
    );
    expect(words).toContain("Changed files jobs/new.yml New file Open file jobs/gone.yml Removed file Open file jobs/kept.yml 1 change Open diff");
  });

  test("keeps every box in view when only the bundle's own settings changed, and never calls it a warning", async () => {
    const text = (folder: string) => `workspace: { root_path: /Shared/${folder} }\n${bundle()}`;
    const { boxes, words, html } = await opened(text("a"), text("b"));
    expect(boxes).toEqual(expect.arrayContaining(["schemas.raw", "jobs.job_1", "jobs.job_40"]));
    expect(words).toContain("Compared with main 1 change.");
    expect(words).toContain("All changes Bundle settings workspace.root_path changed /Shared/a → /Shared/b A deploy may create a second copy. databricks.yml:1");
    expect(words).toContain("Only the bundle&#x27;s own settings changed.");
    expect(html).not.toContain("data-check-before-deploy");
    expect(html).not.toContain("data-change-badge");
  });

  test("a changed variable is one row, with a kind of its own and links to what uses it", async () => {
    const { words, html } = await opened(bundle(), bundle({ node: "big" }));
    expect(words).toContain("Bundle settings variable node changed small → big databricks.yml:3 Used by 40 resources job_1 job_2 job_3 and 37 more");
    expect(words).toContain("Changes All kinds 1 Compute and packages 1 Bundle settings 1");
    expect(html.match(/data-bundle-setting="/g)).toHaveLength(1);
    expect(html).not.toContain("data-change-fold");
  });

  test("lists ten of the bundle's settings, and the rest behind a click", async () => {
    const text = (value: string) => `variables:\n${many(14, (index) => `  v${index}: { default: ${value} }`)}\n${bundle().replace(/^variables:\n/, "")}`;
    const { words, html } = await opened(text("a"), text("b"));
    expect(html.match(/data-bundle-setting="/g)).toHaveLength(10);
    expect(words).toContain("14 changes.");
    expect(html).toContain('data-more-settings="true"');
  });

  test("never says a resource it leaves out has no changes when a variable changed it", async () => {
    const { boxes, words } = await opened(bundle(), bundle({ node: "big", retries: 2 }));
    expect(boxes).toContain("jobs.job_1");
    expect(boxes).not.toContain("jobs.job_2");
    expect(words).toMatch(/\d+ other resources Show all/);
    expect(words).not.toContain("with no changes");
  });

  test("says so when they have none", async () => {
    const { boxes, words } = await opened(bundle(), bundle({ retries: 2 }));
    expect(boxes).not.toContain("jobs.job_2");
    expect(words).toMatch(/\d+ resources with no changes Show all/);
  });
});

describe("which branch the changes are on, and which one they are compared with", () => {
  const text = (name: string) => `resources: { schemas: { raw: { name: ${name}, catalog_name: shop } } }\ntargets: { dev: {} }\n`;
  const picked: ComparedWith = { choice: "branch", branch: "example/work", current: "main", leftIt: false, commitsAhead: 5 };
  /** The names in sentences, drawn as branches, in order. */
  const branches = (html: string) => [...html.matchAll(/<span title="([^"]+)" data-branch-name/g)].map(([, name]) => name);
  /** The names that open a list, with what a screen reader says of them. */
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]*: (?:switch|compare)[^"]*)"/g)].map(([, label]) => label);

  test("both open a list, and pointed at, the second says from which commit", async () => {
    const { html, words } = await opened(text("raw"), text("raw_v2"), {}, picked);
    expect(words).toContain("You are on main Compared with example/work 1 change.");
    expect(buttons(html)).toEqual(["main: switch to another branch", "example/work: compare with another branch or tag"]);
    expect(html).toContain('title="Compared with the last commit shared with example/work. Click to pick another branch or tag."');
  });

  test("what the other branch has is one line and a way to see it, with changes here or without", async () => {
    const none = await opened(text("raw"), text("raw"), {}, picked);
    expect(none.words).toContain("No settings changed on main . example/work is 5 commits ahead for this bundle. Show what&#x27;s ahead ›");
    expect(branches(none.html)).toEqual(["main", "example/work"]);
    expect((await opened(text("raw"), text("raw_v2"), {}, picked)).words).toContain("1 change. example/work is 5 commits ahead for this bundle. Show what&#x27;s ahead ›");
    const { commitsAhead: _, ...level } = picked;
    const plain = await opened(text("raw"), text("raw"), {}, level);
    expect([plain.words.includes("No settings changed."), plain.html.includes("data-is-ahead")]).toEqual([true, false]);
  });

  test("shown, a strip says whose changes they are, and nothing calls them yours to deploy", async () => {
    const { commitsAhead: _, ...rest } = picked;
    // Another catalog: the schema may be recreated.
    const { html, words } = await opened(text("raw"), text("raw").replace("catalog_name: shop", "catalog_name: store"), {}, { ...rest, showsAhead: true });
    expect(words).toContain("Ahead on example/work , not on main yet ‹ Back to your changes");
    expect(words).toContain("Ahead in shop");
    expect(words).toContain("You are on main Looking at example/work 1 change ahead.");
    expect(words).toContain("Check before this is deployed");
    expect(words).not.toContain("before you deploy");
    expect(html).toContain('title="Compared with the last commit shared with main. Click to pick another branch or tag."');
    expect(html).not.toContain("data-is-ahead");
    expect((await opened(text("raw"), text("raw"), {}, { ...rest, showsAhead: true })).words).toContain("No settings changed on example/work .");
    // Git hasn't said what is checked out.
    const { current: __, ...unknown } = rest;
    expect((await opened(text("raw"), text("raw_v2"), {}, { ...unknown, showsAhead: true })).words).toContain("Ahead on example/work ‹ Back to your changes");
  });

  test.each([
    ["a tag", { name: "v1.0.2", isTag: true as const }, "lucide-tag"],
    ["a commit", { name: "9930bb3" }, "lucide-git-commit-horizontal"],
  ])("with %s checked out, both sides are still named, and it doesn't look like a branch", async (_, detached, icon) => {
    const { current: __, ...rest } = picked;
    const { name } = detached;
    const none = await opened(text("raw"), text("raw"), {}, { ...rest, detached });
    expect(none.words).toContain(`You are on ${name} · no branch Compared with example/work No settings changed on ${name} . example/work is 5 commits ahead`);
    expect(buttons(none.html)).toEqual([`${name}: switch to a branch`, "example/work: compare with another branch or tag"]);
    // In the button, and in the sentence.
    expect(none.html.split(icon).length - 1).toBe(2);
    const { commitsAhead: ___, ...level } = rest;
    const ahead = await opened(text("raw"), text("raw_v2"), {}, { ...level, detached, showsAhead: true });
    expect(ahead.words).toContain(`Ahead on example/work , not on ${name} yet ‹ Back to your changes`);
    expect(ahead.html).toContain(`title="Compared with the last commit shared with ${name}. Click to pick another branch or tag."`);
  });

  test("a picked tag has the icon of a tag wherever it is named, and a branch keeps its own", async () => {
    const icons = (html: string) => [html.split("lucide-tag").length - 1, html.split("lucide-git-branch").length - 1];
    const tag: ComparedWith = { ...picked, branch: "v1.0.1", isTag: true };
    const none = await opened(text("raw"), text("raw"), {}, tag);
    expect(none.words).toContain("You are on main Compared with v1.0.1 No settings changed on main . v1.0.1 is 5 commits ahead for this bundle.");
    expect(buttons(none.html)).toEqual(["main: switch to another branch", "v1.0.1: compare with another branch or tag"]);
    // Each once in its button and once in a sentence.
    expect(icons(none.html)).toEqual([2, 2]);
    const { commitsAhead: _, ...level } = tag;
    const ahead = await opened(text("raw"), text("raw"), {}, { ...level, showsAhead: true });
    expect(ahead.words).toContain("Ahead on v1.0.1 , not on main yet");
    expect(ahead.words).toContain("No settings changed on v1.0.1 .");
    // The strip, its button and the sentence; the branch in the strip and its button.
    expect(icons(ahead.html)).toEqual([3, 2]);
  });

  test("the last commit is no branch, and before Git has answered nothing is made up", async () => {
    const last = await opened(text("raw"), text("raw_v2"), {}, { choice: "lastCommit", current: "main" });
    expect([last.words.includes("You are on main Compared with your last commit 1 change."), buttons(last.html)]).toEqual([true, ["main: switch to another branch", "your last commit: compare with another branch or tag"]]);
    const unknown = await opened(text("raw"), text("raw_v2"), {}, { choice: "start", branch: "main" });
    expect(unknown.words).not.toContain("You are on");
  });
});
