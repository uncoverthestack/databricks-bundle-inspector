import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ChangedFile } from "../bundle/diff/bundleDiff.js";
import { compareVersions, type VersionsToCompare } from "../bundle/diff/compareVersions.js";
import { drawChanges } from "../bundle/diff/drawChanges.js";
import { withHiddenValues } from "../bundle/diff/hiddenValues.js";
import { VariableFiller } from "../bundle/diff/resolvedResources.js";
import { WrittenBundle } from "../bundle/diff/writtenBundle.js";
import type { ComparedDiff } from "../shared/changesMessages.js";
import { placeOnDrawing } from "../webview/lib/changesView.js";
import { signedOutConfig } from "./signedOutCli.js";

/** The text of `databricks.yml`, or each YAML file with its text, `databricks.yml` first. */
type BundleText = string | Record<string, string>;
const filesOf = (text: BundleText): Record<string, string> => (typeof text === "string" ? { "databricks.yml": text } : text);

function version(name: "old" | "new", files: Record<string, string>) {
  const written = new WrittenBundle(name, Object.entries(files).map(([file, text]) => ({ file, text })), (value, target) => String(new VariableFiller(config, target).text(value)));
  const config = withHiddenValues(signedOutConfig(Object.values(files)), written);
  return { config, written, warnings: [] };
}

/** Two versions of a bundle as the Bundle Changes tab gets them, for one target or the structural preview. */
export async function changedBundle(old: BundleText, now: BundleText, { target = null, code = {}, changedFiles = [], notUploaded }: { target?: string | null; code?: Record<string, string>; changedFiles?: ChangedFile[]; notUploaded?: VersionsToCompare["notUploaded"] } = {}) {
  const versions = { old: version("old", filesOf(old)), new: version("new", filesOf(now)) };
  const diff: ComparedDiff = { schemaVersion: 1, status: "compared", base: { branch: "origin/main", commit: "c" }, ...compareVersions({ ...versions, cliVersion: "v1.33.0", changedFiles, ...(notUploaded ? { notUploaded } : {}) }) };
  const root = await mkdtemp(path.join(os.tmpdir(), "bundle-inspector-changed-"));
  try {
    for (const [file, text] of Object.entries({ ...filesOf(now), ...code })) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    const drawn = await drawChanges({ versions, cliVersion: "v1.33.0" }, root, target ?? undefined);
    const { all, settings, more, changed, merged } = placeOnDrawing({ diff, target, drawn });
    return { diff, drawn, changes: all, settings, more, overview: changed, graph: merged };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
