/** What a comparison is with, in the same words in the sidebar and the Bundle Changes tab (#1145). */
import type { ComparedWith } from "./changesMessages.js";

export interface CheckedOut {
  name: string;
  kind: "branch" | "tag" | "commit";
}

/** What the changes are on. Nothing before Git has answered. */
export function checkedOut({ current, detached }: Pick<ComparedWith, "current" | "detached">): CheckedOut | undefined {
  if (current !== undefined) return { name: current, kind: "branch" };
  return detached && { name: detached.name, kind: detached.isTag ? "tag" : "commit" };
}

/** The branch or tag it is compared with, or the one looked at. Nothing while none is known. */
export const comparedName = ({ branch, isTag }: Pick<ComparedWith, "branch" | "isTag">): CheckedOut | undefined => (branch === undefined ? undefined : { name: branch, kind: isTag ? "tag" : "branch" });

/** Where the old version is from, to stand after "compared with". */
export function oldVersionWords({ choice, branch, leftIt, showsAhead, current, detached }: ComparedWith): string {
  if (showsAhead) return `the last commit shared with ${checkedOut({ current, detached })?.name ?? "yours"}`;
  if (choice === "lastCommit") return "your last commit";
  if (branch === undefined) return "where your branch started";
  return leftIt ? `where your branch left ${branch}` : `the last commit shared with ${branch}`;
}

/** The same in two words, such as `vs trunk`. Nothing while no branch is known: `main` is never assumed. */
export function versusWords({ choice, branch }: ComparedWith): string | undefined {
  return choice === "lastCommit" ? "vs last commit" : branch === undefined ? undefined : `vs ${branch}`;
}

/** What the picked branch has that this tab doesn't show: it shows this branch's changes, as a pull request does. To stand after the branch's name. */
export function aheadWords({ branch, commitsAhead }: ComparedWith): string | undefined {
  return branch === undefined || !commitsAhead ? undefined : `is ${commitsAhead === 1 ? "1 commit" : `${commitsAhead} commits`} ahead for this bundle.`;
}

/** Git has no record of the branch this one was made from, and there is no `main` or `master`: only the user can say. */
export const needsBranch = ({ choice, branch, others }: ComparedWith): boolean => choice === "start" && branch === undefined && others !== undefined;
