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
  const documents = documentsOf(bundleRoot, written);
  return (target) => {
    // The lists of a target come after the bundle's own.
    const inTarget = documents.flatMap(({ file, doc }) => {
      const settings = target !== undefined && isRecord(doc) && isRecord(doc.targets) ? own(doc.targets, target) : undefined;
      return isRecord(settings) ? [{ file, doc: settings }] : [];
    });
    const { targets: _targets, ...bundle } = config;
    const { sync, limitation } = bundleSyncRules(bundleRoot, bundle, [...documents, ...inTarget]);
    const folders = bundleSyncPathFolders(bundleRoot, config, documents, target ?? null);
    if (limitation || inspectBundleSyncPaths(bundleRoot, config, documents, target ?? null) || (folders === undefined && !syncsFromBundleRoot(bundleRoot, sync))) return () => undefined;
    const exclusionOf = createSyncExclusion(bundleRoot, sync, undefined, folders ? { syncPathFolders: folders } : {});
    return (file) => {
      const exclusion = file.startsWith("../") ? undefined : exclusionOf(path.join(bundleRoot, ...file.split("/")));
      return exclusion && RULES[exclusion.rule];
    };
  };
}

/**
 * Whether the CLI counts the files it uploads on their own, such as a cluster's wheel, from the bundle
 * folder. When `sync.paths` leads to a folder beside the bundle, it counts them from the one above both.
 */
export function libraryFolder({ config, written }: BundleVersion): (target: string | undefined) => boolean {
  // Only its name matters here: nothing is read from it.
  const root = path.resolve("bundle");
  let documents: { file: string; doc: unknown }[] | undefined;
  if (!written.files.some(({ text }) => /\bpaths\b/.test(text))) return () => true;
  return (target) => {
    documents ??= documentsOf(root, written);
    return inspectBundleSyncPaths(root, config, documents, target ?? null) === undefined;
  };
}

const documentsOf = (bundleRoot: string, written: BundleVersion["written"]) => written.files.map(({ file, text }) => ({ file: path.join(bundleRoot, ...file.split("/")), doc: read(text) }));

function read(text: string): unknown {
  try {
    return parseBundleYaml(text);
  } catch {
    return undefined;
  }
}
