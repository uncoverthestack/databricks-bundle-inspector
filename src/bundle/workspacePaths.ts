import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { CLI_NOTEBOOK_EXTENSIONS } from "./notebookFiles.js";
import { isLocalDependency, localLibrary, requirementsFile, withoutWheelExtras } from "./localLibraries.js";
import { BUNDLE_PROBE_TARGET } from "./validateBundle.js";
import { own } from "./ownKeys.js";
import { uploadRoot } from "./syncRules.js";
import { expandWildcard } from "./resources/pipeline.js";
import { isRemotePath } from "./fileStatus.js";
import { splitVariableReference, valueAtPath } from "./targetResolution.js";

/**
 * When the Databricks CLI fully resolves a real target, it rewrites local paths to where
 * `bundle deploy` uploads them: `./src/load.py` becomes
 * `/Workspace/Users/<user>/.bundle/<bundle>/<target>/files/src/load` (a notebook loses its
 * extension). The inspector reads files from disk, so it maps those paths back.
 *
 * The part after `workspace.file_path` is relative to the sync root: the bundle folder, or
 * a parent of it when `sync.paths` reaches outside (CLI `sync_infer_root.go`). The output
 * doesn't say which, and neither its `sync.paths` nor `bundle.git.bundle_root_path` can
 * tell. So the sync root comes from an anchor: a path as written in the bundle's YAML,
 * resolved against the file it is written in (as the CLI does), compared with what the CLI
 * made of the same field. With no anchor, as when every path is written from
 * `${workspace.file_path}`, it is the folder `sync.paths` leads to ({@link uploadRoot}). If anchors
 * disagree, nothing is mapped and the paths stay as the CLI gave them.
 */

type PathKind = "notebook" | "file" | "directory" | "glob";

/** A path field the inspector reads, found by what it belongs to rather than by its text. */
interface PathSlot {
  /** `jobs.<key>.<task_key>[.for_each_task].<field>` or `pipelines.<key>.<index>.<field>`. */
  id: string;
  holder: Record<string, unknown>;
  key: string;
  kind: PathKind;
}

/** A task library's local file (`whl`, `jar` or `egg`) or a local environment dependency, found by its task or environment. */
interface LibrarySlot {
  /** `jobs.<key>.<task_key>[.for_each_task]`, or `jobs.<key>.environments:<environment_key>`. */
  task: string;
  holder: Record<string, unknown>;
  key: string;
}

const LIBRARY_KEYS = ["whl", "jar", "egg"];

/** A key as the CLI has it: in a file it can be written with a variable, such as `task_key: ${var.name}`. */
type KeyOf = (written: string) => string;
const asWritten: KeyOf = (key) => key;

/**
 * A for-each loop has one inner task, so it is found through its loop: a target that only changes
 * the inner task's path can leave its `task_key` out (#1379).
 */
const INNER_TASK = "for_each_task";

/** The library files of every task under one `resources` mapping, written or resolved. */
function librarySlotsIn(resources: unknown, keyOf: KeyOf = asWritten): LibrarySlot[] {
  const slots: LibrarySlot[] = [];
  const task = (prefix: string, value: unknown, isInner = false) => {
    const t = record(value);
    if (!t || (!isInner && typeof t.task_key !== "string")) return;
    const id = `${prefix}.${isInner ? INNER_TASK : keyOf(t.task_key as string)}`;
    if (Array.isArray(t.libraries)) {
      for (const library of t.libraries) {
        const holder = record(library);
        for (const key of LIBRARY_KEYS) {
          if (holder && typeof holder[key] === "string") slots.push({ task: id, holder, key });
        }
      }
    }
    task(id, record(t.for_each_task)?.task, true);
  };
  for (const [key, job] of Object.entries(record(record(resources)?.jobs) ?? {})) {
    const tasks = record(job)?.tasks;
    if (Array.isArray(tasks)) for (const t of tasks) task(`jobs.${key}`, t);
    // Local files in environment dependencies come from the bundle root too (#482).
    const environments = record(job)?.environments;
    if (!Array.isArray(environments)) continue;
    for (const environment of environments) {
      const env = record(environment);
      const dependencies = record(env?.spec)?.dependencies;
      if (!Array.isArray(dependencies) || typeof env?.environment_key !== "string") continue;
      dependencies.forEach((dependency, index) => {
        if (typeof dependency === "string" && isLocalDependency(dependency)) {
          slots.push({ task: `jobs.${key}.environments:${keyOf(env.environment_key as string)}`, holder: dependencies as unknown as Record<string, unknown>, key: String(index) });
        }
      });
    }
  }
  return slots;
}

/** A YAML file of the bundle, as written. */
export interface SourceDocument {
  file: string;
  doc: unknown;
}

const GLOB_TAIL = /\/\*\*?(?:\/.*)?$|\/\*[^/]*$/;

/**
 * `workspace.file_path` with `workspace.sync_mode: immutable` (#344). Deploy uploads one
 * snapshot whose folder is only known then, so validate leaves this reference in every
 * rewritten path. What follows `/files/` is relative to the sync root, as in normal mode.
 */
// Older CLIs used a snapshot reference in resource paths while leaving workspace.file_path
// as the normal absolute folder. Early versions placed the files below src/files.
const LEGACY_IMMUTABLE_FILE_PATHS = [
  "${workspace.snapshot_path}/files",
  "${workspace.snapshot_path}/src/files",
];
const IMMUTABLE_FILE_PATHS = new Set([
  "${resources.internal_immutable_snapshots.immutable.full_path}/files",
  ...LEGACY_IMMUTABLE_FILE_PATHS,
]);

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The path fields under one `resources` mapping, written or resolved. */
function slotsIn(resources: unknown, keyOf: KeyOf = asWritten, libraryOffset: (pipeline: string) => number = () => 0): PathSlot[] {
  const slots: PathSlot[] = [];
  const add = (id: string, holder: unknown, key: string, kind: PathKind) => {
    const h = record(holder);
    if (h && typeof h[key] === "string") slots.push({ id, holder: h, key, kind });
  };
  const task = (prefix: string, value: unknown, isInner = false) => {
    const t = record(value);
    if (!t || (!isInner && typeof t.task_key !== "string")) return;
    const id = `${prefix}.${isInner ? INNER_TASK : keyOf(t.task_key as string)}`;
    add(`${id}.notebook`, t.notebook_task, "notebook_path", "notebook");
    add(`${id}.python_file`, t.spark_python_task, "python_file", "file");
    add(`${id}.sql_file`, record(t.sql_task)?.file, "path", "file");
    add(`${id}.dbt_project`, t.dbt_task, "project_directory", "directory");
    add(`${id}.alert_file`, t.alert_task, "workspace_path", "file");
    task(id, record(t.for_each_task)?.task, true);
  };
  const r = record(resources) ?? {};
  for (const [key, job] of Object.entries(record(r.jobs) ?? {})) {
    const tasks = record(job)?.tasks;
    if (Array.isArray(tasks)) for (const t of tasks) task(`jobs.${key}`, t);
    // A serverless environment's pyproject.toml, uploaded with the bundle's files (#418).
    const environments = record(job)?.environments;
    if (Array.isArray(environments)) {
      for (const environment of environments) {
        const e = record(environment);
        if (typeof e?.environment_key !== "string") continue;
        add(`jobs.${key}.environments.${keyOf(e.environment_key)}.project`, e.spec, "project_environment", "file");
      }
    }
  }
  for (const [key, pipeline] of Object.entries(record(r.pipelines) ?? {})) {
    // The folder its modules are found in, which the checks look in too (#1125).
    add(`pipelines.${key}.root_path`, pipeline, "root_path", "directory");
    const libraries = record(pipeline)?.libraries;
    if (!Array.isArray(libraries)) continue;
    libraries.forEach((library, index) => {
      const lib = record(library);
      const id = `pipelines.${key}.${index + libraryOffset(key)}`;
      add(`${id}.notebook`, lib?.notebook, "path", "notebook");
      add(`${id}.file`, lib?.file, "path", "file");
      add(`${id}.glob`, lib?.glob, "include", "glob");
    });
  }
  return slots;
}

/**
 * The paths as written in each source file: the resources' own, then the picked target's.
 * The CLI adds a target's pipeline libraries after the pipeline's own (#777), so a target's
 * library is counted on from the number the pipeline itself lists.
 */
function writtenSlots(sources: SourceDocument[], target: unknown, keyOf: KeyOf): Array<{ file: string; anchor: PathSlot }> {
  const ownLibraries = new Map<string, number>();
  for (const { doc } of sources) {
    for (const [key, pipeline] of Object.entries(record(record(record(doc)?.resources)?.pipelines) ?? {})) {
      const libraries = record(pipeline)?.libraries;
      if (Array.isArray(libraries)) ownLibraries.set(key, (ownLibraries.get(key) ?? 0) + libraries.length);
    }
  }
  return sources.flatMap(({ file, doc }) => {
    const d = record(doc);
    return [
      ...slotsIn(d?.resources, keyOf),
      ...(typeof target === "string"
        ? slotsIn(record(record(record(d?.targets)?.[target]))?.resources, keyOf, (key) => ownLibraries.get(key) ?? 0)
        : []),
    ].map((anchor) => ({ file, anchor }));
  });
}

/**
 * A written path with `${var.<name>}`, a field of one (`${var.dirs.notebooks}`, #1379) and
 * `${bundle.<field>}` (such as `${bundle.target}`) filled in from the CLI output, which has their
 * final values. Undefined if anything is left unresolved, such as `${workspace.file_path}`.
 */
export function substituted(value: string, output: Record<string, unknown> | undefined): string | undefined {
  const filled = value.replace(/\$\{(var|bundle)\.([^${}]+)\}/g, (match, scope: string, reference: string) => {
    const { name, path: field } = splitVariableReference(reference);
    const from = scope === "var" ? record(own(record(output?.variables), name))?.value : own(record(output?.bundle), name);
    const resolved = valueAtPath(from, field).value;
    return typeof resolved === "string" ? resolved : match;
  });
  return filled.includes("${") ? undefined : filled;
}

/** Where each entry of a pipeline's list stood in the YAML, by the list with its wildcards filled in. */
export type WrittenPositions = ReadonlyMap<unknown, readonly number[]>;

/**
 * The YAML files with each wildcard in a pipeline's `file.path` or `notebook.path` replaced by the
 * files it matches, as the CLI does with a real target (#1516). One entry becomes several, so without
 * this every later entry is compared with another one's path and shown on another one's line.
 * A wildcard the CLI's output still has stays as it is: an error stopped the CLI before it got there.
 */
export function withFilledWildcards(
  sources: SourceDocument[],
  config: ParsedBundleConfig,
  bundleRoot: string,
): { sources: SourceDocument[]; positions: WrittenPositions } {
  const output = record(config);
  const target = record(output?.bundle)?.target;
  const positions = new Map<unknown, number[]>();
  const fill = (resources: unknown, folder: string) => {
    for (const [key, pipeline] of Object.entries(record(record(resources)?.pipelines) ?? {})) {
      const libraries = record(pipeline)?.libraries;
      if (!Array.isArray(libraries)) continue;
      const listed = record(record(record(output?.resources)?.pipelines)?.[key])?.libraries;
      const given = Array.isArray(listed) ? listed.flatMap((library) => [record(library)?.notebook, record(library)?.file].map((part) => record(part)?.path)) : [];
      const isLeft = (value: string) =>
        given.some((reported) => typeof reported === "string" && path.resolve(bundleRoot, reported) === path.resolve(folder, value));
      const filled: unknown[] = [];
      const from: number[] = [];
      libraries.forEach((library, index) => {
        const field = (["notebook", "file"] as const).find((name) => typeof record(record(library)?.[name])?.path === "string");
        const written = field && (record(record(library)![field])!.path as string);
        const value = written && !given.includes(written) ? substituted(written, output) : undefined;
        const matches = value && !isRemotePath(value) && !isLeft(value) ? expandWildcard(value, folder) : [];
        // Nothing to fill in: the entry itself, with its path as written.
        const entries = !field || matches.length === 0 || matches[0] === value ? [library] : matches.map((match) => ({ [field]: { path: match } }));
        filled.push(...entries);
        from.push(...entries.map(() => index));
      });
      if (filled.every((entry, index) => entry === libraries[index])) continue;
      record(pipeline)!.libraries = filled;
      positions.set(filled, from);
    }
  };
  const filledSources = sources.map(({ file, doc }) => {
    const copy = structuredClone(doc);
    const before = positions.size;
    fill(record(copy)?.resources, path.dirname(file));
    if (typeof target === "string") fill(record(record(record(copy)?.targets)?.[target])?.resources, path.dirname(file));
    return positions.size > before ? { file, doc: copy } : { file, doc };
  });
  return { sources: filledSources, positions };
}

/**
 * The sync root implied by one written path: the folder that, joined with the CLI's
 * rewritten path, gives the written file. Undefined if the two don't line up.
 */
function rootFromAnchor(written: string, dir: string, rest: string, kind: PathKind): string | undefined {
  const local = path.resolve(dir, kind === "glob" ? written.replace(GLOB_TAIL, "") : written);
  const tail = (kind === "glob" ? rest.replace(GLOB_TAIL, "") : rest).split("/").filter(Boolean);
  const parts = local.split(path.sep);
  // An empty rest is the upload folder itself: only a folder (a dbt project) can be that.
  if (tail.length === 0) return kind === "directory" ? local : undefined;
  if (tail.length >= parts.length) return undefined;
  for (let i = 1; i <= tail.length; i++) {
    const want = tail[tail.length - i]!;
    const have = parts[parts.length - i]!;
    // The CLI drops a notebook's extension.
    const sameNotebook =
      i === 1 &&
      kind === "notebook" &&
      CLI_NOTEBOOK_EXTENSIONS.some((ext) => have.toLowerCase().endsWith(ext) && have.slice(0, -ext.length) === want);
    if (have !== want && !sameNotebook) return undefined;
  }
  return parts.slice(0, parts.length - tail.length).join(path.sep) || path.sep;
}

/** Whether a path under the upload folder stays there: `${workspace.file_path}/../x` isn't one of the uploaded files. */
const staysInside = (rest: string) => !/^\.\.(?:\/|$)/.test(path.posix.normalize(rest));

/** The local file or folder a rewritten path points at under `root`, if it exists. */
function localTarget(root: string, rest: string, kind: PathKind): string | undefined {
  if (!staysInside(rest)) return undefined;
  const exact = path.join(root, ...rest.split("/"));
  const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
  const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
  switch (kind) {
    case "directory":
      return isDir(exact) ? exact : undefined;
    // Where the CLI uploads the glob's folder from, whether or not it exists: validate doesn't
    // check globs, so a missing folder only fails when the pipeline runs (#520). The pipeline
    // check then finds no files there. Nothing is guessed: the sync root and the CLI's path
    // after `/files/` name the folder exactly.
    case "glob":
      return exact;
    case "file":
      return isFile(exact) ? exact : undefined;
    case "notebook": {
      if (isFile(exact)) return exact;
      // The CLI drops the extension, so `nb` could be `nb.py` or `nb.sql`. Only an
      // unambiguous match is used; the CLI accepts both files existing side by side.
      const found = CLI_NOTEBOOK_EXTENSIONS.map((extension) => `${exact}${extension}`).filter(isFile);
      return found.length === 1 ? found[0] : undefined;
    }
  }
}

/** Where a file or folder under the upload folder would be, when nothing is there: no such file, nor a notebook of that name. */
function missingTarget(root: string, rest: string, kind: PathKind): string | undefined {
  if (kind === "glob" || rest === "" || !staysInside(rest)) return undefined;
  const exact = path.join(root, ...rest.split("/"));
  return ["", ...(kind === "notebook" ? CLI_NOTEBOOK_EXTENSIONS : [])].some((extension) => existsSync(exact + extension)) ? undefined : exact;
}

/** Counted from a folder here: not a workspace path, a URI such as `dbfs:/x`, or a value that isn't filled in. */
const isRelativePath = (value: string) =>
  !value.startsWith("/") && !path.isAbsolute(value) && !value.includes("${") && !/^[a-z][a-z0-9+.-]*:/i.test(value);

/** A local file as a YAML file in `folder` would name it: `./src/a.py`, `../src/a.py`. */
function writtenFrom(folder: string, file: string): string {
  const relative = path.relative(folder, file).split(path.sep).join("/") || ".";
  return relative.startsWith(".") ? relative : `./${relative}`;
}

/** A path under the folder deploy uploads to, with no file to upload there. */
export interface MissingUpload {
  /** `${workspace.file_path}/src/etl`, without the user's name that the full path has. */
  shown: string;
  /** Where the file would be. */
  file: string;
  /** A dbt project's folder, not a file. */
  isFolder?: true;
}

/** What to say about one. */
export function missingUploadWords({ shown, isFolder }: MissingUpload): { title: string; fixHint: string } {
  const [what, example] = isFolder ? ["folder", "../dbt"] : ["file", "../src/etl.py"];
  return {
    title: `No ${what} in the bundle is uploaded to ${shown}, so the run may fail.`,
    fixHint: `Point it at a ${what} in the bundle, or add the ${what}. Deploy checks a relative path, such as ${example}, but not one that starts with \${workspace.file_path}.`,
  };
}

/**
 * Returns the CLI output with rewritten workspace paths mapped back to local paths,
 * relative to each resource's YAML folder as in the structural preview. Returns the
 * output unchanged when there is nothing to map or the sync root can't be established.
 *
 * @param sources The bundle's YAML files as written, for the anchors.
 * @param dirOf The folder of the YAML file that defines a resource.
 * @param bundleRoot The folder of `databricks.yml`.
 * @param missing Gets each path under the upload folder that has no local file, by the path as the
 *   CLI gives it. The CLI checks only the paths it rewrites itself, so one written from
 *   `${workspace.file_path}` passes deploy and fails in the run.
 */
export function localizeWorkspacePaths(
  config: ParsedBundleConfig,
  sources: SourceDocument[],
  dirOf: (group: string, key: string) => string,
  bundleRoot: string,
  missing?: Map<string, MissingUpload>,
): ParsedBundleConfig {
  const output = record(config);
  const filePath = record(output?.workspace)?.file_path;
  if (
    typeof filePath !== "string" ||
    (!IMMUTABLE_FILE_PATHS.has(filePath) && (!filePath.startsWith("/") || filePath.includes("${")))
  ) {
    return config;
  }
  const base = filePath.replace(/\/+$/, "");
  const bases = [base, ...(record(output?.experimental)?.immutable_folder === true ? LEGACY_IMMUTABLE_FILE_PATHS : [])];
  // A path can also be the upload folder itself, such as a dbt project written as ".".
  const baseFor = (value: string) => bases.find(folder => value === folder || value.startsWith(`${folder}/`));

  const copy = structuredClone(config);
  const rewritten = new Map(
    slotsIn(record(copy)?.resources)
      .filter((slot) => baseFor(slot.holder[slot.key] as string) !== undefined)
      .map((slot) => [slot.id, slot]),
  );
  // A requirements file can be the only path of the bundle under the upload folder.
  const hasRequirements = Object.values(record(record(copy)?.resources)?.jobs ?? {}).some((job) => {
    const environments = record(job)?.environments;
    return Array.isArray(environments) && environments.some((environment) => {
      const dependencies = record(record(environment)?.spec)?.dependencies;
      return Array.isArray(dependencies) && dependencies.some((dependency) => typeof dependency === "string" && baseFor(requirementsFile(dependency) ?? "") !== undefined);
    });
  });
  if (rewritten.size === 0 && !hasRequirements) return config;
  const rest = (slot: PathSlot) => {
    const value = slot.holder[slot.key] as string;
    return value.slice(baseFor(value)!.length + 1);
  };

  // Anchors: each field as written, in the resource itself or in the selected target.
  const target = record(output?.bundle)?.target;
  const keyOf: KeyOf = (key) => substituted(key, output) ?? key;
  const roots = new Set<string>();
  /** The file each anchored path was written as, which beats guessing a notebook's extension. */
  const writtenFiles = new Map<string, Set<string>>();
  for (const { file, anchor } of writtenSlots(sources, target, keyOf)) {
    const slot = rewritten.get(anchor.id);
    const value = slot && substituted(anchor.holder[anchor.key] as string, output);
    if (!slot || !value || value.startsWith("/Workspace/")) continue;
    const root = rootFromAnchor(value, path.dirname(file), rest(slot), slot.kind);
    if (!root) continue;
    roots.add(root);
    if (slot.kind === "notebook") {
      const files = writtenFiles.get(slot.id) ?? new Set<string>();
      files.add(path.resolve(path.dirname(file), value));
      writtenFiles.set(slot.id, files);
    }
  }
  const uploadedFrom = typeof target === "string" ? uploadRoot(bundleRoot, sources, target) : undefined;
  const root = [...roots][0] ?? uploadedFrom;
  if (roots.size > 1 || root === undefined) return config;

  // Each path is mapped on its own: one that can't be matched to exactly one local file
  // stays as the CLI gave it, so its checks are skipped rather than run on a guess.
  let mapped = false;
  for (const slot of rewritten.values()) {
    const written = [...(writtenFiles.get(slot.id) ?? [])].filter((f) => existsSync(f));
    const local = written.length === 1 ? written[0] : localTarget(root, rest(slot), slot.kind);
    if (!local) {
      const wanted = root === uploadedFrom ? missingTarget(root, rest(slot), slot.kind) : undefined;
      if (wanted) {
        missing?.set(slot.holder[slot.key] as string, {
          shown: `\${workspace.file_path}/${rest(slot)}`, file: wanted, ...(slot.kind === "directory" ? { isFolder: true as const } : {}),
        });
      }
      continue;
    }
    const [group, key] = slot.id.split(".");
    slot.holder[slot.key] = writtenFrom(dirOf(group!, key!), local);
    mapped = true;
  }
  // The CLI rewrites a requirements flag's path too, but it is not a wheel library
  // path: preserve -r and map only a file under the same anchored sync root.
  for (const [jobKey, job] of Object.entries(record(record(record(copy)?.resources)?.jobs) ?? {})) {
    const environments = record(job)?.environments;
    if (!Array.isArray(environments)) continue;
    for (const environment of environments) {
      const dependencies = record(record(environment)?.spec)?.dependencies;
      if (!Array.isArray(dependencies)) continue;
      dependencies.forEach((dependency, index) => {
        const file = typeof dependency === "string" ? requirementsFile(dependency) : undefined;
        const folder = file && baseFor(file);
        if (!file || !folder) return;
        const inFolder = file.slice(folder.length + 1);
        const local = localTarget(root, inFolder, "file");
        if (!local) {
          const wanted = root === uploadedFrom ? missingTarget(root, inFolder, "file") : undefined;
          if (wanted) missing?.set(file, { shown: `\${workspace.file_path}/${inFolder}`, file: wanted });
          return;
        }
        dependencies[index] = `-r ${writtenFrom(dirOf("jobs", jobKey), local)}`;
        mapped = true;
      });
    }
  }
  return mapped ? copy : config;
}

/**
 * Returns the CLI output with paths written relative to the bundle root mapped back to the
 * values written in the YAML. With a real target, the CLI rewrites each path from its YAML
 * file's folder to the bundle root before uploading it; when any path then fails its check
 * (a missing file, a notebook without its extension), the CLI stops there and leaves every
 * path in that form, without the `workspace.file_path` prefix that
 * {@link localizeWorkspacePaths} maps. The inspector reads paths from their YAML file's
 * folder, so it would look for `src/etl` in `resources/src/etl`. Task library files (`whl`,
 * `jar`, `egg`) come from the bundle root with a real target even when nothing failed (#518).
 *
 * A path is only mapped when the CLI's value, read from the bundle root, and the value
 * written in the YAML, read from its own file, name the same file. So the file never
 * changes, only the folder its path is counted from. Anything else stays as the CLI gave it.
 * The exception is a path no YAML file writes in its place, because a complex variable holds the
 * task or the list it is in: the CLI's value, read from the bundle root, is all there is.
 *
 * Library files come from the bundle root only while the CLI stopped at another path. Once every path
 * passed, they come from the folder deploy uploads from, which `sync.paths` can put above the
 * bundle ({@link uploadRoot}). Deploy then looks for them there (`expand_glob_references.go`).
 *
 * An unresolved variable stops the CLI before it rewrites any path, so each one is still as
 * written, counted from its own file. {@link dirOf} knows no file for a resource that only a
 * target has, so its paths are mapped from the file that writes them too (#1415).
 *
 * @param sources The bundle's YAML files as written.
 * @param dirOf The folder of the YAML file that defines a resource.
 * @param bundleRoot The folder of `databricks.yml`.
 */
export function localizeBundleRootPaths(
  config: ParsedBundleConfig,
  sources: SourceDocument[],
  dirOf: (group: string, key: string) => string,
  bundleRoot: string,
): ParsedBundleConfig {
  const output = record(config);
  const copy = structuredClone(config);
  const slots = new Map(slotsIn(record(copy)?.resources).map((slot) => [slot.id, slot]));
  const target = record(output?.bundle)?.target;
  const keyOf: KeyOf = (key) => substituted(key, output) ?? key;
  const isRealTarget = typeof target === "string" && target !== BUNDLE_PROBE_TARGET;
  /** The paths the CLI left counted from a folder here. It leaves those of a job with a `git_source` as written. */
  const relativeSlots = [...slots.values()].filter((slot) => {
    const [group, key] = slot.id.split(".");
    return isRelativePath(slot.holder[slot.key] as string) &&
      !(group === "jobs" && record(record(record(record(copy)?.resources)?.jobs)?.[key!])?.git_source);
  });
  let mapped = false;
  const written = writtenSlots(sources, target, keyOf);
  if (isRealTarget) {
    const inPlace = new Set(written.map(({ anchor }) => anchor.id));
    for (const slot of relativeSlots) {
      if (inPlace.has(slot.id)) continue;
      const [group, key] = slot.id.split(".");
      const folder = dirOf(group!, key!);
      const local = path.resolve(bundleRoot, slot.holder[slot.key] as string);
      if (path.resolve(folder, slot.holder[slot.key] as string) === local) continue;
      slot.holder[slot.key] = writtenFrom(folder, local);
      mapped = true;
    }
  }
  for (const { file, anchor } of written) {
    const slot = slots.get(anchor.id);
    const value = slot && substituted(anchor.holder[anchor.key] as string, output);
    const reported = slot?.holder[slot.key] as string | undefined;
    if (!slot || !value || !reported) continue;
    if (path.isAbsolute(reported) || path.isAbsolute(value) || reported.includes("${")) continue;
    const local = path.resolve(path.dirname(file), value);
    const [group, key] = slot.id.split(".");
    const folder = dirOf(group!, key!);
    if (reported === value ? path.resolve(folder, reported) === local : path.resolve(bundleRoot, reported) !== local) continue;
    slot.holder[slot.key] = writtenFrom(folder, local);
    mapped = true;
  }

  // Task libraries: the CLI gives them from the bundle root with a real target too, even when
  // nothing failed (checked on CLI 1.27.0, #518). A target's libraries can be added to the
  // job's own, so a library is found by its task and the file it names, not by its position.
  // The structural preview gives them as written: mapping them there could turn a path
  // written from the bundle root into a right one when the same task also names that file.
  if (!isRealTarget) return mapped ? copy : config;
  const uploadedFrom = uploadRoot(bundleRoot, sources, target);
  // A path left relative means that the CLI stopped before it counted the libraries from there.
  const folders = relativeSlots.length > 0 ? [bundleRoot, uploadedFrom] : [uploadedFrom, bundleRoot];
  const writtenLibraries = new Map<string, Set<string>>();
  /** The file each library names, by its task and the path as written. */
  const libraryAsWritten = new Map<string, string>();
  for (const { file, doc } of sources) {
    const d = record(doc);
    for (const anchor of [
      ...librarySlotsIn(d?.resources, keyOf),
      ...librarySlotsIn(record(record(record(d?.targets)?.[target]))?.resources, keyOf),
    ]) {
      const value = substituted(anchor.holder[anchor.key] as string, output);
      if (!value || path.isAbsolute(value)) continue;
      const files = writtenLibraries.get(anchor.task) ?? new Set<string>();
      const local = path.resolve(path.dirname(file), value);
      files.add(local);
      writtenLibraries.set(anchor.task, files);
      libraryAsWritten.set(`${anchor.task}\0${value}`, local);
    }
  }
  for (const slot of librarySlotsIn(record(copy)?.resources)) {
    const reported = slot.holder[slot.key] as string;
    if (!isRelativePath(reported)) continue;
    const places = folders.map((folder) => path.resolve(folder, reported));
    const local = places.find((place) => writtenLibraries.get(slot.task)?.has(place)) ??
      libraryAsWritten.get(`${slot.task}\0${reported}`) ??
      // Held in a complex variable, so no task writes it.
      places.find((_, index) => localLibrary(withoutWheelExtras(reported), folders[index]!).exists) ??
      places[0]!;
    const [, key] = slot.task.split(".");
    const folder = dirOf("jobs", key!);
    if (path.resolve(folder, reported) === local) continue;
    const value = writtenFrom(folder, local);
    if (value === reported) continue;
    slot.holder[slot.key] = value;
    mapped = true;
  }
  return mapped ? copy : config;
}
