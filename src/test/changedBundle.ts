import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildBundleOverview } from "../bundle/bundleOverview.js";
import type { ChangedFile } from "../bundle/diff/bundleDiff.js";
import { compareVersions } from "../bundle/diff/compareVersions.js";
import { drawChanges } from "../bundle/diff/drawChanges.js";
import { withHiddenValues } from "../bundle/diff/hiddenValues.js";
import { VariableFiller } from "../bundle/diff/resolvedResources.js";
import { WrittenBundle } from "../bundle/diff/writtenBundle.js";
import type { ComparedDiff } from "../shared/changesMessages.js";
import { placeChanges, scopeOf } from "../webview/lib/bundleChanges.js";
import { mergeGraphs, mergeOverviews } from "../webview/lib/changedDrawing.js";
import { signedOutConfig } from "./signedOutCli.js";

function version(name: "old" | "new", text: string) {
  const written = new WrittenBundle(name, [{ file: "databricks.yml", text }], (value, target) => String(new VariableFiller(config, target).text(value)));
  const config = withHiddenValues(signedOutConfig([text]), written);
  return { config, written, warnings: [] };
}

/** Two versions of a `databricks.yml` as the Bundle Changes tab gets them, for one target or the structural preview. */
export async function changedBundle(old: string, now: string, { target = null, code = {}, changedFiles = [] }: { target?: string | null; code?: Record<string, string>; changedFiles?: ChangedFile[] } = {}) {
  const versions = { old: version("old", old), new: version("new", now) };
  const diff: ComparedDiff = { schemaVersion: 1, status: "compared", base: { branch: "origin/main", commit: "c" }, ...compareVersions({ ...versions, cliVersion: "v1.33.0", changedFiles }) };
  const root = await mkdtemp(path.join(os.tmpdir(), "bundle-inspector-changed-"));
  try {
    for (const [file, text] of Object.entries({ "databricks.yml": now, ...code })) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    const drawn = await drawChanges({ versions, cliVersion: "v1.33.0" }, root, target ?? undefined);
    const overviews = { now: buildBundleOverview(drawn.now.graph), settings: { now: buildBundleOverview(drawn.settingsOnly.now), old: buildBundleOverview(drawn.settingsOnly.old) } };
    const boxes = new Set(Object.values({ ...overviews.settings, today: overviews.now }).flatMap(({ groups }) => groups.flatMap(({ items }) => items.map(({ id }) => id))));
    const place = (which: string | null) => placeChanges(scopeOf(diff, which), (id) => boxes.has(id), drawn.now.config);
    const changes = place(target);
    return { diff, drawn, place, changes, overview: mergeOverviews(overviews.now, overviews.settings, changes), graph: mergeGraphs(drawn.now.graph, drawn.settingsOnly) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
