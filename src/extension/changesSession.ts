/**
 * What the Bundle Changes tab shows (#1145): which bundle, compared with what, for which target,
 * and the comparison behind it. The tab, Git and the CLI are handed in, and nothing here needs
 * VS Code, so what is shown after a save, a switch or a failure is unit tested.
 */
import type { BundleDiff, DiffLocation } from "../bundle/diff/bundleDiff.js";
import type { Compared, CompareOptions } from "../bundle/diff/compareWithGit.js";
import type { DrawnChanges } from "../bundle/diff/drawChanges.js";
import { isTag, type Ahead, type BranchStart, type OnPicked, type PickedBranch } from "../bundle/diff/gitVersions.js";
import { changesMarkdown } from "../bundle/diff/words/changesMarkdown.js";
import { outdatedWords } from "../bundle/diff/words/compareWords.js";
import type { ChangesMessage, ChangesState, ComparedDiff, ComparedWith } from "../shared/changesMessages.js";
import { checkedOut } from "../shared/comparedWith.js";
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
  /** Whether the picked branch is the one checked out, and what was before. */
  onPickedBranch(bundleRoot: string, branch: PickedBranch): Promise<OnPicked | undefined>;
  /** What the picked branch has and this one doesn't. */
  aheadOn(bundleRoot: string, branch: PickedBranch): Promise<Ahead | undefined>;
  cliPath(): string | undefined;
  publish(message: ChangesMessage): void;
}

/** One comparison that worked. Another target of it is drawn when it is asked for, and kept. */
interface Comparison {
  diff: ComparedDiff;
  comparedWith: ComparedWith;
  oldCommit: string;
  /** The commit the new version is from, when it isn't the files on disk. */
  newCommit: string | undefined;
  cliVersion: string | undefined;
  draw(target: string | null): Promise<DrawnChanges>;
}

/** One bundle compared with one thing. Something else to compare with is a new one, so an answer that comes late has nowhere to go. */
interface Asked {
  readonly bundleRoot: string;
  /** This shows what is ahead on the picked branch. These are the user's own changes, to go back to. */
  readonly own?: Asked;
  /** What was last compared to show that: until it is something else, the answer stays the same. */
  comparedAhead?: string;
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
  failedAt?: { location: DiffLocation; oldCommit: string | undefined; newCommit: string | undefined };
  isRunning: boolean;
  runAgain: boolean;
}

export class ChangesSession {
  private asked: Asked | undefined;

  constructor(private readonly parts: ChangesSessionParts) {}

  get bundleRoot(): string | undefined {
    return this.asked?.bundleRoot;
  }

  /** The tab shows what is ahead on another branch. */
  get showsAhead(): boolean {
    return this.asked?.own !== undefined;
  }

  /** The commit the files in view are from, when they aren't the ones on disk. */
  get commitInView(): string | undefined {
    return this.asked?.shown?.newCommit;
  }

  /** Shows a bundle's own changes. The one on show already keeps what it is compared with, and its target. */
  open(bundleRoot: string): Promise<void> {
    if (this.asked?.bundleRoot === bundleRoot) return this.asked.own ? this.showOwn() : this.compareAgain();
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

  /** Shows what the picked branch has and this one doesn't, until the user goes back, picks something else or switches. */
  showAhead(): Promise<void> {
    const { asked } = this;
    if (!asked || asked.own || asked.used.choice !== "branch") return Promise.resolve();
    const { bundleRoot, used, target, start } = asked;
    return this.ask({ bundleRoot, question: used, isRemembered: false, target, ...(start ? { start } : {}), own: asked });
  }

  /** Back to the user's own changes, as they were left. What came since is compared again. */
  showOwn(): Promise<void> {
    const own = this.asked?.own;
    if (!own) return Promise.resolve();
    this.asked = own;
    this.replay();
    return this.compareAgain();
  }

  /** A branch the tab was offered, by its name there. */
  offered(name: string): PickedBranch | undefined {
    return this.asked?.start?.others.find((branch) => branch.name === name);
  }

  /**
   * After a save, a commit or a switch. One at a time: changes that come meanwhile share the next one.
   * What is ahead on another branch isn't in the files on disk, so a save changes nothing there:
   * `anyway` compares it again too, when the user asks for it or the CLI is another one.
   */
  async compareAgain(anyway = false): Promise<void> {
    const { asked } = this;
    if (!asked) return;
    if (anyway) delete asked.comparedAhead;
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

  /** The version a line is in, when the tab was given that line: it can open no other file through here. Without a commit, it is on disk. */
  placeOf(location: DiffLocation): { bundleRoot: string; file: string; commit: string | undefined } | undefined {
    const { asked } = this;
    if (!asked) return undefined;
    const { comparison, failedAt, bundleRoot } = asked;
    const { file, version } = location;
    const place = ({ oldCommit, newCommit }: { oldCommit: string | undefined; newCommit: string | undefined }) =>
      version === "new" || oldCommit !== undefined ? { bundleRoot, file, commit: version === "old" ? oldCommit : newCommit } : undefined;
    if (failedAt && failedAt.location.file === file && failedAt.location.version === version) return place(failedAt);
    return comparison && filesOf(comparison.diff).has(file) ? place(comparison) : undefined;
  }

  /** The same for both versions of a file. */
  diffOf(file: string): { bundleRoot: string; file: string; oldCommit: string; newCommit: string | undefined } | undefined {
    const { comparison, bundleRoot } = this.asked ?? {};
    return bundleRoot !== undefined && comparison && filesOf(comparison.diff).has(file) ? { bundleRoot, file, oldCommit: comparison.oldCommit, newCommit: comparison.newCommit } : undefined;
  }

  /** The branch the new version is from, when it isn't the files on disk. */
  get branchInView(): string | undefined {
    const { asked } = this;
    return asked?.own ? withOf(asked).branch : undefined;
  }

  /** The report on the bundle, from the comparison the tab shows. Nothing when it shows none. */
  async report(version: string): Promise<string | undefined> {
    const { shown, since, bundleRoot } = this.asked ?? {};
    if (!shown || bundleRoot === undefined) return undefined;
    const outdated = since && outdatedWords(since);
    const { now, old } = await shown.draw(null);
    const name: unknown = now.config.bundle?.name;
    const { choice, branch, showsAhead } = shown.comparedWith;
    const on = checkedOut(shown.comparedWith);
    // A commit has no name of its own, only its number, which the report has already.
    const other = showsAhead ? (on?.kind === "commit" ? undefined : on?.name) : choice === "lastCommit" ? undefined : branch;
    return changesMarkdown({
      version,
      ...(shown.cliVersion !== undefined ? { databricksCli: shown.cliVersion } : {}),
      bundles: [{
        ...(typeof name === "string" && name !== "" ? { path: ".", name } : { path: path.basename(bundleRoot) }),
        diff: shown.diff,
        ...(other !== undefined ? { comparedWith: other } : {}),
        ...(showsAhead && branch !== undefined ? { onBranch: branch } : {}),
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
    if (asked.own) return this.compareAhead(asked);
    const { bundleRoot } = asked;
    this.say(asked, { state: "comparing" });
    try {
      // Without Git, the comparison says what is wrong.
      const starting = this.parts.branchStart(bundleRoot).catch(() => undefined);
      if (asked.question.choice === "branch") {
        const { branch } = asked.question;
        const [onPicked, start] = await Promise.all([this.parts.onPickedBranch(bundleRoot, branch).catch(() => undefined), starting]);
        this.startsAt(asked, start, questionFor(branch, onPicked, start));
      }
      if (this.asked !== asked) return;
      const question = asked.used;
      const cliPath = this.parts.cliPath();
      const [compared, ahead] = await Promise.all([
        this.parts.compare({
          bundleRoot,
          ...(question.choice === "branch" ? { branch: question.branch.ref } : question.choice === "lastCommit" ? { commit: "HEAD" } : {}),
          ...(cliPath !== undefined ? { cliPath } : {}),
        }),
        question.choice === "branch" ? this.parts.aheadOn(bundleRoot, question.branch).catch(() => undefined) : undefined,
        starting.then((start) => this.startsAt(asked, start, question)),
      ]);
      // Something else was asked meanwhile, or the tab is closed: nothing to draw.
      if (this.asked !== asked) return;
      const { diff } = compared;
      // Not the branch the user came from, in its place.
      const isAsked = refOf(question) === refOf(asked.question);
      if (diff.status === "cannotCompare" && diff.reason.code === "noBranch" && asked.isRemembered && question.choice === "branch" && isAsked) {
        this.parts.pickBranch(bundleRoot, undefined);
        asked.question = asked.used = { choice: "start" };
        asked.isRemembered = false;
        asked.runAgain = true;
        return;
      }
      if (diff.status === "compared" && question.choice === "branch" && isAsked) asked.isRemembered = false;
      await this.use(asked, compared, ahead?.commits);
    } catch (error) {
      this.fail(asked, error);
    }
  }

  /**
   * What the picked branch has and this one doesn't, both from Git. It ends by itself once there is
   * nothing left to show, as after a merge, and when another branch is checked out: the tab then
   * follows the user's own changes again.
   */
  private async compareAhead(asked: Asked): Promise<void> {
    const { bundleRoot, question } = asked;
    if (question.choice !== "branch") return this.showOwn();
    if (!asked.view && !asked.since) this.say(asked, { state: "comparing" });
    try {
      const [start, ahead] = await Promise.all([this.parts.branchStart(bundleRoot), this.parts.aheadOn(bundleRoot, question.branch)]);
      if (this.asked !== asked) return;
      if (!ahead || isElsewhere(start, asked.start)) return await this.showOwn();
      if (start) asked.start = start;
      const cliPath = this.parts.cliPath();
      const comparing = [ahead.from, ahead.to, cliPath].join("\n");
      if (asked.comparedAhead === comparing) return;
      asked.comparedAhead = comparing;
      this.say(asked, { state: "comparing" });
      const compared = await this.parts.compare({ bundleRoot, commit: ahead.from, newCommit: ahead.to, ...(cliPath !== undefined ? { cliPath } : {}) });
      if (this.asked === asked) await this.use(asked, compared);
    } catch (error) {
      this.fail(asked, error);
    }
  }

  /** Shows what came out, or why there is nothing. */
  private async use(asked: Asked, compared: Compared, commitsAhead?: number): Promise<void> {
    const { diff, versions, oldCommit, newCommit } = compared;
    if (diff.status === "cannotCompare" || !versions || oldCommit === undefined) {
      if (diff.status === "compared") throw new Error("The comparison came back without its two versions.");
      const reason = withPickedName(diff.reason, asked.used);
      if ("location" in reason && reason.location) asked.failedAt = { location: reason.location, oldCommit, newCommit };
      this.say(asked, { state: "cannotCompare", reason });
      return;
    }
    const drawings = new Map<string | null, Promise<DrawnChanges>>();
    asked.comparison = {
      diff,
      comparedWith: { ...withOf(asked), ...(commitsAhead !== undefined ? { commitsAhead } : {}) },
      oldCommit,
      newCommit,
      cliVersion: compared.cliVersion,
      draw: (target) => {
        const kept = drawings.get(target);
        if (kept) return kept;
        const drawn = this.parts.draw({ ...compared, versions }, asked.bundleRoot, target ?? undefined);
        drawings.set(target, drawn);
        // One that failed can be asked for again.
        drawn.catch(() => drawings.delete(target));
        return drawn;
      },
    };
    // The target in view may be gone from the bundle since.
    if (asked.target !== null && !diff.targets.includes(asked.target)) asked.target = null;
    delete asked.since;
    delete asked.failedAt;
    await this.show(asked);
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

  /** Told at once when another branch is checked out, or that makes it another comparison: one takes a while, and can fail. */
  private startsAt(asked: Asked, start: BranchStart | undefined, question: Question): void {
    if (this.asked !== asked) return;
    const hasSwitched = start !== undefined && asked.start !== undefined && isElsewhere(start, asked.start);
    const isOther = refOf(question) !== refOf(asked.used);
    if (start) asked.start = start;
    asked.used = question;
    if (hasSwitched || isOther) this.say(asked, { state: "comparing" });
  }

  private say(asked: Asked, state: Exclude<ChangesState, { state: "compared" }>): void {
    if (this.asked !== asked) return;
    asked.since = message(asked, withOf(asked), state);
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

/** Another branch, tag or commit is checked out. A commit made on a branch is no switch. */
const isElsewhere = (now: BranchStart | undefined, before: BranchStart | undefined) => now?.current !== before?.current || now?.detached?.name !== before?.detached?.name;

const refOf = (question: Question) => (question.choice === "branch" ? question.branch.ref : question.choice);
const withOf = ({ own, used, start }: Asked): ComparedWith => ({ ...comparedWith(used, start), ...(own ? { showsAhead: true } : {}) });

/**
 * What a remembered pick comes to on the branch checked out now. On the picked branch itself, the two
 * trade places: it is compared with the branch the user came from. When there is no such branch, it is
 * where the picked one started, as without a pick, or the last commit when there is no record of that.
 * A branch that is the one this one was made from needs no pick.
 */
export function questionFor(branch: PickedBranch, onPicked: OnPicked | undefined, start: BranchStart | undefined): Question {
  if (!onPicked) return branch.ref === start?.ref ? { choice: "start" } : { choice: "branch", branch };
  const { cameFrom } = onPicked;
  // By its name: the start is that branch's copy on the server, where there is one.
  if (cameFrom && !(start?.leftIt && start.branch === cameFrom.name)) return { choice: "branch", branch: { name: cameFrom.name, ref: cameFrom.ref } };
  return { choice: start?.ref === undefined ? "lastCommit" : "start" };
}

export function comparedWith(question: Question, start: BranchStart | undefined): ComparedWith {
  const picked = question.choice === "branch" ? question.branch : undefined;
  const isTagged = picked !== undefined && isTag(picked.ref);
  // By its name too: a branch and its copy on the server are one entry there. A tag of that name is another thing.
  const others = (start?.others ?? []).filter(({ name, ref }) => ref !== picked?.ref && (isTagged || name !== picked?.name)).map(({ name }) => name);
  const offers = { ...(start?.current !== undefined ? { current: start.current } : {}), ...(start?.detached ? { detached: start.detached } : {}), ...(start?.branch !== undefined ? { startBranch: start.branch } : {}), ...(others.length > 0 ? { others } : {}) };
  // On a branch made from no other, what isn't committed yet is the difference.
  // Asked again after each commit and switch, so a branch made later is compared with a branch.
  if (question.choice === "lastCommit" || (question.choice === "start" && start?.isLastCommit)) return { choice: "lastCommit", ...offers };
  if (isTagged) {
    // Where only words can tell it from a branch of the same name, it is `tags/trunk`, as Git takes it too.
    const isShared = [start?.current, start?.branch, ...others].includes(picked.name);
    return { choice: "branch", branch: isShared ? `tags/${picked.name}` : picked.name, isTag: true, leftIt: false, ...offers };
  }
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
