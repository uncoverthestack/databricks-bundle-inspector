import { describe, expect, test } from "@jest/globals";
import { buildSync as esbuildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pipelineOwnSettings } from "../../../bundle/computeSettings.js";
import { hasDataFlowPage, pipelinePanel, type PipelineViewModel } from "../../../webview/lib/pipelineView.js";

// Hand-worked cases on the model the panel shows (issue 436). The facts they start from (the
// pipeline's YAML, its sources' state, its SQL data flow) are built and tested elsewhere.
const view = (extra: Partial<PipelineViewModel> = {}): PipelineViewModel => ({
  key: "bronze",
  id: "resources.pipelines.bronze",
  name: "bronze",
  mode: "Triggered",
  serverless: false,
  development: false,
  sources: [],
  runBy: [],
  secrets: [],
  issues: [],
  ...extra,
});
const source = (path: string, line: number) => ({ kind: "file" as const, path, status: "found" as const, file: "/b/p.yml", line });
const issue = (id: string, line: number) => ({ id, severity: "error" as const, kind: "k", title: id, file: "/b/p.yml", line });
const flow = (sqlFiles: number, kinds: string[], notRead: { file: string; reason: string }[] = []) =>
  ({ sqlFiles, notRead, unread: [], edges: [], nodes: kinds.map((kind, i) => ({ id: `n${i}`, kind })) }) as unknown as NonNullable<PipelineViewModel["dataFlow"]>;

describe("pipelinePanel", () => {
  test("names the pipeline only when its name differs from the key, filled in", () => {
    expect(pipelinePanel(view()).name).toBeUndefined();
    expect(pipelinePanel(view({ name: "${bundle.target}-bronze" }), (v) => v.replace("${bundle.target}", "dev")).name).toBe("dev-bronze");
  });

  test("settings on one line; never says classic, since the workspace may pick serverless", () => {
    expect(pipelinePanel(view()).settings).toBe("Triggered");
    expect(pipelinePanel(view({ serverless: true, mode: "Continuous", development: true })).settings).toBe(
      "Serverless · Continuous · Development mode",
    );
  });

  test("says how it runs from the jobs that run it (issue 542)", () => {
    const runner = { jobKey: "j", jobName: "j", taskKey: "t" };
    expect(pipelinePanel(view({ runBy: [runner] })).settings).toBe("Starts when its job runs");
    expect(pipelinePanel(view({ runBy: [runner, { ...runner, jobKey: "c", continuous: true }] })).settings).toBe("Continuous");
    expect(pipelinePanel(view({ mode: "Continuous", runBy: [runner] })).settings).toBe("Continuous");
    expect(pipelinePanel(view({ serverless: true, runBy: [runner] })).settings).toBe("Serverless · Starts when its job runs");
  });

  test("writes to the catalog and schema that are set", () => {
    expect(pipelinePanel(view()).writesTo).toBeUndefined();
    expect(pipelinePanel(view({ catalog: "main", schema: "bronze" })).writesTo).toBe("main.bronze");
    expect(pipelinePanel(view({ schema: "bronze" })).writesTo).toBe("bronze");
  });

  test("each problem sits under the source on its line, and only there", () => {
    const panel = pipelinePanel(view({ sources: [source("a.sql", 5), source("b.py", 6)], issues: [issue("on_a", 5), issue("on_pipeline", 2)] }));
    expect(panel.sources.map((row) => row.issues.map((i) => i.id))).toEqual([["on_a"], []]);
    expect(panel.otherIssues.map((i) => i.id)).toEqual(["on_pipeline"]);
  });

  test("data flow: a summary and a link with SQL sources", () => {
    expect(pipelinePanel(view({ dataFlow: flow(2, ["materialized_view", "streaming_table", "outside"]) })).dataFlow).toEqual({
      summary: "Creates 2 tables and views, reads 1 from outside.",
      opens: true,
    });
    expect(pipelinePanel(view({ dataFlow: flow(1, ["view"]) })).dataFlow?.summary).toBe("Creates 1 table or view.");
    expect(pipelinePanel(view({ dataFlow: flow(1, []) })).dataFlow).toEqual({ summary: "No tables or views found in this pipeline's SQL.", opens: true });
  });

  test("data flow: no link without SQL sources, and says why", () => {
    const python = flow(0, [], [{ file: "a.py", reason: "Python" }]);
    expect(pipelinePanel(view({ dataFlow: python })).dataFlow).toEqual({ summary: "From SQL sources only. This pipeline's are Python.", opens: false });
    const notebook = flow(0, [], [{ file: "a.py", reason: "Python" }, { file: "n.py", reason: "notebook" }]);
    expect(pipelinePanel(view({ dataFlow: notebook })).dataFlow?.summary).toBe("From SQL sources only. This pipeline has none.");
    expect(pipelinePanel(view()).dataFlow).toBeUndefined();
  });
});

describe("hasDataFlowPage", () => {
  test("only a pipeline with SQL sources", () => {
    expect(hasDataFlowPage(view({ dataFlow: flow(1, []) }))).toBe(true);
    expect(hasDataFlowPage(view({ dataFlow: flow(0, []) }))).toBe(false);
    expect(hasDataFlowPage(view())).toBe(false);
    expect(hasDataFlowPage(undefined)).toBe(false);
  });
});

function loadWebviewComponent(relativePath: string) {
  const result = esbuildSync({
    entryPoints: [path.resolve(relativePath)],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    jsx: "automatic",
    external: ["react", "react-dom", "lucide-react"],
  });
  const mod = { exports: {} as { default?: React.ComponentType<any> } };
  const req = createRequire(path.resolve(relativePath));
  const fn = new Function("require", "module", "exports", result.outputFiles[0]!.text);
  fn(req, mod, mod.exports);
  return mod.exports.default!;
}

describe("PipelineDetails own settings (issue 542)", () => {
  const PipelineDetails = loadWebviewComponent("src/webview/components/PipelineDetails.jsx");
  const render = (config: Record<string, unknown>, openSections = new Set<string>()) =>
    renderToStaticMarkup(
      React.createElement(PipelineDetails, {
        view: view(),
        panel: pipelinePanel(view()),
        settings: pipelineOwnSettings(config, undefined, { root_path: 9, configuration: 4, run_as: 6 }, "/b/p.yml"),
        openSections,
        onSelectItem: () => {},
        onOpenDataFlow: () => {},
      }),
    );

  test("configuration starts folded, says how many, and opens to its values", () => {
    const config = { configuration: { env: "dev", source_schema: "raw_orders" } };
    expect(render(config)).toContain("2 set");
    expect(render(config)).not.toContain("raw_orders");
    expect(render(config, new Set(["Configuration"]))).toContain("raw_orders");
  });

  test("one configuration value still folds, since a value alone does not say its key", () => {
    const config = { configuration: { env: "dev-only" } };
    expect(render(config)).toContain("1 set");
    expect(render(config)).not.toContain("dev-only");
  });

  test("a long configuration opens to five rows and says how many more", () => {
    const configuration = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`key_${i}`, `value_${i}`]));
    const html = render({ configuration }, new Set(["Configuration"]));
    expect(html).toContain("value_4");
    expect(html).not.toContain("value_5");
    expect(html).toContain("Show 2 more");
  });

  test("the channel sits under Settings, and other fields are links to their line", () => {
    const html = render({ channel: "PREVIEW", root_path: "src" });
    expect(html).toContain("Preview");
    expect(html).toMatch(/<button[^>]*data-overview-also-set="root_path"[^>]*title="Open line 9"/);
  });

  test("a section's YAML link shows once it is open, and run as has its own on the line", () => {
    const config = { configuration: { a: "1" }, run_as: { user_name: "b@example.com" } };
    expect(render(config)).not.toContain('title="Open line 4"');
    expect(render(config, new Set(["Configuration"]))).toContain('title="Open line 4"');
    expect(render(config)).toContain('title="Open line 6"');
  });

  test("compute, alerts and run as are one folded line each; run as shows its value", () => {
    const html = render({ photon: true, notifications: [{ email_recipients: ["a@example.com"], alerts: ["on-flow-failure"] }], run_as: { user_name: "b@example.com" } });
    expect(html.match(/data-bundle-section="[^"]+"/g)).toEqual(['data-bundle-section="Compute"', 'data-bundle-section="Alerts"', 'data-bundle-section="Runs as"']);
    expect(html.match(/1 set/g)).toHaveLength(2);
    expect(html).not.toContain("a@example.com");
    expect(html).toContain("b@example.com");
  });

  test("nothing is added for a pipeline that sets nothing more", () => {
    expect(renderToStaticMarkup(React.createElement(PipelineDetails, {
      view: view(),
      panel: pipelinePanel(view()),
      settings: pipelineOwnSettings({ name: "bronze", libraries: [] }),
      onSelectItem: () => {},
      onOpenDataFlow: () => {},
    }))).not.toContain("data-pipeline-own-settings");
  });
});

describe("PipelineDetails & BundleOverview runtime secrets (#605)", () => {
  test("PipelineDetails renders Runtime secrets with file:line navigation only when present", () => {
    const PipelineDetails = loadWebviewComponent("src/webview/components/PipelineDetails.jsx");
    const withSecrets = view({ runtimeSecrets: [{ file: "/b/src/pipe.py", line: 14 }] });
    const htmlWith = renderToStaticMarkup(
      React.createElement(PipelineDetails, {
        view: withSecrets,
        panel: pipelinePanel(withSecrets),
        onSelectItem: () => {},
        onOpenFile: () => {},
        onOpenDataFlow: () => {},
      }),
    );
    expect(htmlWith).toContain("data-pipeline-runtime-secrets");
    expect(htmlWith).toContain("Runtime secrets");
    expect(htmlWith).toContain("Set at run time");
    expect(htmlWith).toContain("pipe.py:14");

    const withoutSecrets = view();
    const htmlWithout = renderToStaticMarkup(
      React.createElement(PipelineDetails, {
        view: withoutSecrets,
        panel: pipelinePanel(withoutSecrets),
        onSelectItem: () => {},
        onOpenFile: () => {},
        onOpenDataFlow: () => {},
      }),
    );
    expect(htmlWithout).not.toContain("data-pipeline-runtime-secrets");
    expect(htmlWithout).not.toContain("Runtime secrets");
  });

  test("BundleOverview suppresses generic runtimeSecrets duplication for pipelines while keeping it for jobs", () => {
    const BundleOverview = loadWebviewComponent("src/webview/components/BundleOverview.jsx");
    const pipeView = view({ runtimeSecrets: [{ file: "/b/src/pipe.py", line: 9 }] });
    const pipelines = new Map([["resources.pipelines.bronze", { view: pipeView, panel: pipelinePanel(pipeView) }]]);
    const overview = {
      groups: [
        {
          id: "pipelines",
          name: "Pipelines",
          column: "workloads",
          items: [
            {
              id: "resources.pipelines.bronze",
              kind: "pipeline",
              label: "bronze",
              source: "bundle",
              hasChecks: true,
              problems: { errors: 0, warnings: 0 },
              runtimeSecrets: [{ label: "Set at run time", taskNames: [] }],
            },
            {
              id: "resources.jobs.j",
              kind: "job",
              label: "j",
              source: "bundle",
              hasChecks: true,
              problems: { errors: 0, warnings: 0 },
              runtimeSecrets: [{ label: "From parameter p", taskNames: ["t1"] }],
            },
          ],
        },
      ],
      links: [],
      bundleWide: { errors: 0, warnings: 0 },
    };

    const pipeHtml = renderToStaticMarkup(
      React.createElement(BundleOverview, {
        overview,
        selectedId: "resources.pipelines.bronze",
        onSelect: () => {},
        onOpen: () => {},
        pipelines,
      }),
    );
    expect(pipeHtml).toContain("data-pipeline-runtime-secrets");
    expect(pipeHtml).toContain("pipe.py:9");
    expect(pipeHtml).not.toContain("data-overview-runtime-secrets");

    const jobHtml = renderToStaticMarkup(
      React.createElement(BundleOverview, {
        overview,
        selectedId: "resources.jobs.j",
        onSelect: () => {},
        onOpen: () => {},
        pipelines,
      }),
    );
    expect(jobHtml).toContain("data-overview-runtime-secrets");
    expect(jobHtml).toContain("From parameter p");
  });
});
