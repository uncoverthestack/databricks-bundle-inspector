import { afterAll, describe, expect, jest, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import * as validation from "../../../bundle/validateBundle.js";
import { checkBundles } from "../../../cli/check.js";
import { formatJson } from "../../../cli/formats.js";

const createdDirs: string[] = [];

afterAll(() => {
  for (const dir of createdDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempBundle(subDir: string, yamlText: string): { cwd: string; bundleRoot: string } {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "dbi-cli-settings-"));
  createdDirs.push(cwd);
  const bundleRoot = path.join(cwd, subDir);
  mkdirSync(bundleRoot, { recursive: true });
  writeFileSync(path.join(bundleRoot, "databricks.yml"), yamlText);
  return { cwd, bundleRoot };
}

describe("CLI --json bundle settings (#901)", () => {
  test("includes bundles[0].settings matching extractBundleGraph, uses relative / paths, and keeps schemaVersion 1", async () => {
    const { cwd, bundleRoot } = createTempBundle(
      "analytics",
      [
        "bundle:",
        "  name: analytics",
        "  cluster_id: 0123-root",
        "presets:",
        "  name_prefix: dev_",
        "  custom_preset: extra",
        "run_as:",
        "  service_principal_name: sp-analytics",
        "permissions:",
        "  - group_name: engineers",
        "    level: CAN_VIEW",
        "artifacts:",
        "  pkg:",
        "    type: whl",
        "    path: ./dist",
        "python:",
        "  venv_path: .venv",
      ].join("\n"),
    );

    const parsed: ParsedBundleConfig = {
      bundle: { name: "analytics", cluster_id: "0123-root" },
      presets: { name_prefix: "dev_", custom_preset: "extra" },
      run_as: { service_principal_name: "sp-analytics" },
      permissions: [{ group_name: "engineers", level: "CAN_VIEW" }],
      artifacts: { pkg: { type: "whl", path: "./dist" } },
      python: { venv_path: ".venv" },
    };

    const expectedGraph = await extractBundleGraph(parsed, bundleRoot);
    const spy = jest.spyOn(validation, "validateBundle");
    try {
      spy.mockResolvedValueOnce({
        ok: true,
        data: parsed,
        cliVersion: "v1.30.0",
      });

      const outcome = await checkBundles(
        [bundleRoot],
        { path: "databricks", version: "v1.30.0" },
        cwd,
        "0.11.0",
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      const json = JSON.parse(formatJson(outcome.report, "error"));
      expect(json.schemaVersion).toBe(1);
      expect(json.bundles).toHaveLength(1);
      expect(json.bundles[0].validated).toBe(true);
      expect(json.bundles[0].settings).toEqual({
        sections: expectedGraph.bundle!.settings.sections,
        alsoSet: expectedGraph.bundle!.settings.alsoSet,
        file: "analytics/databricks.yml",
      });
    } finally {
      spy.mockRestore();
    }
  });

  test("includes target-resolved bundle settings under --target", async () => {
    const { cwd, bundleRoot } = createTempBundle(
      "payments",
      [
        "bundle:",
        "  name: payments",
        "presets:",
        "  name_prefix: dev_",
        "targets:",
        "  prod:",
        "    cluster_id: 9999-prod",
        "    presets:",
        "      name_prefix: prod_",
      ].join("\n"),
    );

    const previewData: ParsedBundleConfig = {
      bundle: { name: "payments" },
      presets: { name_prefix: "dev_" },
      targets: { prod: { cluster_id: "9999-prod", presets: { name_prefix: "prod_" } } },
    };
    const prodData: ParsedBundleConfig = {
      bundle: { name: "payments", target: "prod", cluster_id: "9999-prod" },
      presets: { name_prefix: "prod_" },
    };

    const spy = jest.spyOn(validation, "validateBundle");
    try {
      spy
        .mockResolvedValueOnce({ ok: true, data: previewData, cliVersion: "v1.30.0", targetOptions: ["prod"] })
        .mockResolvedValueOnce({ ok: true, data: prodData, cliVersion: "v1.30.0" });

      const outcome = await checkBundles(
        [bundleRoot],
        { path: "databricks", version: "v1.30.0" },
        cwd,
        "0.11.0",
        { target: "prod", profile: undefined },
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      const json = JSON.parse(formatJson(outcome.report, "error"));
      expect(json.schemaVersion).toBe(1);
      expect(json.target).toBe("prod");
      expect(json.bundles[0].settings).toEqual({
        sections: [
          { title: "Cluster", rows: [{ label: "Cluster ID", value: "9999-prod", yamlPath: "bundle.cluster_id" }] },
          { title: "Presets", rows: [{ label: "Name prefix", value: "prod_", yamlPath: "presets.name_prefix" }] },
        ],
        alsoSet: [],
        file: "payments/databricks.yml",
      });
    } finally {
      spy.mockRestore();
    }
  });

  test("omits settings when bundle validate fails (validated: false)", async () => {
    const { cwd, bundleRoot } = createTempBundle("broken", "bundle:\n  name: broken\n");
    const spy = jest.spyOn(validation, "validateBundle");
    try {
      spy.mockResolvedValueOnce({
        ok: false,
        error: {
          bundleDir: bundleRoot,
          bundleName: "broken",
          error: "Failed to validate Databricks bundle.",
          diagnostics: [{ severity: "error", message: "invalid syntax", path: "databricks.yml", line: 2 }],
        },
      });

      const outcome = await checkBundles(
        [bundleRoot],
        { path: "databricks", version: "v1.30.0" },
        cwd,
        "0.11.0",
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      const json = JSON.parse(formatJson(outcome.report, "error"));
      expect(json.schemaVersion).toBe(1);
      expect(json.bundles[0].validated).toBe(false);
      expect("settings" in json.bundles[0]).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
