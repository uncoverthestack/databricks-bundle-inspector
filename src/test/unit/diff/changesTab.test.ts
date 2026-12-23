import { describe, expect, test } from "@jest/globals";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { changedBundle } from "../../changedBundle.js";

/** The tab as it opens: a bundle with more boxes than fit opens on **Changed**, a small one on **All**. */
const ChangesApp = (() => {
  const file = path.resolve("src/webview/ChangesApp.jsx");
  const { outputFiles } = buildSync({ entryPoints: [file], bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", external: ["react", "react-dom", "lucide-react"], loader: { ".css": "empty" } });
  const mod = { exports: {} as { default: React.ComponentType<Record<string, unknown>> } };
  new Function("require", "module", "exports", outputFiles[0]!.text)(createRequire(file), mod, mod.exports);
  return mod.exports.default;
})();

async function opened(old: string, now: string) {
  const { diff, drawn } = await changedBundle(old, now);
  const view = { state: "compared", bundleName: "shop", comparedWith: { choice: "branch", branch: "main" }, target: null, diff, drawn };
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
    expect(words).toContain("Variable catalog shop → store The next deploy may delete and recreate 23 schemas and 1 volume. databricks.yml:1 Schemas s1 s2 s3 s4 s5 s6 s7 s8 s9 s10 and 13 more Volume v1");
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
