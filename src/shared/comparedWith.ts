/** What a comparison is with, in the same words in the sidebar and the Bundle Changes tab (#1145). */
import type { ComparedWith } from "./changesMessages.js";

/** Where the old version is from, to stand after "compared with". */
export function oldVersionWords({ choice, branch, leftIt }: ComparedWith): string {
  if (choice === "lastCommit") return "your last commit";
  if (branch === undefined) return "where your branch started";
  return leftIt ? `where your branch left ${branch}` : `the last commit shared with ${branch}`;
}

/** The same in two words, such as `vs trunk`. Nothing while no branch is known: `main` is never assumed. */
export function versusWords({ choice, branch }: ComparedWith): string | undefined {
  return choice === "lastCommit" ? "vs last commit" : branch === undefined ? undefined : `vs ${branch}`;
}

/**
 * Where to look when nothing changed on this branch and the picked one has work of its own: this
 * tab shows this branch's changes, as a pull request does, so that work is not in it. The branches
 * in it are drawn as such. Nothing is said when switching alone wouldn't show the work, and there is
 * no branch here to compare with.
 */
export function onlyThereWords({ branch, current, onlyThere }: ComparedWith): (string | { branch: string })[] | undefined {
  if (branch === undefined || !onlyThere || (!onlyThere.showsThere && current === undefined)) return undefined;
  const { commits, showsThere } = onlyThere;
  const toSee = ` to see its ${commits === 1 ? "commit" : `${commits} commits`}.`;
  // No comma after a name: a long one fills its line, and the comma would start the next.
  return showsThere || current === undefined ? ["Switch to ", { branch }, toSee] : ["Switch to ", { branch }, " and compare it with ", { branch: current }, toSee];
}

/** Git has no record of the branch this one was made from, and there is no `main` or `master`: only the user can say. */
export const needsBranch = ({ choice, branch, others }: ComparedWith): boolean => choice === "start" && branch === undefined && others !== undefined;
