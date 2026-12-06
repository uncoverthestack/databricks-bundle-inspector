/**
 * Shared analysis facts. These contain no graph nodes, labels, tooltips or UI state.
 * This first slice covers task/file facts; other rule families still use the legacy adapter.
 */
import type { SqlTaskAnalysis } from "./sqlParameters.js";
import type { InspectorIssue } from "./findings.js";
import type { TaskNodeData } from "../resources/task.js";
import type { FileCodeFacts, FileScanFailure } from "./fileFacts.js";

export interface AnalysisContext {
  readonly bundleRoot: string;
  /** The target actually inspected. Do not infer a requested target after fallback. */
  readonly target?: string | null;
  readonly cliVersion?: string;
}

export interface TaskAnalysisFacts {
  readonly id: string;
  readonly name: string;
  readonly data?: TaskNodeData;
  readonly usesGitSource: boolean;
}

export interface FileAnalysisFacts {
  readonly id: string;
  readonly code?: FileCodeFacts;
  readonly failures?: readonly FileScanFailure[];
}

export interface AnalysisFacts {
  readonly context: AnalysisContext;
  /** Preserve task order, including repeated identities, for stable finding output. */
  readonly tasks: readonly TaskAnalysisFacts[];
  readonly files: ReadonlyMap<string, FileAnalysisFacts>;
}

/** Results from the migrated families, retained before compatibility assembly. */
export interface PreparedAnalysis extends AnalysisFacts {
  readonly sqlParameters: readonly SqlTaskAnalysis[];
}

/** Completed inspection: findings are present only after all current rule assembly. */
export interface AnalysisSnapshot extends PreparedAnalysis {
  readonly findings: readonly InspectorIssue[];
}

/**
 * Take a read-only view of already collected facts, without scanning, evaluating rules,
 * or copying source contents. Facts are shared for this inspection, not deep-frozen.
 */
export function createAnalysisFacts(
  context: AnalysisContext,
  tasks: readonly TaskAnalysisFacts[],
  files: Iterable<FileAnalysisFacts>,
): AnalysisFacts {
  return { context: { ...context }, tasks: [...tasks], files: new Map([...files].map(file => [file.id, file])) };
}
