/** Small pieces every group of checks builds its findings from. */
import type { BundleGraphNode } from "./graph/bundleGraph.js";
import type { IssueFix } from "./issues.js";

export function issueLocation(file?: string, line?: number, column?: number) {
  return {
    ...(file ? { file } : {}),
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  };
}

export function replacementFix(oldText: string, newText: string): IssueFix {
  return { oldText, newText, title: `Change to "${newText}"` };
}

export function sourceFileForTask(task: BundleGraphNode): string | undefined {
  const sourceFile = task.taskData?.sourceFile;
  return sourceFile && sourceFile.trim() ? sourceFile : undefined;
}
