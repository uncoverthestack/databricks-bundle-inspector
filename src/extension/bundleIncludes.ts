import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";

/**
 * Extracts the `include` glob array from raw databricks.yml content.
 *
 * @param content Raw text content of a `databricks.yml` or `databricks.yaml` file.
 * @returns Array of glob patterns from the `include` key, or `[]` if absent or malformed.
 */
export function parseBundleIncludes(content: string): string[] {
  const parsed = parse(content) as { include?: unknown } | null;
  if (!Array.isArray(parsed?.include)) return [];
  return parsed.include.filter((v): v is string => typeof v === "string");
}

/** The raw `include` patterns of a bundle, read from its `databricks.yml`. */
export async function readIncludePatterns(bundleRoot: string): Promise<string[]> {
  for (const fileName of ["databricks.yml", "databricks.yaml"]) {
    try {
      return parseBundleIncludes(
        await readFile(path.join(bundleRoot, fileName), "utf-8"),
      );
    } catch {
      // Try the alternate bundle filename.
    }
  }
  return [];
}
