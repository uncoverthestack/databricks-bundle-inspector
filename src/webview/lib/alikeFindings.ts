/**
 * Findings that repeat across tasks, for the graph's Issues list (issue 986).
 *
 * The list already puts findings under a heading per kind. Within one heading, three or
 * more findings of the same severity are one mistake repeated: the first is shown and the
 * others wait behind a "N more like this" line. Two are left as two rows, since hiding one
 * behind a line of its own would save nothing.
 */

/** Fewest findings of one kind and severity that are folded. */
export const ALIKE_MINIMUM = 3;

export interface AlikeRun<T> {
  /** Always shown. */
  first: T;
  /** Shown once the run is opened. Empty when there is nothing to fold. */
  rest: T[];
}

/**
 * Splits one heading's rows into runs, in the order the rows came. Rows with no severity
 * (tasks, files) are never folded.
 */
export function alikeRuns<T extends { severity?: string | undefined }>(items: readonly T[]): AlikeRun<T>[] {
  const bySeverity = new Map<string, T[]>();
  for (const item of items) {
    if (!item.severity) continue;
    bySeverity.set(item.severity, [...(bySeverity.get(item.severity) ?? []), item]);
  }
  const runs: AlikeRun<T>[] = [];
  const folded = new Set<T>();
  for (const item of items) {
    if (folded.has(item)) continue;
    const alike = item.severity ? (bySeverity.get(item.severity) ?? []) : [];
    if (alike.length >= ALIKE_MINIMUM && alike[0] === item) {
      const rest = alike.slice(1);
      for (const other of rest) folded.add(other);
      runs.push({ first: item, rest });
    } else {
      runs.push({ first: item, rest: [] });
    }
  }
  return runs;
}
