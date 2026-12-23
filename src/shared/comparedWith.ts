/** What a comparison is with, in the same words in the sidebar and the Bundle Changes tab (#1145). */
import type { ComparedWith } from "./changesMessages.js";

/** Where the old version is from, to stand after "compared with". */
export function oldVersionWords({ choice, branch, leftIt }: ComparedWith): string {
  if (choice === "lastCommit") return "your last commit";
  if (branch === undefined) return "where your branch started";
  return leftIt ? `where your branch left ${branch}` : `the last commit shared with ${branch}`;
}

/** The menu's own entry, such as `Changes vs main`. */
export function comparedWithLabel({ choice, branch }: ComparedWith): string {
  return choice === "lastCommit" ? "Changes vs last commit" : branch === undefined ? "Changes on this branch" : `Changes vs ${branch}`;
}
