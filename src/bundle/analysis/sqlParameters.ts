/** SQL parameter analysis consumes collected facts, independently of graph presentation. */
import { effectiveParameters } from "../parameterValues.js";
import { sqlParameterIssues } from "../sqlParameterChecks.js";
import type { InspectorIssue } from "./findings.js";
import type { FileScanFailure } from "./fileFacts.js";
import type { AnalysisFacts } from "./snapshot.js";

export type SqlParameterPartAnalysis = {
  readonly findings: readonly InspectorIssue[];
  readonly failures: readonly FileScanFailure[];
} & (
  | { readonly state: "skipped"; readonly reason: "git_source" | "unknown_parameter_names" | "not_applicable" }
  | { readonly state: "checked" }
  | { readonly state: "incomplete"; readonly reason?: "source_unavailable" }
);

export interface SqlTaskAnalysis {
  readonly taskId: string;
  /** The outer task, followed by its for-each inner task when present. */
  readonly parts: readonly SqlParameterPartAnalysis[];
}

/** Evaluate once, retaining the task/part order where legacy callers insert findings. */
export function analyzeSqlParameters(snapshot: AnalysisFacts): readonly SqlTaskAnalysis[] {
  return snapshot.tasks.map(task => ({
    taskId: task.id,
    parts: (task.data ? [task.data, ...(task.data.nestedTask ? [task.data.nestedTask] : [])] : []).map((data): SqlParameterPartAnalysis => {
      if (task.usesGitSource) return { state: "skipped", reason: "git_source", findings: [], failures: [] };
      if (data.parameterNamesUnknown) return { state: "skipped", reason: "unknown_parameter_names", findings: [], failures: [] };
      const sources = data.fileReferences.filter(ref => ref.referenceType === "sql");
      if (!sources.length) return { state: "skipped", reason: "not_applicable", findings: [], failures: [] };
      const localSources = sources.filter(ref => ref.source !== "GIT");
      if (!localSources.length) return { state: "skipped", reason: "git_source", findings: [], failures: [] };
      const unavailable = localSources.some(ref => !ref.exists);
      const failures = localSources.filter(ref => ref.exists)
        .flatMap(ref => snapshot.files.get(`file:${ref.resolvedPath ?? ref.path}`)?.failures ?? []);
      return { ...(unavailable ? { state: "incomplete" as const, reason: "source_unavailable" as const } : { state: failures.length ? "incomplete" as const : "checked" as const }), failures, findings: sqlParameterIssues({
        taskId: task.id,
        taskName: task.name,
        parameters: effectiveParameters(data),
        files: data.fileReferences.map(reference => {
          const facts = snapshot.files.get(`file:${reference.resolvedPath ?? reference.path}`)?.code;
          return { reference, markers: facts?.sqlParameterMarkers ?? [], textParameters: facts?.sqlTextParameters ?? [] };
        }),
      }) };
    }),
  }));
}
