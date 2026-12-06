/** Transitional adapter: graph construction still collects facts for unmigrated families. */
import type { BundleGraph, BundleGraphNode } from "./bundleGraph.js";
import { createAnalysisFacts, type AnalysisContext, type AnalysisFacts } from "../analysis/snapshot.js";

export function analysisFactsFromGraph(graph: BundleGraph, context: AnalysisContext): AnalysisFacts {
  // Keep the first owner, as the existing finding index does. File facts keep the last.
  const owners = new Map<string, BundleGraphNode>();
  for (const node of graph.nodes) if (!owners.has(node.id)) owners.set(node.id, node);
  return createAnalysisFacts(
    context,
    graph.nodes.filter(node => node.nodeType === "task").map(task => {
      const parentId = task.parentId ?? task.taskData?.parentJobId;
      const gitSource = parentId ? owners.get(parentId)?.data.git_source : undefined;
      return {
        id: task.id, name: task.displayName, ...(task.taskData ? { data: task.taskData } : {}),
        usesGitSource: Boolean(gitSource && typeof gitSource === "object"),
      };
    }),
    graph.nodes.filter(node => node.nodeType === "file").map(file => ({
      id: file.id, ...(file.codeFacts ? { code: file.codeFacts } : {}), ...(file.scanFailures ? { failures: file.scanFailures } : {}),
    })),
  );
}
