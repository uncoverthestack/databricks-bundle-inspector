import path from "node:path";
import { parseBundleYaml } from "../bundleYaml.js";
import { own } from "../ownKeys.js";
import { bundleSyncPathFolders, bundleSyncRules, createSyncExclusion, inspectBundleSyncPaths, syncsFromBundleRoot, type SyncExclusion } from "../syncRules.js";
import type { NotUploaded } from "./fileChanges.js";
import { isRecord, type BundleVersion } from "./resolvedResources.js";

const RULES = { gitignore: "gitignore", sync_exclude: "syncExclude", sync_paths: "syncPaths", symlink: "link", always: "never" } as const satisfies Record<SyncExclusion["rule"], string>;

/**
 * Which files a deploy to a target leaves out, by the inspector's own upload rules and the bundle on
 * disk. Says nothing where those rules can't tell, as when `sync.paths` leads out of the bundle folder.
 */
export function uploadRules(bundleRoot: string, { config, written }: BundleVersion): (target: string | undefined) => NotUploaded {
  const documents = written.files.map(({ file, text }) => ({ file: path.join(bundleRoot, ...file.split("/")), doc: read(text) }));
  return (target) => {
    // The lists of a target come after the bundle's own.
    const inTarget = documents.flatMap(({ file, doc }) => {
      const settings = target !== undefined && isRecord(doc) && isRecord(doc.targets) ? own(doc.targets, target) : undefined;
      return isRecord(settings) ? [{ file, doc: settings }] : [];
    });
    const { targets: _targets, ...bundle } = config;
    const { sync } = bundleSyncRules(bundleRoot, bundle, [...documents, ...inTarget]);
    const folders = bundleSyncPathFolders(bundleRoot, config, documents, target ?? null);
    if (inspectBundleSyncPaths(bundleRoot, config, documents, target ?? null) || (folders === undefined && !syncsFromBundleRoot(bundleRoot, sync))) return () => undefined;
    const exclusionOf = createSyncExclusion(bundleRoot, sync, undefined, folders ? { syncPathFolders: folders } : {});
    return (file) => {
      const exclusion = file.startsWith("../") ? undefined : exclusionOf(path.join(bundleRoot, ...file.split("/")));
      return exclusion && RULES[exclusion.rule];
    };
  };
}

function read(text: string): unknown {
  try {
    return parseBundleYaml(text);
  } catch {
    return undefined;
  }
}
