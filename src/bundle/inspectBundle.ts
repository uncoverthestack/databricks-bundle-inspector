import { collectFileFacts } from "./analysis/collectFileFacts.js";
import { prepareAnalysis } from "./analysis/prepare.js";
import { analysisFactsFromGraph } from "./graph/analysisSnapshot.js";
import type { AnalysisSnapshot } from "./analysis/snapshot.js";
/**
 * One bundle's findings from a `bundle validate` result: the same steps for the Problems panel
 * and the command-line tool (#348), so the two never report different things.
 */

import type { BundleGraph, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "./graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "./issues.js";
import { notebookHeaderRuleFor } from "./notebookFiles.js";
import type { BundleDiagnostic } from "./parseBundleDiagnostics.js";
import { isAuthDiagnostic } from "./authDiagnostics.js";
import { extractBundleGraph, type BundleResult } from "./validateBundle.js";

export type ValidatedBundle = Extract<BundleResult, { ok: true }>;

/**
 * What the Databricks CLI itself reported. A missing sign-in is not a problem for the structural
 * preview, so it is left out.
 */
export function cliDiagnosticsOf(result: BundleResult): BundleDiagnostic[] {
  if (result.ok) {
    return (
      result.issues
        ?.flatMap((issue) => (issue.diagnostics ?? []).filter((diagnostic) =>
          issue.code !== "AUTH_NOT_CONFIGURED" || !isAuthDiagnostic(diagnostic))) ?? []
    );
  }
  return result.error.diagnostics ?? [];
}

/**
 * The bundle's graph with its files read, as the inspector panel shows it. Throws when a step fails.
 *
 * @param target The real target the CLI applied, so a setting it changes is located in its own section (#777).
 */
export async function checkedGraphOf(result: ValidatedBundle, bundleRoot: string, target?: string): Promise<BundleGraph> {
  const notebookRule = notebookHeaderRuleFor(result.cliVersion);
  const baseGraph = await extractBundleGraph(result.data, bundleRoot, {
    notebookRule,
    ...(result.cliVersion ? { cliVersion: result.cliVersion } : {}),
    ...(target ? { target } : {}),
  });
  const fileTargets = baseGraph.nodes
    .filter(
      (n) =>
        n.nodeType === "file" &&
        n.location === "local" &&
        n.data.exists === true &&
        typeof n.data.resolvedPath === "string",
    )
    .map((n) => ({
      id: n.id,
      resolvedPath: n.data.resolvedPath as string,
      ...(typeof n.data.referenceType === "string" ? { referenceType: n.data.referenceType } : {}),
    }));
  const precollectedScans = fileTargets.length > 0
    ? await collectFileFacts(fileTargets, { notebookRule })
    : undefined;
  return enrichGraphWithFileContent(baseGraph, precollectedScans ? { precollectedScans } : undefined);
}

/**
 * Every finding for a bundle the CLI validated: the inspector's checks, which already hold each
 * CLI diagnostic with its code. Throws when a step fails, so the caller decides what to show.
 */
export async function inspectorFindings(
  result: ValidatedBundle,
  bundleRoot: string,
): Promise<{ graph: BundleGraph; issues: InspectorIssue[] }> {
  const { graph, issues } = await inspectBundleAnalysis(result, bundleRoot);
  return { graph, issues };
}

/** The variables and targets a target's findings resolve against, and the targets a bundle has. */
export interface TargetResolution {
  targetOptions: string[];
  /** The structural preview to keep for the next target: this result when it lists targets, else the previous one. */
  structuralResolutionBundle: ParsedBundleConfig | undefined;
  /** This result's bundle name, its variables over the preview's, and its targets or the preview's. */
  resolutionBundle: ParsedBundleConfig;
}

/**
 * A real target's output has its variables resolved but may not list the bundle's targets,
 * so the structural preview fills in what it lacks. Shared by the graph's target picker and
 * the command-line tool's `--target` (#348).
 */
export function targetResolutionOf(
  bundleData: ParsedBundleConfig,
  resultTargetOptions: readonly string[] | undefined,
  previousTargetOptions: readonly string[],
  previousStructuralBundle: ParsedBundleConfig | undefined,
): TargetResolution {
  const discoveredTargetOptions =
    resultTargetOptions && resultTargetOptions.length > 0
      ? [...resultTargetOptions]
      : Object.keys((bundleData as { targets?: Record<string, unknown> }).targets ?? {});
  const targetOptions = discoveredTargetOptions.length > 0 ? discoveredTargetOptions : [...previousTargetOptions];
  const structuralResolutionBundle = discoveredTargetOptions.length > 0 ? bundleData : previousStructuralBundle;
  const previousResolutionBundle: Partial<ParsedBundleConfig> = structuralResolutionBundle ?? {};
  const mergedVariables = {
    ...(previousResolutionBundle.variables ?? {}),
    ...(bundleData.variables ?? {}),
  } as ParsedBundleConfig["variables"];
  const mergedTargets =
    (bundleData as { targets?: ParsedBundleConfig["targets"] }).targets ?? previousResolutionBundle.targets;
  const resolutionBundle: ParsedBundleConfig = {
    bundle: bundleData.bundle,
    ...(mergedVariables ? { variables: mergedVariables } : {}),
    ...(mergedTargets ? { targets: mergedTargets } : {}),
  };
  return { targetOptions, structuralResolutionBundle, resolutionBundle };
}

/**
 * Every finding for a bundle validated with a real target (or the preview, with no target),
 * checked against `resolutionBundle` (see {@link targetResolutionOf}).
 */
export async function inspectorFindingsAt(
  result: ValidatedBundle,
  bundleRoot: string,
  resolutionBundle: ParsedBundleConfig,
  target: string | undefined,
  preview?: ParsedBundleConfig,
): Promise<{ graph: BundleGraph; issues: InspectorIssue[] }> {
  const { graph, issues } = await inspectBundleAnalysis(result, bundleRoot, { resolutionBundle, ...(target !== undefined ? { target } : {}), ...(preview ? { preview } : {}) });
  return { graph, issues };
}

/**
 * Shared inspection result for consumers migrating to analysis facts (#815).
 * The graph remains a compatibility adapter until the other rule families migrate;
 * SQL rules use the snapshot and neither scan source nor construct presentation.
 */
export async function inspectBundleAnalysis(
  result: ValidatedBundle,
  bundleRoot: string,
  options: { resolutionBundle?: ParsedBundleConfig; target?: string; preview?: ParsedBundleConfig } = {},
): Promise<{ analysis: AnalysisSnapshot; graph: BundleGraph; issues: InspectorIssue[] }> {
  const graph = await checkedGraphOf(result, bundleRoot, options.target);
  const analysis = prepareAnalysis(analysisFactsFromGraph(graph, { bundleRoot, ...(options.target !== undefined ? { target: options.target } : {}), ...(result.cliVersion ? { cliVersion: result.cliVersion } : {}) }));
  const issues = buildInspectorIssues(
    graph,
    // Keep sync/include from the full config; only resolution fields are merged.
    { ...result.data, ...options.resolutionBundle },
    result.issues ?? [],
    bundleRoot,
    options.target,
    options.preview,
    analysis,
  );
  return { analysis: { ...analysis, findings: issues }, graph, issues };
}
