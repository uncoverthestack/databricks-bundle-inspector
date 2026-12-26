/**
 * What the Bundle Changes tab shows (#1145): which bundle, compared with what, for which target,
 * and the comparison behind it. The tab, Git and the CLI are handed in, and nothing here needs
 * VS Code, so what is shown after a save, a switch or a failure is unit tested.
 */
import type { BundleDiff, DiffLocation } from "../bundle/diff/bundleDiff.js";
import type { Compared, CompareOptions } from "../bundle/diff/compareWithGit.js";
import type { DrawnChanges } from "../bundle/diff/drawChanges.js";
import type { BranchStart, OnlyThere, PickedBranch } from "../bundle/diff/gitVersions.js";
import { changesMarkdown } from "../bundle/diff/words/changesMarkdown.js";
import { outdatedWords } from "../bundle/diff/words/compareWords.js";
import type { ChangesMessage, ChangesState, ComparedDiff, ComparedWith } from "../shared/changesMessages.js";
import path from "node:path";

/** What to compare with: where the branch started, a picked branch, or what isn't committed yet. */
export type Question = { choice: "start" | "lastCommit" } | { choice: "branch"; branch: PickedBranch };

export interface ChangesSessionParts {
  compare(options: CompareOptions): Promise<Compared>;
  draw(compared: Compared & Required<Pick<Compared, "versions">>, bundleRoot: string, target: string | undefined): Promise<DrawnChanges>;
  /** Where the current branch started. Nothing when Git can't say. */
  branchStart(bundleRoot: string): Promise<BranchStart | undefined>;
  /** The branch picked for a bundle, kept for the next time. Nothing when none was, or the pick was undone. */
  pickedBranch(bundleRoot: string): PickedBranch | undefined;
  pickBranch(bundleRoot: string, branch: PickedBranch | undefined): void;
  /** The picked branch is the one checked out. */
  isPickCheckedOut(bundleRoot: string, branch: PickedBranch): Promise<boolean>;
  /** What the picked branch has and this one doesn't. */
  onlyOnPicked(bundleRoot: string, branch: PickedBranch): Promise<OnlyThere | undefined>;
  cliPath(): string | undefined;
  publish(message: ChangesMessage): void;
}

/** One comparison that worked. Another target of it is drawn when it is asked for, and kept. */
interface Comparison {
  diff: ComparedDiff;
  comparedWith: ComparedWith;
  oldCommit: string;
  cliVersion: string | undefined;
  draw(target: string | null): Promise<DrawnChanges>;
}

/** One bundle compared with one thing. Something else to compare with is a new one, so an answer that comes late has nowhere to go. */
interface Asked {
  readonly bundleRoot: string;
  /** What was asked for. It stays when another branch is checked out. */
  question: Question;
  /** What that comes to on the branch checked out now. */
  used: Question;
  /** The question is a pick from another time, and that branch may be gone since. */
  isRemembered: boolean;
  target: string | null;
  start?: BranchStart;
  comparison?: Comparison;
  /** The last view the tab was given, and what came after it: that a newer one is on its way, or can't be made. */
  view?: ChangesMessage;
  since?: ChangesMessage;
  /** The comparison behind `view`: a newer one may be there already, and not drawn yet. */
  shown?: Comparison;
  /** The lines a failed comparison names, and the commit an old one is from. */
  failedAt?: { location: DiffLocation; oldCommit: string | undefined };
  isRunning: boolean;
  runAgain: boolean;
}

export class ChangesSession {
  private asked: Asked | undefined;

  constructor(private readonly parts: ChangesSessionParts) {}

  get bundleRoot(): string | undefined {
    return this.asked?.bundleRoot;
  }

  /** Shows a bundle's changes. The one on show already keeps what it is compared with, and its target. */
  open(bundleRoot: string): Promise<void> {
    if (this.asked?.bundleRoot === bundleRoot) return this.compareAgain();
    const branch = this.parts.pickedBranch(bundleRoot);
    return this.ask({ bundleRoot, question: branch ? { choice: "branch", branch } : { choice: "start" }, isRemembered: branch !== undefined, target: null });
  }

  compareWith(question: Question): Promise<void> {
    const { asked } = this;
    if (!asked) return Promise.resolve();
    // The last commit is a quick look at what isn't committed: the branch stays the one to come back to.
    if (question.choice !== "lastCommit") this.parts.pickBranch(asked.bundleRoot, question.choice === "branch" ? question.branch : undefined);
    return this.ask({ bundleRoot: asked.bundleRoot, question, isRemembered: false, target: asked.target, ...(asked.start ? { start: asked.start } : {}) });
  }

  /** A branch the tab was offered, by its name there. */
  offered(name: string): PickedBranch | undefined {
    return this.asked?.start?.others.find((branch) => branch.name === name);
  }

  /** After a save, a commit or a switch. One at a time: changes that come meanwhile share the next one. */
  async compareAgain(): Promise<void> {
    const { asked } = this;
    if (!asked) return;
    asked.runAgain = true;
    if (asked.isRunning) return;
    asked.isRunning = true;
    while (asked.runAgain && this.asked === asked) {
      asked.runAgain = false;
      await this.compare(asked);
    }
    asked.isRunning = false;
  }

  async selectTarget(target: string | null): Promise<void> {
    const { asked } = this;
    if (!asked?.comparison || (target !== null && !asked.comparison.diff.targets.includes(target))) return;
    asked.target = target;
    try {
      await this.show(asked);
    } catch (error) {
      this.fail(asked, error);
    }
  }

  close(): void {
    this.asked = undefined;
  }

  /** Everything the tab needs when it starts, or starts again. */
  replay(): void {
    const { view, since } = this.asked ?? {};
    if (view) this.parts.publish(view);
    if (since) this.parts.publish(since);
  }

  /** The version a line is in, when the tab was given that line: it can open no other file through here. */
  placeOf(location: DiffLocation): { bundleRoot: string; file: string; oldCommit: string | undefined } | undefined {
    const { asked } = this;
    if (!asked) return undefined;
    const { comparison, failedAt, bundleRoot } = asked;
    const { file, version } = location;
    const place = (commit: string | undefined) => (version === "new" || commit !== undefined ? { bundleRoot, file, oldCommit: version === "old" ? commit : undefined } : undefined);
    if (failedAt && failedAt.location.file === file && failedAt.location.version === version) return place(failedAt.oldCommit);
    return comparison && filesOf(comparison.diff).has(file) ? place(comparison.oldCommit) : undefined;
  }

  /** The same for both versions of a file. */
  diffOf(file: string): { bundleRoot: string; file: string; oldCommit: string } | undefined {
    const { comparison, bundleRoot } = this.asked ?? {};
    return bundleRoot !== undefined && comparison && filesOf(comparison.diff).has(file) ? { bundleRoot, file, oldCommit: comparison.oldCommit } : undefined;
  }

  /** The report on the bundle, from the comparison the tab shows. Nothing when it shows none. */
  async report(version: string): Promise<string | undefined> {
    const { shown, since, bundleRoot } = this.asked ?? {};
    if (!shown || bundleRoot === undefined) return undefined;
    const outdated = since && outdatedWords(since);
    const { now, old } = await shown.draw(null);
    const name: unknown = now.config.bundle?.name;
    const { choice, branch } = shown.comparedWith;
    return changesMarkdown({
      version,
      ...(shown.cliVersion !== undefined ? { databricksCli: shown.cliVersion } : {}),
      bundles: [{
        ...(typeof name === "string" && name !== "" ? { path: ".", name } : { path: path.basename(bundleRoot) }),
        diff: shown.diff,
        // The last commit has no name of its own, only its number.
        ...(choice !== "lastCommit" && branch !== undefined ? { comparedWith: branch } : {}),
        versions: { old, now: now.config },
        ...(outdated !== undefined ? { outdated } : {}),
      }],
    });
  }

  private ask(asked: Omit<Asked, "used" | "isRunning" | "runAgain">): Promise<void> {
    this.asked = { ...asked, used: asked.question, isRunning: false, runAgain: false };
    return this.compareAgain();
  }

  private async compare(asked: Asked): Promise<void> {
    const { bundleRoot } = asked;
    this.say(asked, { state: "comparing" });
    try {
      // Without Git, the comparison says what is wrong.
      const starting = this.parts.branchStart(bundleRoot).then((start) => this.startsAt(asked, start), () => undefined);
      let { question } = asked;
      if (question.choice === "branch") {
        const [isOnPicked, start] = await Promise.all([this.parts.isPickCheckedOut(bundleRoot, question.branch).catch(() => false), starting]);
        question = questionFor(question.branch, isOnPicked, start);
      }
      if (this.asked !== asked) return;
      const isOther = question.choice !== asked.used.choice;
      asked.used = question;
      if (isOther) this.say(asked, { state: "comparing" });
      const cliPath = this.parts.cliPath();
      const [compared, onlyThere] = await Promise.all([
        this.parts.compare({
          bundleRoot,
          ...(question.choice === "branch" ? { branch: question.branch.ref } : question.choice === "lastCommit" ? { commit: "HEAD" } : {}),
          ...(cliPath !== undefined ? { cliPath } : {}),
        }),
        question.choice === "branch" ? this.parts.onlyOnPicked(bundleRoot, question.branch).catch(() => undefined) : undefined,
        starting,
      ]);
      // Something else was asked meanwhile, or the tab is closed: nothing to draw.
      if (this.asked !== asked) return;
      const { diff, versions, oldCommit } = compared;
      if (diff.status === "cannotCompare" || !versions || oldCommit === undefined) {
        if (diff.status === "compared") throw new Error("The comparison came back without its two versions.");
        if (diff.reason.code === "noBranch" && asked.isRemembered && question.choice === "branch") {
          this.parts.pickBranch(bundleRoot, undefined);
          asked.question = asked.used = { choice: "start" };
          asked.isRemembered = false;
          asked.runAgain = true;
          return;
        }
        const reason = withPickedName(diff.reason, question);
        if ("location" in reason && reason.location) asked.failedAt = { location: reason.location, oldCommit };
        this.say(asked, { state: "cannotCompare", reason });
        return;
      }
      const drawings = new Map<string | null, Promise<DrawnChanges>>();
      asked.comparison = {
        diff,
        comparedWith: { ...comparedWith(question, asked.start), ...(onlyThere ? { onlyThere } : {}) },
        oldCommit,
        cliVersion: compared.cliVersion,
        draw: (target) => {
          const kept = drawings.get(target);
          if (kept) return kept;
          const drawn = this.parts.draw({ ...compared, versions }, bundleRoot, target ?? undefined);
          drawings.set(target, drawn);
          // One that failed can be asked for again.
          drawn.catch(() => drawings.delete(target));
          return drawn;
        },
      };
      // The target in view may be gone from the bundle since.
      if (asked.target !== null && !diff.targets.includes(asked.target)) asked.target = null;
      if (question.choice === "branch") asked.isRemembered = false;
      delete asked.since;
      delete asked.failedAt;
      await this.show(asked);
    } catch (error) {
      this.fail(asked, error);
    }
  }

  /** Draws the comparison for the target in view, unless either is another one by the time it is drawn. */
  private async show(asked: Asked): Promise<void> {
    const { comparison, target } = asked;
    if (!comparison) return;
    const drawn = await comparison.draw(target);
    if (this.asked !== asked || asked.comparison !== comparison || asked.target !== target) return;
    asked.view = message(asked, comparison.comparedWith, { state: "compared", diff: comparison.diff, target, drawn });
    asked.shown = comparison;
    this.parts.publish(asked.view);
    // Another target of the last comparison that worked: that a newer one failed is still so.
    if (asked.since) this.parts.publish(asked.since);
  }

  /** Told at once when another branch is checked out: a comparison takes a while, and can fail. */
  private startsAt(asked: Asked, start: BranchStart | undefined): BranchStart | undefined {
    if (!start || this.asked !== asked) return start;
    const hasSwitched = asked.start !== undefined && asked.start.current !== start.current;
    asked.start = start;
    if (hasSwitched) this.say(asked, { state: "comparing" });
    return start;
  }

  private say(asked: Asked, state: Exclude<ChangesState, { state: "compared" }>): void {
    if (this.asked !== asked) return;
    asked.since = message(asked, comparedWith(asked.used, asked.start), state);
    this.parts.publish(asked.since);
  }

  private fail(asked: Asked, error: unknown): void {
    this.say(asked, { state: "failed", message: error instanceof Error ? error.message : String(error) });
  }
}

const message = ({ bundleRoot }: Asked, compared: ComparedWith, state: ChangesState): ChangesMessage => ({
  type: "bundleChanges",
  bundleRoot,
  bundleName: path.basename(bundleRoot),
  comparedWith: compared,
  ...state,
});

/**
 * What a remembered pick comes to on the branch checked out now. On the picked branch itself, it is
 * where that one started, as without a pick, or the last commit when there is no record of that. The
 * same when the pick is the branch this one was made from.
 */
export function questionFor(branch: PickedBranch, isOnPicked: boolean, start: BranchStart | undefined): Question {
  if (isOnPicked) return { choice: start?.ref === undefined ? "lastCommit" : "start" };
  return branch.ref === start?.ref ? { choice: "start" } : { choice: "branch", branch };
}

export function comparedWith(question: Question, start: BranchStart | undefined): ComparedWith {
  const picked = question.choice === "branch" ? question.branch : undefined;
  const others = (start?.others ?? []).filter(({ ref }) => ref !== picked?.ref).map(({ name }) => name);
  const offers = { ...(start?.current !== undefined ? { current: start.current } : {}), ...(start?.branch !== undefined ? { startBranch: start.branch } : {}), ...(others.length > 0 ? { others } : {}) };
  // On a branch made from no other, what isn't committed yet is the difference.
  // Asked again after each commit and switch, so a branch made later is compared with a branch.
  if (question.choice === "lastCommit" || (question.choice === "start" && start?.isLastCommit)) return { choice: "lastCommit", ...offers };
  if (picked) {
    // `trunk` is the name of the branch checked out: its copy on the server needs its own.
    const name = start?.current !== undefined && picked.name === start.current ? picked.ref.replace(/^refs\/remotes\//, "") : picked.name;
    return { choice: "branch", branch: name, leftIt: start?.leftIt === true && start.ref === picked.ref, ...offers };
  }
  return { choice: "start", ...(start?.branch !== undefined ? { branch: start.branch } : {}), leftIt: start?.leftIt === true, ...offers };
}

type Reason = Extract<BundleDiff, { status: "cannotCompare" }>["reason"];

/** Git is asked for a picked branch by its full name; people know it by the short one. */
function withPickedName(reason: Reason, question: Question): Reason {
  return question.choice === "branch" && "branch" in reason && reason.branch === question.branch.ref ? { ...reason, branch: question.branch.name } : reason;
}

/** Every file a comparison names, from the bundle folder. */
function filesOf(diff: ComparedDiff): Set<string> {
  const files = new Set<string>();
  const add = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(add);
    else if (typeof value === "object" && value !== null) {
      const fields = value as Record<string, unknown>;
      if (typeof fields.file === "string") files.add(fields.file);
      Object.values(fields).forEach(add);
    }
  };
  add([diff.changes, diff.settings, diff.wires, diff.preview, diff.files, diff.notAnalyzed]);
  for (const entry of diff.notAnalyzed) if (entry.code === "pythonCode") entry.changedFiles.forEach((file) => files.add(file));
  return files;
}
