import { describe, expect, test } from "@jest/globals";
import { buildSync as esbuildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildBundleOverview, type BundleOverview, type OverviewBundle } from "../../../bundle/bundleOverview.js";
import { bundleSettings } from "../../../bundle/bundleSettings.js";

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

function tagWithAttr(html: string, tagName: string, attr: string): string {
  const match = new RegExp(`<${tagName}\\b[^>]*\\b${attr}(?=[\\s/>])[^>]*>`, "i").exec(html);
  return match?.[0] ?? "";
}

function tagsWithAttr(html: string, tagName: string, attr: string): string[] {
  return [...html.matchAll(new RegExp(`<${tagName}\\b[^>]*\\b${attr}(?=[\\s/>])[^>]*>`, "gi"))].map((m) => m[0]);
}

describe("BundleSettingsPanel", () => {
  const BundleSettingsPanel = loadWebviewComponent("src/webview/components/BundleSettingsPanel.jsx");

  const fullBundle = (): OverviewBundle => ({
    label: "brickfill",
    problems: { errors: 0, warnings: 0 },
    settings: bundleSettings(
      {
        bundle: { name: "brickfill", cluster_id: "0123-4567" },
        run_as: { service_principal_name: "${var.job_service_principal}" },
        permissions: [{ level: "CAN_MANAGE", group_name: "admins" }],
        presets: {
          name_prefix: "dev_",
          tags: { environment: "${bundle.target}", project: "brickfill" },
          custom_preset_flag: true,
        },
        artifacts: {
          wheel: { type: "whl", path: ".", build: "uv build" },
        },
        python: {
          venv_path: ".venv",
          extra_py_setting: "yes",
        },
      },
      { file: "/repo/databricks.yml" },
    ),
  });

  const render = (props: Record<string, unknown>) =>
    renderToStaticMarkup(React.createElement(BundleSettingsPanel, { bundle: fullBundle(), onOpenFile: () => {}, ...props }));

  test("shows every section as one folded line, the file link, and the target note when no target is picked", () => {
    const html = render({ hasTarget: false });

    expect(html).toContain("data-bundle-settings-panel");
    expect(html).toContain('aria-label="Bundle brickfill settings"');
    expect(html).not.toContain("data-overview-details");
    expect(html).toContain("Pick a target to see its values.");
    expect(html).toContain("data-overview-open-file");
    for (const title of ["Cluster", "Runs as", "Permissions", "Presets", "Artifact wheel", "Python"]) {
      expect(html).toContain(`data-bundle-section="${title}"`);
    }
    // One row: its value is on the line itself, nothing to open.
    expect(html).toContain("0123-4567");
    expect(html).toContain("${var.job_service_principal}");
    // Several rows: folded to a count until opened.
    expect(tagsWithAttr(html, "button", 'aria-expanded="true"')).toHaveLength(0);
    expect(html).not.toContain('data-yaml-path="presets.name_prefix"');
    expect(html).toMatch(/Presets<\/span><span[^>]*>\d+ set</);
    // Also set stays one line of links.
    expect(html).toContain('data-overview-also-set="presets.custom_preset_flag"');
    expect(html).not.toContain("data-bundle-settings-empty");
  });

  /** What the file link says, in the parts it can wrap between. */
  const fileLink = (props: Record<string, unknown>) => {
    const html = render(props);
    const link = html.slice(html.indexOf('data-overview-open-file="true"'));
    return link.slice(link.indexOf(">") + 1, link.indexOf("</button>")).replace(/<!-- -->/g, "").split("<wbr/>");
  };

  test("the file link shows the path from the open folder, and can wrap after each slash (#1254)", () => {
    expect(fileLink({ fileLabel: "teams/sales-eu/databricks.yml" })).toEqual(["teams/", "sales-eu/", "databricks.yml"]);
    expect(fileLink({ fileLabel: "databricks.yml" })).toEqual(["databricks.yml"]);
    // Without a path from the extension, the name alone.
    expect(fileLink({})).toEqual(["databricks.yml"]);
  });

  test("an artifact's name sits on its own line under the heading, whole and as written", () => {
    const html = render({});
    const section = html.slice(html.indexOf('data-bundle-section="Artifact wheel"'));
    const row = section.slice(0, section.indexOf("</button>"));

    expect(row).toMatch(/>Artifact<\/span><span data-bundle-section-name[^>]*>wheel<\/span>/);
    expect(row).not.toContain("truncate");
    // Opening shows the rows, so the "N set" count is left out.
    expect(row).not.toMatch(/\d+ set/);
  });

  test("an opened section lists its rows", () => {
    const html = render({ hasTarget: true, openSections: new Set(["Presets"]) });

    expect(html).not.toContain("Pick a target to see its values.");
    expect(html).toContain('data-yaml-path="presets.name_prefix"');
    expect(html).toContain("dev_");
    expect(html).toContain("environment: ${bundle.target}");
    expect(tagsWithAttr(html, "button", 'aria-expanded="true"')).toHaveLength(1);
  });

  test("marks a bundle-wide problem with its icon only, no count, and leaves the text to Issues", () => {
    const html = render({ bundle: { ...fullBundle(), problems: { errors: 1, warnings: 2 } } });

    expect(html).toContain('data-bundle-problem="error"');
    expect(html).toContain('title="The bundle has errors. See Issues."');
    expect(html).not.toContain("data-problem-count");
    expect(html).not.toContain("Problems panel");

    const warnings = render({ bundle: { ...fullBundle(), problems: { errors: 0, warnings: 2 } } });
    expect(warnings).toContain('data-bundle-problem="warning"');
    expect(warnings).toContain('title="The bundle has warnings. See Issues."');

    expect(render({})).not.toContain("data-bundle-problem");
  });

  test("starts as one line in a narrow panel", () => {
    const html = render({});

    expect(tagWithAttr(html, "button", 'data-bundle-settings-toggle="true"')).toContain('aria-expanded="false"');
    // Hidden below the wide layout until the line is clicked; always shown when wide.
    expect(tagWithAttr(html, "div", 'data-bundle-settings-body="true"')).toMatch(/class="hidden [^"]*@5xl:flex/);
  });

  test("says so when the bundle sets nothing at the top level", () => {
    const html = render({
      bundle: { label: "minimal", problems: { errors: 0, warnings: 0 }, settings: bundleSettings({ bundle: { name: "minimal" } }) },
    });

    expect(html).toContain("No top-level bundle settings are set.");
    expect(html).not.toContain("data-bundle-section");
    expect(html).not.toContain("data-overview-open-file");
  });
});

describe("BundleOverview with the bundle settings card", () => {
  const BundleOverviewComponent = loadWebviewComponent("src/webview/components/BundleOverview.jsx");

  const makeOverview = (issues: { severity: string; resourceId?: string }[] = []): BundleOverview =>
    buildBundleOverview(
      {
        nodes: [
          {
            id: "resources.jobs.daily",
            nodeType: "job",
            displayName: "daily",
            resourceGroup: "jobs",
            resourceKey: "daily",
            taskCount: 1,
          },
          {
            id: "resources.clusters.shared_etl",
            nodeType: "resource",
            displayName: "shared_etl",
            resourceGroup: "clusters",
            resourceKey: "shared_etl",
          },
        ],
        edges: [],
        bundle: {
          label: "overview_check",
          source: {
            bundle: { name: "overview_check" },
            presets: { name_prefix: "overview_" },
          },
          settings: bundleSettings(
            {
              bundle: { name: "overview_check" },
              presets: { name_prefix: "overview_" },
            },
            { file: "/repo/databricks.yml" },
          ),
        },
      },
      issues,
    );

  const renderOverview = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, { overview: makeOverview(), selectedId: null, onSelect: () => {}, onOpen: () => {}, ...props }),
    );

  test("shows the card when no box is selected, with no box for the bundle itself", () => {
    const html = renderOverview({});

    expect(html).toContain("data-bundle-settings-panel");
    expect(html).not.toContain("data-overview-bundle");
    expect(html).not.toContain("data-overview-details");
    expect([...html.matchAll(/<section\b/gi)]).toHaveLength(2);
    expect([...html.matchAll(/data-overview-item="/g)]).toHaveLength(2);
  });

  test("a selected box replaces the card, with a link back to it", () => {
    const html = renderOverview({ selectedId: "resources.jobs.daily" });

    expect(html).toContain('data-overview-details="resources.jobs.daily"');
    expect(html).not.toContain("data-bundle-settings-panel");
    const back = tagWithAttr(html, "button", 'data-overview-back-to-bundle="true"');
    expect(back).toContain('title="Back to overview_check bundle settings"');
    expect(html).toMatch(/data-overview-back-to-bundle[^>]*>.*overview_check/);
  });

  test("Uses and Used by say which names are tasks, and give the type where no task is behind the link (#1146)", () => {
    const link = (from: string, to: string, taskNames: string[]) => ({ from, to, kind: "uses" as const, taskIds: taskNames, taskNames });
    const job = "resources.jobs.daily";
    const cluster = "resources.clusters.shared_etl";
    // The text of the row that opens the other end, without its tags.
    const row = (selectedId: string, taskNames: string[]) => {
      const html = renderOverview({ overview: { ...makeOverview(), links: [link(job, cluster, taskNames)] }, selectedId });
      const title = selectedId === job ? "shared_etl" : "daily";
      const details = html.slice(html.indexOf("data-overview-details"));
      return (details.match(new RegExp(`<button[^>]*title="${title}"[\\s\\S]*?</button>`))?.[0] ?? "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
    };

    expect(row(job, ["load"])).toBe("|shared_etl|task load|");
    expect(row(job, ["load", "refresh"])).toBe("|shared_etl|tasks load, refresh|");
    expect(row(job, [])).toBe("|shared_etl|cluster|");
    expect(row(cluster, ["load", "refresh"])).toBe("|daily|tasks load, refresh|");
  });

  test("the back link carries the bundle's problem icon, without a count", () => {
    const html = renderOverview({ overview: makeOverview([{ severity: "error" }]), selectedId: "resources.jobs.daily" });
    const back = html.match(/<button[^>]*data-overview-back-to-bundle[\s\S]*?<\/button>/)?.[0] ?? "";

    expect(back).toContain('data-bundle-problem="error"');
    expect(back).not.toContain("data-problem-count");
  });

  test("Issues keeps the card", () => {
    const html = renderOverview({ problemsOnly: true });

    expect(html).toContain("data-bundle-settings-panel");
  });

  test("Issues shows every resource when none has a problem (#1138)", () => {
    const html = renderOverview({ problemsOnly: true });

    expect([...html.matchAll(/data-overview-item="/g)]).toHaveLength(2);
    expect(html).toContain("data-overview-no-problems");
    expect(html).not.toContain("data-overview-show-all");
  });

  test("the thank-you card shows only while it can be closed, and not over a selected box (#1132)", () => {
    const onCloseThanks = () => {};

    expect(renderOverview({})).not.toContain("data-thanks-card");
    const html = renderOverview({ onCloseThanks });
    expect(html).toContain("Thanks for using Bundle Inspector in 2026.");
    expect(html).toContain('aria-label="Close the thank-you note"');
    expect(renderOverview({ onCloseThanks, selectedId: "resources.jobs.daily" })).not.toContain("data-thanks-card");
  });

  test("an overview without a bundle shows neither card nor back link", () => {
    const full = makeOverview();
    const partial = { groups: full.groups, links: full.links, bundleWide: full.bundleWide } as unknown as BundleOverview;

    expect(renderOverview({ overview: partial })).not.toContain("data-bundle-settings-panel");
    expect(renderOverview({ overview: partial, selectedId: "resources.jobs.daily" })).not.toContain("data-overview-back-to-bundle");
  });
});

describe("the details of a job that starts when another one finishes (#1215)", () => {
  const Overview = loadWebviewComponent("src/webview/components/BundleOverview.jsx");
  const job = (name: string) => ({ id: `resources.jobs.${name}`, nodeType: "job", displayName: name, resourceGroup: "jobs", resourceKey: name });
  const overview = buildBundleOverview(
    {
      nodes: [job("load"), { ...job("report"), data: { trigger: { job_completion: { jobs: [{ workspace_id: "1", job_id: "${resources.jobs.load.id}" }] } } } }],
      edges: [],
    },
    [],
  );
  const words = (name: string) =>
    renderToStaticMarkup(React.createElement(Overview, { overview, selectedId: `resources.jobs.${name}`, onSelect: () => {}, onOpen: () => {} }))
      .split("data-overview-details=")[1]!
      .replace(/<[^>]+>/g, "|")
      .replace(/\|+/g, "|");

  test("each side names the other, and neither calls it used", () => {
    expect(words("load")).toContain("|Starts|report|job|");
    expect(words("report")).toContain("|Starts after|load|job|");
    for (const name of ["load", "report"]) expect(words(name)).not.toMatch(/\|(Uses|Used by)\|/);
  });
});
