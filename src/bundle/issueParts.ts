/** Small pieces every group of checks builds its findings from. */
import type { IssueFix } from "./analysis/findings.js";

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

export function sourceFileForTask(task: { taskData?: { sourceFile: string } }): string | undefined {
  const sourceFile = task.taskData?.sourceFile;
  return sourceFile && sourceFile.trim() ? sourceFile : undefined;
}
