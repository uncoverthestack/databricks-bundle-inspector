import { describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectSqlSourceFacts } from "../../../bundle/analysis/collectSqlSources.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import type { BundleGraph } from "../../../bundle/graph/bundleGraph.js";

describe("collectSqlSourceFacts (#815)", () => {
  test("scans SQL markers and text parameters independently of graph construction", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dbi-sql-collect-"));
    try {
      const sqlFile = path.join(dir, "query.sql");
      writeFileSync(sqlFile, "SELECT * FROM tbl WHERE env = :env AND label = {{label}};\n", "utf8");

      const facts = await collectSqlSourceFacts([
        { id: `file:${sqlFile}`, resolvedPath: sqlFile },
        // Duplicate ID should be deduplicated without error.
        { id: `file:${sqlFile}`, resolvedPath: sqlFile },
      ]);

      expect(facts.size).toBe(1);
      const entry = facts.get(`file:${sqlFile}`);
      expect(entry?.code?.sqlParameterMarkers).toEqual([{ name: "env", line: 1 }]);
      expect(entry?.code?.sqlTextParameters?.map((p) => p.name)).toEqual(["label"]);
      expect(entry?.failures).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enrichGraphWithFileContent reuses precollected SQL facts and failures", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "dbi-sql-reuse-"));
    try {
      const sqlFile = path.join(dir, "query.sql");
      // File on disk has no markers, so if enrichGraph re-scanned it, markers would be empty.
      writeFileSync(sqlFile, "SELECT 1;\n", "utf8");
      const fileId = `file:${sqlFile}`;

      const precollected = new Map([
        [
          fileId,
          {
            id: fileId,
            code: {
              sqlParameterMarkers: [{ name: "from_precollected", line: 1 }],
            },
            failures: [{ file: sqlFile, checks: ["SQL text parameters"] }],
          },
        ],
      ]);

      const graph: BundleGraph = {
        nodes: [
          {
            id: fileId,
            kind: "file",
            nodeType: "file",
            displayName: "query.sql",
            location: "local",
            data: { exists: true, resolvedPath: sqlFile, referenceType: "sql" },
          },
        ],
        edges: [],
      };

      const enriched = await enrichGraphWithFileContent(graph, { precollectedFiles: precollected });
      const fileNode = enriched.nodes.find((n) => n.id === fileId);
      expect(fileNode?.codeFacts?.sqlParameterMarkers).toEqual([{ name: "from_precollected", line: 1 }]);
      expect(fileNode?.scanFailures).toEqual([{ file: sqlFile, checks: ["SQL text parameters"] }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
