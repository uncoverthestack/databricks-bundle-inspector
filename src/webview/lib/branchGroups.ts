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
