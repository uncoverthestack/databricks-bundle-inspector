/**
 * What the Bundle Changes tab says about the comparison itself (#1145): what it compared with, why
 * it couldn't, and what it left out. Each list has every code the comparison can give, so a new one
 * fails the build until it has words.
 */
import type { CannotCompare, ChangedFile, DiffLocation, DiffResource, DiffVersion, FileReason, NotAnalyzed } from "../bundleDiff.js";
import type { Layer } from "../layers.js";
import type { ChangeKind } from "./changeWords.js";
import type { ChangesState, ComparedWith, CompareChoice } from "../../../shared/changesMessages.js";
import { needsBranch, oldVersionWords } from "../../../shared/comparedWith.js";
import { plural } from "./changeWords.js";
import { resourceGroupWords } from "../../../shared/resourceGroupWords.js";

const inOldVersion = (comparedWith: ComparedWith) => {
  const words = oldVersionWords(comparedWith);
  return words.startsWith("where") ? words : `in ${words}`;
};

const FILE_REASONS: Readonly<Record<FileReason, string>> = {
  ignoredByGit: "Git ignores it, so it has no old version",
  notOnDisk: "it isn't in this checkout",
  inSubmodule: "it is in a Git submodule",
  gitFilter: "Git stores it in another form, as Git LFS does",
  notDownloaded: "one of its versions isn't in this clone",
  outsideRepository: "it is outside this repository",
  tooLarge: "it is too large",
  brokenLink: "it is a link to a file or folder that isn't in its version",
};

export interface CannotCompareWords {
  title: string;
  /** What to do about it. */
  next: string;
  /** The CLI's or Git's own words. */
  message?: string;
  location?: DiffLocation;
  /** Other things to compare with, when one of those may work. */
  offers: CompareChoice[];
  /** Branches to offer by name. */
  branches?: string[];
}

export function cannotCompareWords(reason: CannotCompare, comparedWith: ComparedWith): CannotCompareWords {
  // What is ahead on another branch: only someone on that branch can change it, and the way back is above this.
  const ahead = comparedWith.showsAhead ? comparedWith.branch : undefined;
  const inVersion = (version: DiffVersion) => (version === "old" ? "The old version" : ahead !== undefined ? `The bundle on ${ahead}` : "This bundle");
  const others = ahead !== undefined ? [] : (["start", "branch", "lastCommit"] as const).filter((choice) => choice === "branch" || (choice !== comparedWith.choice && (choice !== "start" || comparedWith.startBranch !== undefined)));
  switch (reason.code) {
    case "noCli":
      return { title: "The Databricks CLI is needed to compare.", next: reason.message, offers: [] };
    case "cliTooOld":
      return {
        title: `Comparing needs Databricks CLI ${reason.needed} or newer.`,
        next: `${reason.version === undefined ? "The version of this one is unknown." : `This one is ${reason.version}.`} Update it, then compare again.`,
        offers: [],
      };
    case "noGit":
      return { title: "Git couldn't read this folder.", next: "Comparing needs Git, and the bundle in a Git repository.", message: reason.message, offers: [] };
    case "noCommits":
      return { title: "This repository has no commits yet.", next: "Commit the bundle once. Later changes are compared with that.", offers: [] };
    case "noBranch":
      if (needsBranch(comparedWith)) {
        const hasUsual = (comparedWith.others ?? []).some((name) => name === "main" || name === "master");
        const next = hasUsual ? "Git has no clear record of the branch yours was made from." : "This repository has no main or master branch.";
        return { title: "Pick a branch to compare with.", next, offers: others, branches: comparedWith.others ?? [] };
      }
      return {
        title: reason.branch === undefined ? "No branch to compare with was found." : `${comparedWith.isTag ? "Tag" : "Branch"} ${reason.branch} was not found.`,
        next: "Pick what to compare with.",
        offers: others,
        branches: comparedWith.others ?? [],
      };
    case "noCommonCommit":
      return {
        title: `Your branch and ${reason.branch} have no commit in common here.`,
        next: "If this clone is shallow, git fetch --unshallow gets the older commits. Or pick something else to compare with.",
        offers: others,
      };
    case "noBundle":
      if (reason.movedFrom) {
        return {
          title: `This bundle may have moved from ${listed(reason.movedFrom, "or")}.`,
          next: "What changed in it isn't shown. Check for removed resources: the next deploy may delete them.",
          offers: others,
        };
      }
      return reason.version === "old"
        ? { title: "This bundle is new.", next: `There was no databricks.yml ${inOldVersion(comparedWith)}, so everything in it is added.`, offers: others }
        : { title: ahead !== undefined ? `There is no databricks.yml on ${ahead}.` : "No databricks.yml was found.", next: "It may have been moved or deleted.", offers: [] };
    case "file":
      return { title: `${reason.file} can't be compared.`, next: `Reason: ${FILE_REASONS[reason.reason]}.`, offers: [] };
    case "notLoaded":
      return {
        title: `${inVersion(reason.version)} can't be loaded.`,
        next:
          reason.version === "old"
            ? `The Databricks CLI found an error in the bundle ${inOldVersion(comparedWith)}.${ahead !== undefined ? "" : " Pick something else to compare with."}`
            : ahead !== undefined
              ? "The Databricks CLI found this error in it."
              : "Fix this error, then save the file.",
        message: reason.message,
        ...(reason.location ? { location: reason.location } : {}),
        offers: reason.version === "old" ? others : [],
      };
    case "preinitScript":
      return {
        title: `${inVersion(reason.version)} has a preinit script.`,
        next: "That script can change the bundle's files before they are read. The inspector never runs a bundle's code, so it can't compare this one.",
        offers: reason.version === "old" ? others : [],
      };
  }
}

/** Why there is no comparison, or no newer one. Nothing while one is running, or when it worked. */
export function failedWords(message: { comparedWith: ComparedWith } & ChangesState): CannotCompareWords | undefined {
  if (message.state === "cannotCompare") return cannotCompareWords(message.reason, message.comparedWith);
  if (message.state === "failed") return { title: "The inspector couldn't finish the comparison.", next: "This is a fault in the inspector, not in the bundle.", message: message.message, offers: [] };
  return undefined;
}

/** For text copied while the tab still shows the comparison before the one that failed. */
export function outdatedWords(message: { comparedWith: ComparedWith } & ChangesState): string | undefined {
  const words = failedWords(message);
  return words && `From the last comparison that worked, not the newest files. ${words.title}`;
}

export interface NotComparedNote {
  text: string;
  /** Lines or files to look at, the changed ones first. */
  files: { name: string; change?: "added" | "removed" | "changed"; lines?: ChangedFile["lines"] }[];
  location?: DiffLocation;
}

const asSentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
const resourceWords = (resources: readonly DiffResource[], word: "and" | "or") => listed(resources.map(({ type, key }) => `${resourceGroupWords(type)} ${key}`), word);

/** Which entries belong to one kind of change. All the others only show with every kind. */
const OF_LAYER: Readonly<Partial<Record<NotAnalyzed["code"], readonly Layer[]>>> = { codeFiles: ["code"], gitSource: ["code"], oldNameInCode: ["names", "addedOrRemoved"] };

/** What wasn't compared, in words, for the kind of change in view. Never the same as "nothing changed". */
export function notComparedNotes(notAnalyzed: readonly NotAnalyzed[], picked: ChangeKind | "all" = "all"): NotComparedNote[] {
  const entries = notAnalyzed.filter(({ code }) => picked === "all" || OF_LAYER[code]?.some((layer) => layer === picked));
  // One line for all of these: a bundle can use dozens, and there is nothing to do about any of them.
  const secrets = entries.flatMap((entry) => (entry.code === "secretValue" ? [entry.resource] : []));
  const signIn = entries.flatMap((entry) => (entry.code === "needsSignIn" ? [entry.reference] : []));
  const notes = entries.flatMap((entry): NotComparedNote[] => {
    const at = "location" in entry && entry.location ? { location: entry.location } : {};
    switch (entry.code) {
      case "codeFiles":
        return [{
          text: `${plural(entry.files.length, "code file")} changed that no resource names. Code that runs may still use ${entry.files.length === 1 ? "it" : "them"}:`,
          files: entry.files.map(({ file, change, lines }) => ({ name: file, change, ...(lines ? { lines } : {}) })),
        }];
      case "gitSource":
        return [{ text: asSentence(`${resourceWords(entry.resources, "and")} ${entry.resources.length === 1 ? "runs" : "run"} files from a Git repository, not the ones here.`), files: [] }];
      case "oldNameInCode":
        return [{ text: `Notebooks and other files may still use the old name of ${resourceWords(entry.resources, "or")}. Search for it there.`, files: [] }];
      case "pythonCode":
        return [{
          text: `Resources this bundle defines in Python are not shown.${entry.changedFiles.length > 0 ? " Its Python changed:" : ""}`,
          files: entry.changedFiles.map((name) => ({ name, change: "changed" as const })),
        }];
      case "file":
        return [{ text: `${entry.file}: ${FILE_REASONS[entry.reason]}.`, files: [] }];
      case "cliWarning":
        return [{ text: `The Databricks CLI left a setting out${entry.versions.length === 1 && entry.versions[0] === "old" ? " of the old version" : ""}: ${entry.message}`, files: [], ...at }];
      case "secretValue":
      case "needsSignIn":
        return [];
    }
  });
  return [
    ...notes,
    ...(secrets.length > 0 ? [{ text: `Only known at deploy: the value of ${resourceWords(secrets, "and")}.`, files: [] }] : []),
    ...(signIn.length > 0 ? [{ text: `Only known after signing in: ${listed(signIn, "and")}.`, files: [] }] : []),
  ];
}

/** `a, b and c`; past three, `a, b, c and 4 more`. */
export function listed(names: readonly string[], word: "and" | "or"): string {
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} ${word} ${shown.at(-1)}`;
}

/** Entries that can hide a changed setting. The others are about values or code, and say so. */
const HIDES_SETTINGS = new Set<NotAnalyzed["code"]>(["cliWarning", "pythonCode", "file"]);

/** What is said when no change was found: never that nothing changed, when a setting may have. */
export function noChangesWords(notAnalyzed: readonly NotAnalyzed[], hasMore: boolean): string {
  if (hasMore) return "No changes here";
  return notAnalyzed.some(({ code }) => HIDES_SETTINGS.has(code)) ? "No changes found in what was compared" : "No settings changed";
}
