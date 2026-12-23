import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BundleGraph, ParsedBundleConfig } from "../graph/bundleGraph.js";
import { checkedGraphOf } from "../inspectBundle.js";
import type { Compared } from "./compareWithGit.js";
import { versionToDraw } from "./drawnVersion.js";
import { SecretNames, secretTexts } from "./secretNames.js";

/** What a view draws for one target, or for the structural preview. No secret's value is in it. */
export interface DrawnChanges {
  /** The bundle as it is now, with what its files say, as the inspector draws it. */
  now: { config: ParsedBundleConfig; graph: BundleGraph };
  /**
   * Both versions drawn from their settings alone. The old version's code isn't on disk, so a line
   * that comes from code can't be compared: only these two say whether a line is new or gone.
   */
  settingsOnly: { now: BundleGraph; old: BundleGraph };
  old: ParsedBundleConfig;
}

export async function drawChanges({ versions, cliVersion }: Required<Pick<Compared, "versions">> & Pick<Compared, "cliVersion">, bundleRoot: string, target: string | undefined): Promise<DrawnChanges> {
  const graphOf = (data: ParsedBundleConfig, folder: string) => checkedGraphOf({ ok: true, data, ...(cliVersion !== undefined ? { cliVersion } : {}) }, folder, target);
  const temp = await mkdtemp(path.join(os.tmpdir(), "databricks-bundle-inspector-draw-"));
  try {
    // An empty folder rather than none: without a folder the graph leaves out most of a job's lines.
    // Far enough down that `../` in a path finds nothing either.
    const empty = path.join(temp, ...Array.from({ length: 12 }, () => "_"));
    await mkdir(empty, { recursive: true });
    const secrets = new SecretNames(secretTexts(versions));
    const [now, old] = [versionToDraw(versions.new, target, secrets), versionToDraw(versions.old, target, secrets)];
    const [graph, nowGraph, oldGraph] = await Promise.all([graphOf(now, bundleRoot), graphOf(now, empty), graphOf(old, empty)]);
    return { now: { config: now, graph }, settingsOnly: { now: nowGraph, old: oldGraph }, old };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
