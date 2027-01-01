import { posix } from "node:path";
import { hasGlobCharacters, includeSelects } from "../goGlob.js";
import { isLocalDependency, withoutWheelExtras } from "../localLibraries.js";
import type { ChangedFile, FileReason, PathPart } from "./bundleDiff.js";
import { itemName } from "./compareValues.js";
import { pathKind, type PathKind } from "./pathSettings.js";
import { isRecord, type Body } from "./resolvedResources.js";

/**
 * Which resources use a file that changed (#103), by the settings that name it, its folder or a
 * pattern it fits. What the code itself loads, such as an imported module, isn't followed: such a
 * file is listed on its own. Pure: which files changed, and which are links, is already known.
 */

/** Settings that name a folder where every file counts. */
const WHOLE_FOLDER = /^(?:source_code_path|tasks\.\[\]\.(?:for_each_task\.task\.)?dbt_task\.project_directory)$/;
/** Every file below a folder that ends in `/**`: the only pattern a pipeline takes. */
const PIPELINE_PATTERN = /^(?:testing\.sources|libraries)\.\[\]\.glob\.include$/;
/** Where the CLI looks for files by Go's rules, in which `**` is one folder deep. */
const GO_PATTERN = /(?:^|\.)(?:whl|jar|on_file_change|dependencies\.\[\])$/;
/** Files that reach the workspace with the upload of the bundle's files, and only so. */
const UPLOADED_WITH_FILES =
  /^(?:source_code_path|libraries\.\[\]\.(?:notebook\.path|file\.path|glob\.include)|tasks\.\[\]\.(?:for_each_task\.task\.)?(?:notebook_task\.notebook_path|spark_python_task\.python_file|dbt_task\.project_directory|sql_task\.file\.path|libraries\.\[\]\.requirements))$/;

/** One place where a resource names files of this repository. */
export interface FileUse {
  path: PathPart[];
  /** The path with `[]` for each list item. */
  setting: string;
  /** From the bundle folder: a file, a folder with a `/` at the end, or a pattern. */
  named: string;
  kind: "file" | "folder" | "pattern";
}

/**
 * Files the CLI uploads on their own and always counts from the bundle folder, wherever the YAML is
 * (live, CLI v1.26.0 and v1.33.0): a cluster's libraries, the archive of an AI Runtime task, and
 * the libraries of a job that runs from a Git repository.
 */
const FROM_BUNDLE_FOLDER = /^clusters libraries\.\[\]\.(?:whl|jar)$|^jobs tasks\.\[\]\.(?:for_each_task\.task\.)?ai_runtime_task\.code_source_path$/;
const FROM_BUNDLE_FOLDER_IN_GIT_JOB = /^(?:tasks\.\[\]\.(?:for_each_task\.task\.)?libraries\.\[\]\.(?:whl|jar)|environments\.\[\]\.spec\.dependencies\.\[\])$/;

/** How a setting names files here, if it does. */
function namesFiles(type: string, setting: string, fromGit: boolean, libraryFolderKnown: boolean): PathKind | undefined {
  const kind = pathKind(type, setting);
  if (FROM_BUNDLE_FOLDER.test(`${type} ${setting}`) || (fromGit && FROM_BUNDLE_FOLDER_IN_GIT_JOB.test(setting))) return libraryFolderKnown ? (kind ?? "path") : undefined;
  // The other paths of a job that runs from a Git repository are in that repository. A pipeline's `root_path`
  // only says where Python looks for imports: a file there that is no source may never be used.
  return fromGit || (type === "pipelines" && setting === "root_path") ? undefined : kind;
}

/**
 * Every file, folder and pattern of this repository one resource names, each once for each setting.
 *
 * @param libraryFolderKnown Whether what the CLI counts from the bundle folder really is there: see `libraryFolder`.
 */
export function fileUses(type: string, body: Body, libraryFolderKnown = true): FileUse[] {
  // An app has either a folder here or a Git repository, never both.
  const fromGit = type === "jobs" && Boolean(body.git_source);
  const useOf = (value: string, path: PathPart[], setting: string): FileUse | undefined => {
    const kind = namesFiles(type, setting, fromGit, libraryFolderKnown);
    if (kind === undefined) return undefined;
    // In a job that runs from a Git repository, `-r ./requirements.txt` is a file of that repository.
    const isWhole = kind === "path" || (fromGit && isLocalDependency(value));
    const [, option = "", written = ""] = isWhole ? ["", "", value] : fromGit ? [] : (/^(?:(-\w|--[\w-]+)(?:\s+|=))?(\.\.?\/.*)$/.exec(value) ?? []);
    const name = withoutWheelExtras(written);
    if (name === "" || name.startsWith("/") || name.includes("${") || /^[a-z][\w+.-]*:\//i.test(name)) return undefined;
    const use = { path, setting };
    if (WHOLE_FOLDER.test(setting) || option === "-e" || option === "--editable") return { ...use, named: posix.join(name, "/"), kind: "folder" };
    const named = posix.normalize(name);
    if (type === "pipelines" && PIPELINE_PATTERN.test(setting) && named.endsWith("/**")) return { ...use, named, kind: "folder" };
    return { ...use, named, kind: GO_PATTERN.test(setting) && hasGlobCharacters(named) ? "pattern" : "file" };
  };
  const found = new Map<string, FileUse>();
  const visit = (value: unknown, path: PathPart[], setting: string): void => {
    if (Array.isArray(value)) {
      const field = value.every(isRecord) ? itemName(value, value) : undefined;
      for (const item of value) visit(item, field === undefined ? path : [...path, { key: field, value: (item as Body)[field] as string }], `${setting}.[]`);
    } else if (isRecord(value)) {
      for (const [key, item] of Object.entries(value)) visit(item, [...path, key], setting === "" ? key : `${setting}.${key}`);
    } else if (typeof value === "string") {
      const use = useOf(value, path, setting);
      if (use) found.set(useKey(use), use);
    }
  };
  visit(body, [], "");
  return [...found.values()];
}

export const useKey = ({ path, named }: FileUse): string => JSON.stringify([path, named]);

/** Where a link in the repository leads, from the bundle folder, or why that can't be compared. */
export type Links = ReadonlyMap<string, { to: string } | { reason: FileReason }>;

/** Why a deploy leaves a file out, or nothing when it uploads it or that isn't known. */
export type NotUploaded = (file: string) => NonNullable<ChangeOfFiles["notUploaded"]>[number]["by"] | undefined;

export interface ChangeOfFiles {
  named: string;
  files: string[];
  notUploaded?: { file: string; by: "gitignore" | "syncExclude" | "syncPaths" | "link" | "never" }[];
}

/** Finds the changed files behind what a resource names. */
export class ChangedFiles {
  private readonly byName: Map<string, ChangedFile>;
  private readonly known = new Map<string, readonly ChangedFile[]>();
  /** Links that were named and lead out of reach. */
  readonly offLimits = new Map<string, FileReason>();

  /** @param all Without the bundle's own files, which are compared setting by setting. */
  constructor(readonly all: readonly ChangedFile[], private readonly links: Links = new Map()) {
    this.byName = new Map(all.map((changed) => [changed.file, changed]));
  }

  /** The real place of a name that is a link, or goes through one. */
  private real(name: string): string | undefined {
    const parts = name.replace(/\/$/, "").split("/");
    for (let count = parts.length; count > 0; count--) {
      const place = parts.slice(0, count).join("/");
      const link = this.links.get(place);
      if (!link) continue;
      if ("reason" in link) {
        this.offLimits.set(place, link.reason);
        return undefined;
      }
      return [link.to, ...parts.slice(count)].join("/");
    }
    return name;
  }

  in({ named, kind }: FileUse): readonly ChangedFile[] {
    const key = `${kind} ${named}`;
    const known = this.known.get(key);
    if (known) return known;
    const found = this.find(named, kind);
    this.known.set(key, found);
    return found;
  }

  private find(named: string, kind: FileUse["kind"]): readonly ChangedFile[] {
    if (kind === "pattern") return this.all.filter(({ file }) => includeSelects(named, file, { platform: "linux" }));
    const place = this.real(kind === "folder" ? named.replace(/\*\*$/, "") : named);
    if (place === undefined) return [];
    if (kind === "file") return this.byName.has(place) ? [this.byName.get(place)!] : [];
    const folder = place.replace(/^\.?\/|\/$/g, "");
    // The bundle's own folder doesn't hold what is beside it.
    return this.all.filter(({ file }) => (folder === "" || folder === "." ? !file.startsWith("../") : file.startsWith(`${folder}/`)));
  }
}

/**
 * What to say of one setting that names files: the ones whose content changed. A file that is new or
 * gone only counts when the setting named it before too. Otherwise the setting itself changed, and says it.
 */
export function changeBehind(use: FileUse, wasNamed: boolean, changed: ChangedFiles, notUploaded: NotUploaded): ChangeOfFiles | undefined {
  const files = changed.in(use).filter(({ change }) => change === "changed" || wasNamed).map(({ file }) => file);
  if (files.length === 0) return undefined;
  const left = UPLOADED_WITH_FILES.test(use.setting)
    ? files.flatMap((file) => {
        // A link is left out by its own name, not by the name of the file it leads to.
        const by = notUploaded(use.kind === "file" ? use.named : file);
        return by === undefined ? [] : [{ file, by }];
      })
    : [];
  return { named: use.named, files, ...(left.length > 0 ? { notUploaded: left } : {}) };
}

/** Code, by the kinds of file Databricks runs or shows. */
const CODE_FILE = /\.(?:py|ipynb|sql|scala|r|sh|lvdash\.json|geniespace\.json)$/i;

/**
 * Every changed file worth listing, in two groups: those a resource names, or named, and the code no
 * resource names, which something may still load. Others, such as a README, are in neither.
 *
 * @param told The files behind a change of their own.
 * @param isUploaded Whether a file beside the bundle folder is uploaded with it.
 */
export function listedFiles(changed: ChangedFiles, uses: { old: readonly FileUse[]; new: readonly FileUse[] }, told: ReadonlySet<string>, isUploaded: (file: string) => boolean): { named: ChangedFile[]; others: ChangedFile[] } {
  const behind = (list: readonly FileUse[]) => new Set(list.flatMap((use) => changed.in(use).map(({ file }) => file)));
  const [before, now] = [behind(uses.old), behind(uses.new)];
  // New behind a new setting, or gone with the setting that named it: the setting's own change says it.
  const isNamed = ({ file, change }: ChangedFile) => told.has(file) || (change !== "changed" && (before.has(file) || now.has(file)));
  return {
    named: changed.all.filter(isNamed),
    others: changed.all.filter((each) => !isNamed(each) && (before.has(each.file) || (CODE_FILE.test(each.file) && (!each.file.startsWith("../") || isUploaded(each.file))))),
  };
}
