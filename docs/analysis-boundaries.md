# Shared analysis boundaries

Issue [#815](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/815) separates analysis from graph presentation incrementally. This is the first task/file slice, not completion of that separation.

`analysis/findings.ts` owns finding types and stable codes. `analysis/fileFacts.ts` owns collected code facts and source scan failures. Existing imports from `issues.ts` and `graph/bundleGraph.ts` remain compatibility exports.

`AnalysisFacts` holds ordered task facts, file facts and the actual inspection context. `PreparedAnalysis` retains the migrated family results (including coverage state), and `AnalysisSnapshot` adds the full findings after compatibility assembly; collecting facts alone never creates an apparently clean completed result. The context records the inspected target and CLI version when supplied. Requested targets and fallback decisions remain with the current inspection/session callers and are not inferred from unresolved CLI values.

The facts are read-only views for one inspection. Arrays and maps have their own containers; underlying task and code facts are shared, not deep-frozen or scanned again. Failed source scans remain present even when they cannot establish a finding.

## Current path

```mermaid
flowchart LR
    CLI[Validated CLI output and source files] --> Graph[Legacy graph construction and enrichment]
    Graph --> Adapter[analysisFactsFromGraph]
    Adapter --> Facts[AnalysisFacts]
    Facts --> SQL[SQL parameter rule family]
    Graph --> Other[Unmigrated rule families]
    SQL --> Findings[Ordered findings]
    Other --> Findings
    Facts --> Snapshot[AnalysisSnapshot]
    Findings --> Snapshot
```

`inspectBundleAnalysis` returns the completed snapshot alongside the compatibility graph. `inspectorFindings` and `inspectorFindingsAt` keep their existing `{ graph, issues }` result shape. Direct `buildInspectorIssues` callers get the same adapter automatically. Supplying facts from a different task order fails explicitly instead of silently skipping checks.

SQL analysis reads only the collected task/file facts and central effective parameter values. It returns findings and referenced source failures for each task part, with an explicit `checked`, `incomplete` or `skipped` state and the reason for a skipped check. `prepareAnalysis` evaluates this family once, and the completed snapshot retains those results so consumers do not repeat rule evaluation. Legacy assembly inserts its findings in the original order, including for-each inner tasks and repeated task identities; source-failure diagnostics retain their existing assembly. Git jobs and unresolved parameter containers retain their previous exclusions.

## Dependency direction and remaining work

Analysis contracts and the migrated SQL family must not depend on graph construction, VS Code, React, the extension host, or the webview. A test follows relative imports, including type-only imports, to enforce that boundary. Graph adapters and consumer entry points may depend on analysis.

The intended final path is CLI/source collection → analysis facts → rules/completed snapshot → graph and report presentation. The legacy graph still collects facts for this slice, so graph construction is **not yet downstream**. Resources, relationships, the remaining checks, and the other source-collection/presentation steps must migrate before #815 can close. This does not create another rule registry or implement session lifecycle changes from #652.

Compatibility is checked with recorded CLI fixtures, existing unit/semantic suites, graph/legacy-entry-point tests, and the pinned public-bundle comparison. A behavior-preserving extraction must produce no finding differences; behavior fixes belong in separate changes.
