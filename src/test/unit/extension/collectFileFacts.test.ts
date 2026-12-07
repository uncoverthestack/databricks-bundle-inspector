import { describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectFileFacts, type CollectedFileScan } from "../../../bundle/analysis/collectFileFacts.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import type { BundleGraph } from "../../../bundle/graph/bundleGraph.js";

describe("collectFileFacts (#815)", () => {
  test("scans notebooks for widgets, secrets, and task values independently of graph construction", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dbi-file-facts-"));
    try {
      const nbFile = path.join(dir, "job.py");
      writeFileSync(
        nbFile,
        [
          "# Databricks notebook source",
          'env = dbutils.widgets.get("env")',
          'token = dbutils.secrets.get(scope="my-scope", key="api-key")',
          'dbutils.jobs.taskValues.set(key="out", value=env)',
          "",
        ].join("\n"),
        "utf8",
      );

      const scans = await collectFileFacts([
        { id: `file:${nbFile}`, resolvedPath: nbFile, referenceType: "notebook" },
      ]);

      expect(scans.size).toBe(1);
      const scan = scans.get(`file:${nbFile}`);
      expect(scan?.code?.widgetUsage?.reads.map((r) => r.name)).toEqual(["env"]);
      expect(scan?.code?.taskValueUsage?.sets.map((s) => s.key)).toEqual(["out"]);
      expect(scan?.secrets.map((s) => s.scope)).toEqual(["my-scope"]);
      expect(scan?.failures).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enrichGraphWithFileContent consumes precollectedScans without re-reading disk", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dbi-file-reuse-"));
    try {
      const nbFile = path.join(dir, "empty.py");
      // Empty file on disk; if enrichGraph re-read it, it would find no secrets or widgets.
      writeFileSync(nbFile, "# Databricks notebook source\npass\n", "utf8");
      const fileId = `file:${nbFile}`;

      const precollectedScans = new Map<string, CollectedFileScan>([
        [
          fileId,
          {
            id: fileId,
            code: {
              runtimeSecrets: [{ line: 5, parameter: "scope_param" }],
            },
            secrets: [{ scope: "precollected-scope", key: "k", line: 2, raw: 'dbutils.secrets.get("precollected-scope", "k")' }],
            includedSecrets: [],
            widgets: [{ name: "precollected_widget", line: 3, method: "get", raw: 'dbutils.widgets.get("precollected_widget")' }],
          },
        ],
      ]);

      const graph: BundleGraph = {
        nodes: [
          {
            id: fileId,
            kind: "file",
            nodeType: "file",
            displayName: "empty.py",
            location: "local",
            data: { exists: true, resolvedPath: nbFile, referenceType: "notebook" },
          },
        ],
        edges: [],
      };

      const enriched = await enrichGraphWithFileContent(graph, { scans: precollectedScans });
      const fileNode = enriched.nodes.find((n) => n.id === fileId);
      expect(fileNode?.codeFacts?.runtimeSecrets).toEqual([{ line: 5, parameter: "scope_param" }]);
      expect(enriched.nodes.some((n) => n.nodeType === "secret_scope" && n.displayName === "precollected-scope")).toBe(true);
      expect(enriched.nodes.some((n) => n.id === "widget:precollected_widget")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
