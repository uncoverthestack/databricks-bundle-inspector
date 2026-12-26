import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BundleGraph, ParsedBundleConfig } from "../graph/bundleGraph.js";
import { checkedGraphOf } from "../inspectBundle.js";
import { commitFolder, type Compared } from "./compareWithGit.js";
import { versionToDraw } from "./drawnVersion.js";
import { repositoryRoot } from "./gitVersions.js";
import { SecretNames, secretTexts } from "./secretNames.js";

/** What a view draws for one target, or for the structural preview. No secret's value is in it. */
export interface DrawnChanges {
  /** The bundle as it is now, with what its files say, as the inspector draws it. For what another branch has, now is that branch. */
  now: { config: ParsedBundleConfig; graph: BundleGraph };
  /**
   * Both versions drawn from their settings alone. The old version's code isn't on disk, so a line
   * that comes from code can't be compared: only these two say whether a line is new or gone.
   */
  settingsOnly: { now: BundleGraph; old: BundleGraph };
  old: ParsedBundleConfig;
}

/** The same data with one folder's name in place of another's, in every text and key. */
function moved<T>(value: T, rename: (text: string) => string): T {
  if (typeof value === "string") return rename(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => moved(item, rename)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [rename(key), moved(item as unknown, rename)])) as T;
}

/** The graph of a commit, from our copy of it, with every file named where it would be in the user's own folder. */
async function graphOfCommit(bundleRoot: string, commit: string, temp: string, graphIn: (folder: string) => Promise<BundleGraph>): Promise<BundleGraph> {
  const copy = await commitFolder(bundleRoot, commit, temp, true);
  // The bundle's own folder first: it can be opened through a link, and then the repository isn't above it.
  const folders = [[copy.bundleRoot, bundleRoot], [copy.root, path.normalize(await repositoryRoot(bundleRoot))]] as const;
  const posix = (folder: string) => folder.split(path.sep).join("/");
  const names = folders.flatMap(([from, to]) => [[from, to], [posix(from), posix(to)]] as const);
  // A function, as a `$` in a folder's name would mean something in a text.
  return moved(await graphIn(copy.bundleRoot), (text) => names.reduce((renamed, [from, to]) => renamed.replaceAll(from, () => to), text));
}

export async function drawChanges({ versions, cliVersion, newCommit }: Required<Pick<Compared, "versions">> & Pick<Compared, "cliVersion" | "newCommit">, bundleRoot: string, target: string | undefined): Promise<DrawnChanges> {
  const graphOf = (data: ParsedBundleConfig, folder: string) => checkedGraphOf({ ok: true, data, ...(cliVersion !== undefined ? { cliVersion } : {}) }, folder, target);
  const temp = await mkdtemp(path.join(os.tmpdir(), "databricks-bundle-inspector-draw-"));
  try {
    // An empty folder rather than none: without a folder the graph leaves out most of a job's lines.
    // Far enough down that `../` in a path finds nothing either.
    const empty = path.join(temp, ...Array.from({ length: 12 }, () => "_"));
    await mkdir(empty, { recursive: true });
    const secrets = new SecretNames(secretTexts(versions));
    const [now, old] = [versionToDraw(versions.new, target, secrets), versionToDraw(versions.old, target, secrets)];
    const [graph, nowGraph, oldGraph] = await Promise.all([
      newCommit === undefined ? graphOf(now, bundleRoot) : graphOfCommit(bundleRoot, newCommit, temp, (folder) => graphOf(now, folder)),
      graphOf(now, empty),
      graphOf(old, empty),
    ]);
    return { now: { config: now, graph }, settingsOnly: { now: nowGraph, old: oldGraph }, old };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
