/**
 * Collect all local task-file code facts independently of graph enrichment (#815).
 * Reads local files with bounded concurrency and records scan failures so unread
 * files never appear clean.
 */
import { statSync } from "node:fs";
import { forEachLimited } from "../forEachLimited.js";
import { findLocalImports } from "../localImports.js";
import type { NotebookHeaderRule } from "../notebookFiles.js";
import type { RuntimeSecretRead } from "../runtimeSecrets.js";
import {
  detectDynamicWidgetReadLineInFile,
  detectQualifiedNamesInFile,
  detectSchemaParametersInFile,
  detectNonSqlCellInFile,
  detectRunTargetsInFile,
  detectSecretInNotebook,
  detectSqlParameterMarkersInFile,
  detectSqlTextParametersInFile,
  detectTaskValuesInFile,
  detectWidgetsInFile,
  detectWidgetUsageInFile,
  runIncludedFiles,
  unsetNotebookRunWidgets,
  type ImportWalk,
  type RunTarget,
  type SecretDetection,
  type WidgetDetection,
} from "../taskFileDetections.js";
import type { FileCodeFacts, FileScanFailure } from "./fileFacts.js";
import type { FileAnalysisFacts } from "./snapshot.js";

/**
 * How many task files are read at once. Below the Python reader's cache size, so the checks
 * of a file share one read (#716).
 */
export const FILE_FACT_SCAN_LIMIT = 16;

export interface FileScanTarget {
  readonly id: string;
  readonly resolvedPath: string;
  readonly referenceType?: string;
}

export interface CollectedFileScan extends FileAnalysisFacts {
  readonly secrets: readonly SecretDetection[];
  readonly includedSecrets: ReadonlyArray<{ readonly file: string; readonly secrets: readonly SecretDetection[] }>;
  readonly widgets: readonly WidgetDetection[];
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Scan local task files for secrets, widgets, task values, %run targets, SQL parameters,
 * and qualified names, returning graph-independent analysis facts and scan failures.
 */
export async function collectFileFacts(
  targets: readonly FileScanTarget[],
  options: { notebookRule?: NotebookHeaderRule; concurrency?: number } = {},
): Promise<Map<string, CollectedFileScan>> {
  const unique = new Map<string, FileScanTarget>();
  for (const target of targets) {
    if (!unique.has(target.id) && isRegularFile(target.resolvedPath)) {
      unique.set(target.id, target);
    }
  }

  const results = new Map<string, CollectedFileScan>();
  const limit = options.concurrency ?? FILE_FACT_SCAN_LIMIT;

  await forEachLimited([...unique.values()], limit, async (target) => {
    const { id, resolvedPath, referenceType } = target;
    const fileTypeHint = referenceType === "sql" ? "sql" : undefined;

    const byFile = new Map<string, Set<string>>();
    const failed = (file: string, check: string) => {
      const checks = byFile.get(file) ?? new Set<string>();
      checks.add(check);
      byFile.set(file, checks);
    };

    const imports: ImportWalk = {};
    const [secrets, widgets, widgetUsage, taskValueUsage, runTargets, sqlParameterMarkers, sqlTextParameters, qualifiedNames, schemaParameters] = await Promise.all([
      detectSecretInNotebook(resolvedPath, fileTypeHint).catch(() => { failed(resolvedPath, "secrets"); return []; }),
      detectWidgetsInFile(resolvedPath, fileTypeHint).catch(() => { failed(resolvedPath, "widget definitions"); return []; }),
      referenceType === "notebook"
        ? detectWidgetUsageInFile(resolvedPath, fileTypeHint, undefined, options.notebookRule, imports).catch(() => { failed(resolvedPath, "widget reads"); return undefined; })
        : undefined,
      referenceType === "notebook" || referenceType === "python_script"
        ? detectTaskValuesInFile(resolvedPath, fileTypeHint, imports).catch(() => { failed(resolvedPath, "task values"); return undefined; })
        : undefined,
      referenceType === "notebook"
        ? detectRunTargetsInFile(resolvedPath, fileTypeHint).catch(() => { failed(resolvedPath, "notebook calls"); return undefined; })
        : undefined,
      referenceType === "sql"
        ? detectSqlParameterMarkersInFile(resolvedPath).catch(() => { failed(resolvedPath, "SQL parameters"); return undefined; })
        : undefined,
      referenceType === "sql"
        ? detectSqlTextParametersInFile(resolvedPath).catch(() => { failed(resolvedPath, "SQL text parameters"); return undefined; })
        : undefined,
      referenceType === "notebook" || referenceType === "python_script" || referenceType === "sql"
        ? detectQualifiedNamesInFile(resolvedPath, fileTypeHint).catch(() => { failed(resolvedPath, "schema references"); return undefined; })
        : undefined,
      referenceType === "notebook" || referenceType === "python_script" || referenceType === "sql"
        ? detectSchemaParametersInFile(resolvedPath, fileTypeHint).catch(() => { failed(resolvedPath, "schema references"); return undefined; })
        : undefined,
    ]);

    const dynamicWidgetReadLine = widgetUsage?.hasDynamicReads
      ? ((await detectDynamicWidgetReadLineInFile(resolvedPath, fileTypeHint, undefined, options.notebookRule).catch(() => undefined)) ?? 1)
      : undefined;

    const runtimeSecrets: RuntimeSecretRead[] = secrets
      .filter((detection) => !detection.scope)
      .map((detection) => ({
        line: detection.line,
        ...(detection.key ? { key: detection.key } : {}),
        ...(detection.scopeParameter ? { parameter: detection.scopeParameter } : {}),
      }));

    // A helper's own %run lines run too, each read from the helper's folder (live, CLI v1.32.0,
    // #935). Its dbutils.notebook.run calls are left out: where those start wasn't tested.
    const nestedRuns: RunTarget[] = [];
    const includedSecrets: Array<{ file: string; secrets: SecretDetection[] }> = [];
    if (runTargets?.some((run) => run.kind === "run")) {
      const unread = (file: string) => failed(file, "secrets");
      for (const file of await runIncludedFiles(resolvedPath, fileTypeHint, options.notebookRule ?? "contains", unread)) {
        nestedRuns.push(...(await detectRunTargetsInFile(file).catch(() => [])).filter((run) => run.kind === "run"));
        const reads = await detectSecretInNotebook(file).catch(() => { unread(file); return []; });
        includedSecrets.push({ file, secrets: reads });
        runtimeSecrets.push(
          ...reads
            .filter((detection) => !detection.scope)
            .map((detection) => ({ file, line: detection.line, ...(detection.key ? { key: detection.key } : {}) })),
        );
      }
    }

    const runsUnknown = widgetUsage?.hasUnresolvedRuns === true;
    const localImports = (referenceType === "notebook" || referenceType === "python_script") && !runsUnknown
      ? await findLocalImports(resolvedPath, includedSecrets.map(({ file }) => file))
        .catch(() => { failed(resolvedPath, "imports"); return undefined; })
      : undefined;

    let nonSqlCell = referenceType === "notebook"
      ? await detectNonSqlCellInFile(resolvedPath, fileTypeHint).catch(() => { failed(resolvedPath, "notebook cells"); return undefined; })
      : undefined;
    // A notebook run with %run is part of this one, so its cells count too (#934).
    for (const { file } of includedSecrets) {
      nonSqlCell ??= await detectNonSqlCellInFile(file).catch(() => { failed(file, "notebook cells"); return undefined; });
    }

    for (const run of runTargets ?? []) {
      Object.assign(run, await unsetNotebookRunWidgets(run, options.notebookRule).catch(() => { failed(resolvedPath, "widgets of notebooks it runs"); return {}; }));
    }

    const code: FileCodeFacts = {};
    if (nonSqlCell) code.nonSqlCell = nonSqlCell;
    if (widgetUsage) code.widgetUsage = widgetUsage;
    if (dynamicWidgetReadLine !== undefined) code.dynamicWidgetReadLine = dynamicWidgetReadLine;
    if (taskValueUsage) code.taskValueUsage = taskValueUsage;
    if (runTargets?.length) code.runTargets = [...runTargets, ...nestedRuns];
    if (localImports) code.localImports = localImports;
    if (sqlParameterMarkers?.length) code.sqlParameterMarkers = sqlParameterMarkers;
    if (sqlTextParameters?.length) code.sqlTextParameters = sqlTextParameters;
    if (qualifiedNames?.length) code.qualifiedNames = qualifiedNames;
    if (schemaParameters?.length) code.schemaParameters = schemaParameters;
    if (runtimeSecrets.length) code.runtimeSecrets = runtimeSecrets;

    const failures: FileScanFailure[] = [...byFile.entries()].map(([file, checks]) => ({
      file,
      checks: [...checks],
    }));

    results.set(id, {
      id,
      ...(Object.keys(code).length > 0 ? { code } : {}),
      ...(failures.length > 0 ? { failures } : {}),
      secrets,
      includedSecrets,
      widgets,
    });
  });

  return results;
}
