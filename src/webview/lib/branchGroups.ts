/**
 * An If/else task's direct dependents, listed under the branch each one waits on (#977).
 * A task that waits on both branches is in both lists.
 */
export interface Dependent {
  outcome?: unknown;
  /** A check rejects this dependency's outcome. */
  broken: boolean;
}

export interface BranchGroup<D> {
  title: "If True" | "If False" | "Invalid outcome" | "No outcome" | "Other outcome";
  broken: boolean;
  items: D[];
}

function titleOf({ outcome, broken }: Dependent): BranchGroup<never>["title"] {
  if (outcome === "true") return "If True";
  if (outcome === "false") return "If False";
  if (typeof outcome !== "string" || outcome.length === 0) return "No outcome";
  // One the checks don't judge, such as an unfilled variable, is not called invalid.
  return broken ? "Invalid outcome" : "Other outcome";
}

export function branchGroups<D extends Dependent>(dependents: readonly D[]): BranchGroup<D>[] {
  const order = ["If True", "If False", "Invalid outcome", "No outcome", "Other outcome"] as const;
  return order.flatMap((title) => {
    const items = dependents.filter((item) => titleOf(item) === title);
    if (items.length === 0) return [];
    return [{ title, broken: title !== "If True" && title !== "If False" && items.some((item) => item.broken), items }];
  });
}

export interface OutcomeIssue {
  kind?: string;
  taskId?: string | undefined;
  dependency?: { taskKey: string; outcome?: string } | undefined;
}

/**
 * Whether a check rejects this very dependency line. Matched on both ends and the outcome:
 * a task can have one rejected dependency beside one the checks don't judge.
 */
export function isRejectedDependency(
  issues: readonly OutcomeIssue[],
  edge: { source: string; target: string; data?: Record<string, unknown> | undefined },
): boolean {
  const jobId = edge.target.slice(0, edge.target.lastIndexOf(".tasks."));
  return issues.some(
    (issue) =>
      (issue.kind === "invalid_outcome" || issue.kind === "outcome_missing") &&
      issue.taskId === edge.target &&
      issue.dependency !== undefined &&
      edge.source === `${jobId}.tasks.${issue.dependency.taskKey}` &&
      issue.dependency.outcome === edge.data?.outcome,
  );
}

const OPERATOR_NAMES: Record<string, string> = {
  EQUAL_TO: "Equal to",
  NOT_EQUAL: "Not equal",
  GREATER_THAN: "Greater than",
  GREATER_THAN_OR_EQUAL: "Greater than or equal",
  LESS_THAN: "Less than",
  LESS_THAN_OR_EQUAL: "Less than or equal",
};

/**
 * A condition's subtitle without the operator's name that ends it, and that name: the symbol
 * already says it. The name comes from the task's `op`, never from the text, since an operand
 * can end the same way.
 */
export function splitOperator(subtitle: string, op: unknown): { comparison: string; operator: string | undefined } {
  const operator = typeof op === "string" ? OPERATOR_NAMES[op.trim()] : undefined;
  const ending = ` - ${operator}`;
  return operator && subtitle.endsWith(ending)
    ? { comparison: subtitle.slice(0, -ending.length), operator }
    : { comparison: subtitle, operator: undefined };
}
