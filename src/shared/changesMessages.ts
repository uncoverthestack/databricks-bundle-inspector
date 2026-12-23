/**
 * The messages between the extension and the Bundle Changes tab (#1145), apart from the inspector's
 * own (webviewMessages.ts): each tab can only ask for what it needs. Both sides check what arrives.
 */
import type { BundleDiff, CannotCompare, DiffLocation } from "../bundle/diff/bundleDiff.js";
import type { DrawnChanges } from "../bundle/diff/drawChanges.js";

export type ComparedDiff = Extract<BundleDiff, { status: "compared" }>;

/** What the bundle is compared with: where the branch started, a branch the user picked, or what isn't committed yet. */
export type CompareChoice = "start" | "branch" | "lastCommit";

export interface ComparedWith {
  choice: CompareChoice;
  /** As people say it, without `origin/`. Not known until the first comparison is done. */
  branch?: string;
  /** The branch `start` compares with, for its entry in the menu while something else is picked. */
  startBranch?: string;
  /** The current branch was made from it. Not so on that branch itself, or with no branch checked out. */
  leftIt?: boolean;
}

export type ChangesState =
  | { state: "comparing" }
  /** The comparison itself broke: a fault here, never in the bundle. */
  | { state: "failed"; message: string }
  | { state: "cannotCompare"; reason: CannotCompare }
  /** `target` is the one drawn, or null for the structural preview. */
  | { state: "compared"; diff: ComparedDiff; target: string | null; drawn: DrawnChanges };

/** Extension to the tab. */
export type ChangesMessage = { type: "bundleChanges"; bundleRoot: string; bundleName: string; comparedWith: ComparedWith } & ChangesState;

/** The tab to the extension. */
export type ChangesRequest =
  | { type: "webviewReady" }
  | { type: "selectTarget"; target: string | null }
  /** `branch` opens the list of branches. */
  | { type: "compareWith"; choice: CompareChoice }
  | { type: "compareAgain" }
  /** A file of today's bundle, as the graph names it. */
  | { type: "openFile"; path: string; line: number | undefined; column: number | undefined }
  /** A line of either version, as the comparison names it. */
  | { type: "openLocation"; location: DiffLocation }
  /** The old and new text of a file side by side. */
  | { type: "openDiff"; file: string }
  | { type: "copyChanges"; markdown: string }
  | { type: "contextMenuSelection"; text: string };
