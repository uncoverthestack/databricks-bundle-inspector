/**
 * Collect SQL parameter source facts independently of graph enrichment (#815).
 * Reads local SQL files with bounded concurrency and records scan failures so
 * unread files never appear clean.
 */
import { statSync } from "node:fs";
import { forEachLimited } from "../forEachLimited.js";
import {
  detectSqlParameterMarkersInFile,
  detectSqlTextParametersInFile,
} from "../taskFileDetections.js";
import type { FileCodeFacts, FileScanFailure } from "./fileFacts.js";
import type { FileAnalysisFacts } from "./snapshot.js";

export const SQL_SOURCE_SCAN_LIMIT = 16;

export interface SqlSourceTarget {
  readonly id: string;
  readonly resolvedPath: string;
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Scan local SQL files for `:name` markers and `{{name}}` text parameters.
 * Deduplicates by `id` (keeping the first target for a given ID) and records
 * scan failures explicitly.
 */
export async function collectSqlSourceFacts(
  targets: readonly SqlSourceTarget[],
  options: { concurrency?: number } = {},
): Promise<Map<string, FileAnalysisFacts>> {
  const unique = new Map<string, SqlSourceTarget>();
  for (const target of targets) {
    if (!unique.has(target.id) && isRegularFile(target.resolvedPath)) {
      unique.set(target.id, target);
    }
  }

  const results = new Map<string, FileAnalysisFacts>();
  const limit = options.concurrency ?? SQL_SOURCE_SCAN_LIMIT;

  await forEachLimited([...unique.values()], limit, async (target) => {
    const checks: string[] = [];
    const [sqlParameterMarkers, sqlTextParameters] = await Promise.all([
      detectSqlParameterMarkersInFile(target.resolvedPath).catch(() => {
        checks.push("SQL parameters");
        return undefined;
      }),
      detectSqlTextParametersInFile(target.resolvedPath).catch(() => {
        checks.push("SQL text parameters");
        return undefined;
      }),
    ]);

    const code: FileCodeFacts = {};
    if (sqlParameterMarkers?.length) code.sqlParameterMarkers = sqlParameterMarkers;
    if (sqlTextParameters?.length) code.sqlTextParameters = sqlTextParameters;

    const failures: FileScanFailure[] = checks.length
      ? [{ file: target.resolvedPath, checks }]
      : [];

    results.set(target.id, {
      id: target.id,
      ...(Object.keys(code).length > 0 ? { code } : {}),
      ...(failures.length > 0 ? { failures } : {}),
    });
  });

  return results;
}
