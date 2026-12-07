import { describe, expect, test } from "@jest/globals";
import { buildSync as esbuildSync } from "esbuild";
import { createRequire } from "node:module";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildBundleOverview, type BundleOverview, type OverviewBundle } from "../../../bundle/bundleOverview.js";
import { bundleSettings } from "../../../bundle/bundleSettings.js";
import { BUNDLE_BOX_ID } from "../../../webview/lib/overviewView.js";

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

  test("renders all root settings sections, file link, and target note when no target is picked", () => {
    const html = renderToStaticMarkup(
      React.createElement(BundleSettingsPanel, {
        bundle: fullBundle(),
        hasTarget: false,
        onOpenFile: () => {},
        onClose: () => {},
      }),
    );

    expect(html).toContain('data-overview-details="bundle"');
    expect(html).toContain("data-bundle-settings-panel");
    expect(html).toContain('aria-label="Bundle brickfill"');
    expect(html).toContain('aria-label="Close details"');
    expect(html).toContain("data-bundle-target-note");
    expect(html).toContain("Pick a target to see its values.");
    expect(html).toContain("data-overview-open-file");
    expect(html).toContain("databricks.yml");
    expect(html).toContain("data-overview-settings");

    for (const title of ["Cluster", "Runs as", "Permissions", "Presets", "Artifact wheel", "Python", "Also set"]) {
      expect(html).toContain(title);
    }
    expect(html).toContain("0123-4567");
    expect(html).toContain("${var.job_service_principal}");
    expect(html).toContain("admins");
    expect(html).toContain("dev_");
    expect(html).toContain("environment: ${bundle.target}");
    expect(html).toContain("uv build");
    expect(html).toContain(".venv");
    expect(html).toContain('data-yaml-path="presets.name_prefix"');
    expect(html).toContain('data-overview-also-set="presets.custom_preset_flag"');
    expect(html).toContain('data-overview-also-set="python.extra_py_setting"');
    expect(html).not.toContain("data-bundle-problems-summary");
    expect(html).not.toContain("data-bundle-settings-empty");
  });

  test("omits target note when hasTarget is true and shows problem summary when problems > 0", () => {
    const bundle: OverviewBundle = {
      ...fullBundle(),
      problems: { errors: 1, warnings: 2 },
    };

    const html = renderToStaticMarkup(
      React.createElement(BundleSettingsPanel, {
        bundle,
        hasTarget: true,
        onOpenFile: () => {},
        onClose: () => {},
      }),
    );

    expect(html).not.toContain("data-bundle-target-note");
    expect(html).not.toContain("Pick a target to see its values.");
    expect(html).toContain("data-bundle-problems-summary");
    expect(html).toContain("1 error, 2 warnings. The Problems panel lists them.");
  });

  test("renders empty state when bundle has no top-level settings", () => {
    const emptyBundle: OverviewBundle = {
      label: "minimal",
      problems: { errors: 0, warnings: 0 },
      settings: bundleSettings({ bundle: { name: "minimal" } }),
    };

    const html = renderToStaticMarkup(
      React.createElement(BundleSettingsPanel, {
        bundle: emptyBundle,
        onClose: () => {},
      }),
    );

    expect(html).toContain("data-bundle-target-note");
    expect(html).toContain("Pick a target to see its values.");
    expect(html).toContain("data-bundle-settings-empty");
    expect(html).toContain("No top-level bundle settings are set.");
    expect(html).not.toContain("data-overview-settings");
    expect(html).not.toContain("data-overview-open-file");
  });
});

describe("BundleOverview bundle box and BundleSettingsPanel integration", () => {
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

  test("renders bundle box with label, problem badge only when > 0, and keeps two section columns", () => {
    const clean = makeOverview();
    const cleanHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview: clean,
        selectedId: null,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );

    const bundleButton = tagWithAttr(cleanHtml, "button", 'data-overview-bundle="bundle"');
    expect(bundleButton).not.toBe("");
    expect(bundleButton).not.toContain("data-overview-item");
    expect(bundleButton).not.toContain('data-dimmed="true"');
    expect(bundleButton).toContain('aria-pressed="false"');
    expect(cleanHtml).toContain("overview_check");
    expect(cleanHtml).not.toContain("data-problem-badge");
    expect(cleanHtml).not.toContain("data-bundle-settings-panel");

    // Canvas still has exactly two <section> columns (Workloads and What they use).
    const sections = [...cleanHtml.matchAll(/<section\b/gi)];
    expect(sections).toHaveLength(2);

    const withIssues = makeOverview([{ severity: "error" }, { severity: "warning" }]);
    const issuesHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview: withIssues,
        selectedId: null,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(issuesHtml).toContain('data-problem-badge="error"');
    expect(issuesHtml).toContain('data-problem-count="2"');
  });

  test("selecting the bundle box opens BundleSettingsPanel, respects hasTarget, and does not dim resource boxes", () => {
    const overview = makeOverview();
    const htmlNoTarget = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview,
        selectedId: BUNDLE_BOX_ID,
        hasTarget: false,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );

    const bundleButton = tagWithAttr(htmlNoTarget, "button", 'data-overview-bundle="bundle"');
    expect(bundleButton).toContain('aria-pressed="true"');
    expect(bundleButton).not.toContain('data-dimmed="true"');
    expect(htmlNoTarget).toContain("data-bundle-settings-panel");
    expect(htmlNoTarget).toContain('data-overview-details="bundle"');
    expect(htmlNoTarget).toContain("Name prefix");
    expect(htmlNoTarget).toContain("overview_");
    expect(htmlNoTarget).toContain("Pick a target to see its values.");

    for (const itemButton of tagsWithAttr(htmlNoTarget, "button", "data-overview-item")) {
      expect(itemButton).not.toContain('data-dimmed="true"');
    }

    const htmlWithTarget = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview,
        selectedId: BUNDLE_BOX_ID,
        hasTarget: true,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(htmlWithTarget).toContain("data-bundle-settings-panel");
    expect(htmlWithTarget).not.toContain("Pick a target to see its values.");
  });

  test("selecting a resource box dims the bundle box, and unmatched search dims the bundle box", () => {
    const overview = makeOverview();

    const resourceSelectedHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview,
        selectedId: "resources.jobs.daily",
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(tagWithAttr(resourceSelectedHtml, "button", 'data-overview-bundle="bundle"')).toContain('data-dimmed="true"');
    expect(resourceSelectedHtml).toContain('data-overview-details="resources.jobs.daily"');
    expect(resourceSelectedHtml).not.toContain("data-bundle-settings-panel");

    const unmatchedSearchHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview,
        selectedId: null,
        find: "shared_etl",
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(tagWithAttr(unmatchedSearchHtml, "button", 'data-overview-bundle="bundle"')).toContain('data-dimmed="true"');

    const matchedSearchHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview,
        selectedId: null,
        find: "presets",
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(tagWithAttr(matchedSearchHtml, "button", 'data-overview-bundle="bundle"')).not.toContain('data-dimmed="true"');
  });

  test("problemsOnly hides clean bundle box without inflating hiddenCount, and keeps bundle box when it has problems or is selected", () => {
    const clean = makeOverview();
    const hiddenHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview: clean,
        selectedId: null,
        problemsOnly: true,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(hiddenHtml).not.toContain('data-overview-bundle="bundle"');
    expect(hiddenHtml).toContain("2 resources with no problems");

    const selectedCleanHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview: clean,
        selectedId: BUNDLE_BOX_ID,
        problemsOnly: true,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(selectedCleanHtml).toContain('data-overview-bundle="bundle"');
    expect(selectedCleanHtml).toContain("data-bundle-settings-panel");

    const withBundleError = makeOverview([{ severity: "error" }]);
    const shownHtml = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview: withBundleError,
        selectedId: null,
        problemsOnly: true,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(shownHtml).toContain('data-overview-bundle="bundle"');
    expect(shownHtml).toContain('data-problem-badge="error"');
  });

  test("handles partial overview mocks without overview.bundle safely", () => {
    const full = makeOverview();
    const partial = {
      groups: full.groups,
      links: full.links,
      bundleWide: full.bundleWide,
    } as unknown as BundleOverview;

    const html = renderToStaticMarkup(
      React.createElement(BundleOverviewComponent, {
        overview: partial,
        selectedId: BUNDLE_BOX_ID,
        onSelect: () => {},
        onOpen: () => {},
      }),
    );
    expect(html).not.toContain("data-overview-bundle");
    expect(html).not.toContain("data-bundle-settings-panel");
  });
});
