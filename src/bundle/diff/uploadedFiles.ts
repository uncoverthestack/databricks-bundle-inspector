import path from "node:path";
import { parseBundleYaml } from "../bundleYaml.js";
import { own } from "../ownKeys.js";
import { bundleSyncPathFolders, bundleSyncRules, createSyncExclusion, inspectBundleSyncPaths, isInside, syncExcludeBeside, syncPathsOutside, syncsFromBundleRoot, type SyncExclusion } from "../syncRules.js";
import type { SourceDocument } from "../workspacePaths.js";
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
    const { sync, limitation } = syncOf(bundleRoot, config, documents, target);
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
  if (!mayHavePaths(written)) return () => true;
  return (target) => {
    documents ??= documentsOf(root, written);
    return inspectBundleSyncPaths(root, config, documents, target ?? null) === undefined;
  };
}

/** Stands for the bundle folder where only names matter, far enough down that no `../` reaches the top. */
const SOME_FOLDER = path.resolve("/", ...Array.from({ length: 12 }, () => "_"));

/** Whether a deploy to one of these targets also uploads a file from beside the bundle folder: `sync.paths` can name a folder there, and `sync.exclude` files in it. */
export function uploadsFromBeside({ config, written }: BundleVersion, targets: readonly (string | undefined)[]): (file: string) => boolean {
  if (!mayHavePaths(written)) return () => false;
  const documents = documentsOf(SOME_FOLDER, written);
  const uploads = targets.map((target) => {
    const places = syncPathsOutside(SOME_FOLDER, config, documents, target ?? null);
    const isExcluded = syncExcludeBeside(SOME_FOLDER, places, syncOf(SOME_FOLDER, config, documents, target).sync.exclude ?? []);
    return (at: string) => places.some((place) => at === place || isInside(at, place)) && !isExcluded(at);
  });
  return (file) => {
    const at = path.resolve(SOME_FOLDER, file);
    return uploads.some((isUploaded) => isUploaded(at));
  };
}

/** The lists of `sync` for one target, by its bundle files. */
function syncOf(bundleRoot: string, { targets: _targets, ...bundle }: BundleVersion["config"], documents: readonly SourceDocument[], target: string | undefined): ReturnType<typeof bundleSyncRules> {
  // The lists of a target come after the bundle's own.
  const inTarget = documents.flatMap(({ file, doc }) => {
    const settings = target !== undefined && isRecord(doc) && isRecord(doc.targets) ? own(doc.targets, target) : undefined;
    return isRecord(settings) ? [{ file, doc: settings }] : [];
  });
  return bundleSyncRules(bundleRoot, bundle, [...documents, ...inTarget]);
}

/** Most bundles have no `sync.paths`: their files needn't be read again for it. */
const mayHavePaths = (written: BundleVersion["written"]) => written.files.some(({ text }) => /\bpaths\b/.test(text));

const documentsOf = (bundleRoot: string, written: BundleVersion["written"]) => written.files.map(({ file, text }) => ({ file: path.join(bundleRoot, ...file.split("/")), doc: read(text) }));

function read(text: string): unknown {
  try {
    return parseBundleYaml(text);
  } catch {
    return undefined;
  }
}
