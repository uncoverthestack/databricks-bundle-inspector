/**
 * `changes` (#104): what the current branch changes in each bundle, for a pull request. Compares
 * as the Bundle Changes tab does: no sign-in, no network, and no code of a bundle runs.
 */
import path from "node:path";
import { cannotCompareWords } from "../bundle/diff/words/compareWords.js";
import { BUNDLE_DIFF_SCHEMA_VERSION, type CannotCompare } from "../bundle/diff/bundleDiff.js";
import { compareToDraw, type Compared, type CompareOptions } from "../bundle/diff/compareWithGit.js";
import { versionToDraw } from "../bundle/diff/drawnVersion.js";
import { branchOnServer, commitOf, GitError, lastCommit } from "../bundle/diff/gitVersions.js";
import { SecretNames, secretTexts } from "../bundle/diff/secretNames.js";
import type { BundleChanges, ChangesReport } from "../bundle/diff/words/changesMarkdown.js";
import { displayPath } from "./discover.js";
import { removeWhenStopped } from "./stopped.js";

export type ChangesOutcome =
  /**
   * `isBroken`: a bundle doesn't load as it is now, so there is no report on it. `noStart`: the bundles
   * with no commit to compare with in their checkout, each with why, when others have one.
   */
  | { ok: true; report: ChangesReport; isBroken: boolean; noStart: string[] }
  | { ok: false; message: string };

/** What to compare with, and what to do when it isn't there. */
interface Start extends Pick<CompareOptions, "branch" | "commit"> {
  /** As people say it. */
  name?: string;
  missing: string;
}

const FULL_HISTORY = "In CI, check out the whole history, such as fetch-depth: 0 in actions/checkout.";

/**
 * Where to start from. In a pull request, GitHub Actions checks out a merge of the pull request
 * into its base: the first parent of that merge is the base, so what differs is the pull request
 * and nothing else. Two commits are enough for that (`fetch-depth: 2`).
 */
export async function startOf(folder: string, base: string | undefined, env: NodeJS.ProcessEnv): Promise<Start> {
  if (base !== undefined) {
    // Azure Pipelines and a GitHub merge queue give a branch by its full name.
    const name = base.replace(/^refs\/heads\//, "");
    // A CI checkout has every branch as the server's, and one of its own only for what it runs on.
    const branch = (await commitOf(folder, base)) === undefined ? await branchOnServer(folder, name) : undefined;
    return { branch: branch ?? base, name, missing: `"${base}" was not found in this repository. ${FULL_HISTORY}` };
  }
  // `pull_request_target` checks out the base itself, which has nothing of the pull request.
  if (env.GITHUB_EVENT_NAME === "pull_request" && env.GITHUB_BASE_REF) {
    const name = env.GITHUB_BASE_REF;
    if (env.GITHUB_SHA && (await lastCommit(folder)) === (await commitOf(folder, env.GITHUB_SHA))) {
      return { commit: "HEAD^1", name, missing: `The commit of ${name} this pull request is compared with isn't in this checkout. Set fetch-depth: 2 in actions/checkout.` };
    }
    return { branch: `origin/${name}`, name, missing: `Branch ${name}, which this pull request is for, isn't in this checkout. Set fetch-depth: 0 in actions/checkout.` };
  }
  return { missing: `Git has no record of the branch this one was made from. Name it with --base, such as --base main. ${FULL_HISTORY}` };
}

/** One bundle compared with its start. Without the start that was asked for, never with another one. */
async function compareOne(root: string, base: string | undefined, env: NodeJS.ProcessEnv, options: Omit<CompareOptions, "bundleRoot">): Promise<{ result: Compared; start: Start }> {
  try {
    const start = await startOf(root, base, env);
    const { branch, commit } = start;
    return { start, result: await compareToDraw({ ...options, bundleRoot: root, ...(branch !== undefined ? { branch } : {}), ...(commit !== undefined ? { commit } : {}) }) };
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    const { message } = error;
    return { start: { missing: message }, result: { diff: { schemaVersion: BUNDLE_DIFF_SCHEMA_VERSION, status: "cannotCompare", reason: { code: "noGit", message } } } };
  }
}

/** Reasons that are about the machine or the checkout: mostly every bundle has them, but one can be in a repository of its own. */
function setupProblem(reason: CannotCompare, start: Start): string | undefined {
  switch (reason.code) {
    case "noBranch":
      return start.missing;
    case "noCommonCommit":
      return `This branch and ${reason.branch} have no commit in common in this checkout. ${FULL_HISTORY}`;
    case "noCli":
    case "cliTooOld":
    case "noGit":
    case "noCommits": {
      const { title, next, message } = cannotCompareWords(reason, { choice: "lastCommit" });
      return [title, reason.code === "cliTooOld" ? next.replace(", then compare again", "") : next, message].filter(Boolean).join(" ");
    }
    default:
      return undefined;
  }
}

/** Why one bundle can't be compared, when the others can. */
function bundleProblem(reason: CannotCompare, name: string | undefined): string[] {
  if (reason.code === "noBundle" && reason.version === "old" && !reason.movedFrom) return ["This bundle is new: everything in it is added."];
  const { title, next, message } = cannotCompareWords(reason, { choice: "start", ...(name !== undefined ? { branch: name } : {}) });
  // What to do next is said for the tab, which has a menu for it.
  return [reason.code === "notLoaded" ? title : `${title} ${next}`, ...(message !== undefined ? ["", message] : [])];
}

const AT_ONCE = 4;

export async function changesIn(
  roots: readonly string[],
  { base, databricksCli }: { base: string | undefined; databricksCli: string },
  cwd: string,
  env: NodeJS.ProcessEnv,
  version: string,
): Promise<ChangesOutcome> {
  const compared = new Map<string, { result: Compared; start: Start }>();
  const waiting = [...roots];
  const { remember, done } = removeWhenStopped();
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, roots.length) }, async () => {
      for (let root = waiting.shift(); root !== undefined; root = waiting.shift()) {
        compared.set(root, await compareOne(root, base, env, { cliPath: databricksCli, onTempFolder: remember }));
      }
    }),
  ).finally(done);

  const setupProblems = new Map<string, string>();
  for (const root of roots) {
    const { result: { diff }, start } = compared.get(root)!;
    const problem = diff.status === "cannotCompare" ? setupProblem(diff.reason, start) : undefined;
    if (problem !== undefined) setupProblems.set(root, problem);
  }
  const withPath = [...setupProblems].map(([root, problem]) => `${displayPath(root, cwd)}: ${problem}`);
  // Nothing to report on. Said once when it is the same for all.
  if (setupProblems.size === roots.length) return { ok: false, message: new Set(setupProblems.values()).size === 1 ? [...setupProblems.values()][0]! : withPath.join("\n") };

  const bundles: BundleChanges[] = [];
  let cliVersion: string | undefined;
  let isBroken = false;
  for (const root of roots) {
    const { result, start } = compared.get(root)!;
    const { diff, versions } = result;
    cliVersion ??= result.cliVersion;
    const shown = displayPath(root, cwd);
    if (diff.status === "cannotCompare") {
      const { reason } = diff;
      const setup = setupProblems.get(root);
      if (setup !== undefined) {
        bundles.push({ path: shown, notCompared: [setup] });
        continue;
      }
      const broken = result.brokenNow ?? (reason.code === "notLoaded" && reason.version === "new" ? reason : undefined);
      if (broken) isBroken = true;
      // What a move may delete is worth saying beside the error. That it is new, or that the old version was broken too, isn't.
      const isMoved = reason.code === "noBundle" && reason.movedFrom !== undefined;
      const problems = broken ? [...(isMoved ? [reason] : []), broken] : [reason];
      bundles.push({ path: shown, notCompared: problems.flatMap((problem, index) => [...(index > 0 ? [""] : []), ...bundleProblem(problem, start.name)]) });
      continue;
    }
    const secrets = new SecretNames(secretTexts(versions!));
    const name = versions!.new.config.bundle?.name;
    const comparedWith = start.name ?? diff.base.branch?.replace(/^origin\//, "");
    bundles.push({
      path: shown,
      ...(typeof name === "string" && name !== "" ? { name } : {}),
      diff,
      ...(comparedWith !== undefined ? { comparedWith } : {}),
      versions: { old: versionToDraw(versions!.old, undefined, secrets), now: versionToDraw(versions!.new, undefined, secrets) },
    });
  }
  return { ok: true, isBroken, noStart: withPath, report: { version, ...(cliVersion !== undefined ? { databricksCli: cliVersion } : {}), bundles } };
}

/** The file a run's summary page is made from, when there is one. */
export const summaryFile = (env: NodeJS.ProcessEnv, cwd: string): string | undefined => (env.GITHUB_STEP_SUMMARY ? path.resolve(cwd, env.GITHUB_STEP_SUMMARY) : undefined);
