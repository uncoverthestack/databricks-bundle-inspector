/** Why the graph still shows an earlier check of its bundle: a newer one gave nothing to draw. */
export const OUT_OF_DATE_REASONS = ["notLoaded", "gone", "notChecked"] as const;
export type OutOfDateReason = (typeof OUT_OF_DATE_REASONS)[number];

const WHY: Readonly<Record<OutOfDateReason, string>> = {
  notLoaded: "this bundle can't be loaded",
  gone: "its databricks.yml was moved or deleted",
  notChecked: "the last check didn't finish",
};

/** The note above the graph. */
export function outOfDateNote(reason: OutOfDateReason): string {
  return `Out of date: ${WHY[reason]}. The graph shows the last version that could be checked.${reason === "notLoaded" ? " Fix the error in the Problems panel, then save the file." : ""}`;
}

/** The line on top of a copied review, which leaves the note behind. */
export function outOfDateLine(reason: OutOfDateReason): string {
  return `**Out of date:** ${WHY[reason]}. This is the last version that could be checked.`;
}
