/**
 * Files a bundle points to that deploy would leave out of the upload, and pipeline globs
 * that deploy or the pipeline refuses.
 */
import type { AnalysisResult } from "./analysisResult.js";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { BundleGraphNode } from "./graph/bundleGraph.js";
import { issueLocation, replacementFix, sourceFileForTask } from "./issueParts.js";
import type { InspectorIssue } from "./issues.js";
import { writtenValueAt } from "./quickFix.js";
import type { FileReference } from "./resources/task.js";
import { ignoreFileLabel, type SyncExclusion } from "./syncRules.js";

type ExclusionOf = (file: string) => SyncExclusion | undefined;
type PipelineLibrary = NonNullable<BundleGraphNode["pipelineLibraries"]>[number];

/**
 * The global git ignore file and `.git/info/exclude` aren't committed, so a deploy from
 * another computer or from CI may not skip the same files (#747).
 */
/**
 * " in resources/sync.yml (line 3)" for a pattern whose place is known; else nothing. Every
 * place that writes it, as removing one leaves the file out still (#869):
 * " in resources/sync.yml (line 3) and databricks.yml (lines 6 and 9)".
 */
function patternPlace(exclusion: Extract<SyncExclusion, { rule: "sync_exclude" }>): string {
  const { origin, alsoIn = [] } = exclusion;
  if (!origin) return "";
  const linesByFile = new Map<string, number[]>();
  for (const { file, line } of [origin, ...alsoIn]) {
    const lines = linesByFile.get(file) ?? [];
    if (line !== undefined && !lines.includes(line)) lines.push(line);
    linesByFile.set(file, lines);
  }
  const places = [...linesByFile].map(([file, lines]) =>
    lines.length === 0 ? file : `${file} (${lines.length === 1 ? "line" : "lines"} ${andList(lines.map(String))})`);
  return ` in ${andList(places)}`;
}

/** "a", "a and b", "a, b and c". */
function andList(items: readonly string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** `"src"`, `"src" and "lib"`: the folders sync.paths uploads. */
function syncPathsList(exclusion: Extract<SyncExclusion, { rule: "sync_paths" }>): string {
  return andList(exclusion.paths.map((entry) => `"${entry}"`));
}

/** " in databricks.yml (line 5)" where sync.paths is written, when that is known. */
function syncPathsPlace(exclusion: Extract<SyncExclusion, { rule: "sync_paths" }>): string {
  const { origin } = exclusion;
  if (!origin) return "";
  return ` in ${origin.file}${origin.line !== undefined ? ` (line ${origin.line})` : ""}`;
}

function uncommittedNote(exclusion: Extract<SyncExclusion, { rule: "gitignore" }>): string {
  return exclusion.source ? " That file isn't committed, so a deploy from another computer may upload it." : "";
}

/** Which of the bundle's rules leaves a file out, as part of a sentence: `sync.exclude leaves "src/helpers.py" out of the deploy`. */
export function leftOutWords(filePath: string, exclusion: SyncExclusion, bundleRoot: string): string {
  switch (exclusion.rule) {
    case "gitignore":
      return `${ignoreFileLabel(exclusion, bundleRoot)}${exclusion.source ? " on this computer" : ""} leaves "${filePath}" out of the deploy`;
    case "sync_exclude":
      return `sync.exclude leaves "${filePath}" out of the deploy`;
    case "sync_paths":
      return `sync.paths leaves "${filePath}" out of the deploy`;
    case "symlink":
      return `the deploy leaves out "${filePath}", as it is ${exclusion.folder ? "in a folder that is a link" : "a link"}`;
    default:
      return `the deploy leaves out "${filePath}", as it is in .databricks or .git`;
  }
}

/**
 * A referenced file that exists locally but that `bundle deploy` would not upload.
 * `bundle validate` passes, so the job or pipeline only fails when it runs.
 */
export function syncExclusionIssue(
  filePath: string,
  exclusion: SyncExclusion,
  bundleRoot: string,
  /** The file itself: a sync.include pattern is read from the bundle root, not where the path is written. */
  resolvedPath?: string,
): Pick<InspectorIssue, "kind" | "title" | "fixHint"> {
  // Action first, then why, then what it means at run time (#514). One line: the second
  // way to fix it goes in the fix hint. Not "this task": pipelines and %run get it too.
  const missing = "so it may be missing at run time";
  // sync.include reads a pattern from the bundle root, not from where the path is written:
  // `../helpers/helper` written in src/run.py is `helpers/helper.py` (live, CLI v1.30.0,
  // bundle sync --dry-run: the written form brought nothing back, this one did).
  const pattern = resolvedPath ? path.relative(bundleRoot, resolvedPath).split(path.sep).join("/") : filePath;
  if (exclusion.rule === "gitignore") {
    const gitignore = ignoreFileLabel(exclusion, bundleRoot);
    const where = exclusion.source ? `${gitignore} on this computer` : gitignore;
    return {
      kind: "excluded_from_sync",
      title: `Add "${pattern}" to sync.include: ${where} stops it from being deployed, ${missing}.`,
      fixHint: `Add the file to sync.include in databricks.yml, or remove the rule that matches it from ${gitignore}.${uncommittedNote(exclusion)}`,
    };
  }
  if (exclusion.rule === "sync_paths" && exclusion.paths.length === 0) {
    return {
      kind: "excluded_from_sync",
      title: `Remove the empty sync.paths: it stops every file from being deployed, so "${filePath}" may be missing at run time.`,
      fixHint: `Remove sync.paths${syncPathsPlace(exclusion)} to deploy the whole bundle folder, or list the folders to deploy. An empty list deploys no files, except those in sync.include.`,
    };
  }
  if (exclusion.rule === "sync_paths") {
    return {
      kind: "excluded_from_sync",
      title: `Add "${pattern}" to sync.include: sync.paths only deploys ${syncPathsList(exclusion)}, ${missing}.`,
      fixHint: `Add the file to sync.include in databricks.yml, or add its folder to sync.paths${syncPathsPlace(exclusion)}.`,
    };
  }
  if (exclusion.rule === "symlink") {
    const link = path.relative(bundleRoot, exclusion.link).split(path.sep).join("/");
    return {
      kind: "excluded_from_sync",
      title: exclusion.folder
        ? `Replace the link "${link}" with the real folder: links aren't deployed, so "${filePath}" may be missing at run time.`
        : `Replace the link "${filePath}" with the real file: links aren't deployed, ${missing}.`,
      fixHint: "Point the path at the real file, or replace the link with a copy. bundle deploy skips symbolic links, files and folders alike.",
    };
  }
  if (exclusion.rule === "sync_exclude") {
    const { origin } = exclusion;
    return {
      kind: "excluded_from_sync",
      title: origin
        ? `Change the sync.exclude pattern "${origin.written}" in ${origin.file}: it stops "${filePath}" from being deployed, ${missing}.`
        : `Change the sync.exclude pattern that matches "${filePath}": it stops the file from being deployed, ${missing}.`,
      fixHint: `Remove the pattern from sync.exclude${patternPlace(exclusion)}, or change it so it no longer matches this file.`,
    };
  }
  const folder = filePath.split(/[\\/]/).includes(".git") ? ".git" : ".databricks";
  return {
    kind: "excluded_from_sync",
    title: `Move "${filePath}" out of ${folder}: files there aren't deployed, ${missing}.`,
    fixHint: "Move the file out of .databricks or .git.",
  };
}

/** Bound work on a large glob while retaining the reason its checks are incomplete. */
const MAX_GLOB_FOLDER_FILES = 2000;

function globFolderFiles(folder: string): AnalysisResult<string[]> {
  const result: AnalysisResult<string[]> = { value: [], limitations: [] };
  const walk = (dir: string): boolean => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      result.limitations.push({ reason: "unreadable_directory", file: dir, detail: "The folder could not be read." });
      return true;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!walk(full)) return false;
      } else {
        if (result.value.length === MAX_GLOB_FOLDER_FILES) {
          result.limitations.push({ reason: "file_limit", file: folder, detail: `The upload checks stop after ${MAX_GLOB_FOLDER_FILES.toLocaleString("en-US")} files.` });
          return false;
        }
        result.value.push(full);
      }
    }
    return true;
  };
  walk(folder);
  return result;
}

/**
 * The file types a pipeline glob takes or skips (live, CLI v1.27.0, #531, twice each next
 * to a valid .sql file): `.py` and `.sql` are its sources; `.md`, `.txt`, `.csv`, `.json`
 * and `.ipynb` were skipped. Every other type tested failed the update with
 * "[UNSUPPORTED_LIBRARY_FILE_TYPE] ... does not have .py or .sql suffix": no extension
 * (`.gitkeep`, `.DS_Store`, `.env`, `Makefile`), `.yml`, `.yaml`, `.toml`, `.cfg`, `.ini`,
 * `.lock`, `.whl`, `.png`, `.html`, `.sh`, `.java`, `.r`, `.R` and `.scala`. So any type not
 * listed here may fail, which the finding says with "may".
 */
const PIPELINE_GLOB_ACCEPTS = new Set([".py", ".sql", ".md", ".txt", ".csv", ".json", ".ipynb"]);

function failsPipelineGlob(file: string): boolean {
  // `.gitkeep` has no extension to Node either: path.extname gives "".
  return !PIPELINE_GLOB_ACCEPTS.has(path.extname(path.basename(file)).toLowerCase());
}

/** The rule excluding every file; never infer this from an incomplete folder listing. */
function everyFileExcluded(
  files: readonly string[],
  exclusionOf: (file: string) => SyncExclusion | undefined,
): SyncExclusion | undefined {
  if (files.length === 0) return undefined;
  const exclusions = files.map(exclusionOf);
  if (exclusions.some((exclusion) => exclusion === undefined)) return undefined;
  const [first] = exclusions;
  const same = exclusions.every((exclusion) =>
    exclusion!.rule === first!.rule &&
    (exclusion!.rule !== "gitignore" || first!.rule !== "gitignore" || exclusion!.gitignoreFile === first!.gitignoreFile),
  );
  if (!same) return { rule: "always" };
  // Files left out by different sync.exclude patterns: name none of them.
  if (first!.rule === "sync_exclude" && exclusions.some((exclusion) => exclusion?.rule === "sync_exclude" && exclusion.pattern !== first!.pattern)) {
    return { rule: "sync_exclude" };
  }
  return first;
}

/** The title and fix for a pipeline glob none of whose files is deployed (#526). */
function globExclusionIssue(
  written: string,
  folder: string,
  exclusion: SyncExclusion,
  bundleRoot: string,
): Pick<InspectorIssue, "kind" | "title" | "fixHint"> {
  const missing = "so the pipeline may find no source files at run time";
  // sync.include is read from the bundle root, not from the YAML file's folder.
  const include = `${path.relative(bundleRoot, folder).split(path.sep).join("/") || "."}/**`;
  if (exclusion.rule === "gitignore") {
    const gitignore = ignoreFileLabel(exclusion, bundleRoot);
    const where = exclusion.source ? `${gitignore} on this computer` : gitignore;
    return {
      kind: "excluded_from_sync",
      title: `Add "${include}" to sync.include: ${where} stops every file in "${written}" from being deployed, ${missing}.`,
      fixHint: `Add the files to sync.include in databricks.yml, or remove the rule that matches them from ${gitignore}.${uncommittedNote(exclusion)}`,
    };
  }
  if (exclusion.rule === "sync_paths" && exclusion.paths.length === 0) {
    return {
      kind: "excluded_from_sync",
      title: `Remove the empty sync.paths: it stops every file in "${written}" from being deployed, ${missing}.`,
      fixHint: `Remove sync.paths${syncPathsPlace(exclusion)} to deploy the whole bundle folder, or list the folders to deploy. An empty list deploys no files, except those in sync.include.`,
    };
  }
  if (exclusion.rule === "sync_paths") {
    return {
      kind: "excluded_from_sync",
      title: `Add "${include}" to sync.include: sync.paths only deploys ${syncPathsList(exclusion)}, ${missing}.`,
      fixHint: `Add the files to sync.include in databricks.yml, or add their folder to sync.paths${syncPathsPlace(exclusion)}.`,
    };
  }
  if (exclusion.rule === "sync_exclude") {
    const { origin } = exclusion;
    return {
      kind: "excluded_from_sync",
      title: origin
        ? `Change the sync.exclude pattern "${origin.written}" in ${origin.file}: no file in "${written}" is deployed, ${missing}.`
        : `Change the sync.exclude pattern that matches the files in "${written}": none of them are deployed, ${missing}.`,
      fixHint: `Remove the pattern from sync.exclude${patternPlace(exclusion)}, or change it so it no longer matches these files.`,
    };
  }
  return {
    kind: "excluded_from_sync",
    title: `No file in "${written}" is deployed, ${missing}.`,
    fixHint: "Add the files to sync.include, or change the rules that leave them out. Each file is left out by .gitignore, sync.exclude, a symbolic link or the .databricks folder.",
  };
}

/**
 * Why deploy refuses a pipeline glob, if it does (live, CLI v1.27.0, #530). The only
 * wildcard Databricks takes in `glob.include` is a trailing `/**`: a single `*` gets
 * "Single asterisk glob pattern is not supported ... Use a double asterisk '**'", and `*`
 * or `?` anywhere else "Special characters *?\\ are reserved". The suggestion swaps a
 * wildcard in the last part of the path, such as `dlt/*` or `dlt/*.sql`, for `dlt/**`.
 */
export function unsupportedGlob(include: string): { title: string; fixHint: string; suggestion?: string } | undefined {
  const rest = include.endsWith("/**") ? include.slice(0, -3) : include;
  if (!/[*?]/.test(rest)) return undefined;
  const slash = rest.lastIndexOf("/");
  const folder = rest.slice(0, slash);
  const last = rest.slice(slash + 1);
  const suggestion = slash > 0 && !/[*?]/.test(folder) && !include.endsWith("/**") ? `${folder}/**` : undefined;
  const single = /(^|[^*])\*([^*]|$)/.test(rest);
  return {
    title:
      single && last.includes("*")
        ? "Pipeline glob uses a single *, which Databricks doesn't accept, so deploy may fail."
        : "Pipeline glob uses * or ? where Databricks doesn't accept them, so deploy may fail.",
    fixHint:
      "Use a folder ending in /** (every file below it), or one library entry per file. Deploy fails with \"Single asterisk glob pattern is not supported\" or \"Special characters *?\\ are reserved\".",
    ...(suggestion ? { suggestion } : {}),
  };
}

/** The quick fix to the suggested glob, while the YAML still holds the glob as written there. */
function globFix(
  written: string,
  suggestion: string | undefined,
  file: string | undefined,
  line: number | undefined,
  column: number | undefined,
): Pick<InspectorIssue, "fix"> {
  if (!suggestion || !file || !line || !column) return {};
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {};
  }
  return writtenValueAt(text.split(/\r?\n/)[line - 1] ?? "", column) === written ? { fix: replacementFix(written, suggestion) } : {};
}

/** The finding for a task's file that exists but isn't uploaded. Not for jobs with a git_source. */
export function taskUploadIssue(
  task: BundleGraphNode,
  ref: FileReference,
  exclusionOf: ExclusionOf,
  bundleRoot: string,
): InspectorIssue | undefined {
  if (!ref.exists || !ref.resolvedPath || ref.source === "GIT") return undefined;
  if (ref.referenceType === "directory" || ref.referenceType === "dbt_project") return undefined;
  const exclusion = exclusionOf(ref.resolvedPath);
  if (!exclusion) return undefined;
  return {
    id: `excluded-from-sync:${task.id}:${ref.yamlPath}:${ref.path}`,
    severity: "warning",
    ...syncExclusionIssue(ref.path, exclusion, bundleRoot, ref.resolvedPath),
    taskId: task.id,
    taskName: task.displayName,
    yamlPath: ref.yamlPath,
    ...issueLocation(ref.sourceFile || sourceFileForTask(task), ref.sourceLine || undefined, ref.sourceColumn),
  };
}

function pipelineLibraryPlace(pipeline: BundleGraphNode, ref: PipelineLibrary) {
  return {
    resourceId: pipeline.id,
    yamlPath: `${pipeline.id}.${ref.yamlPath}`,
    ...issueLocation(ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
  };
}

/** Deploy refuses `*` and `?` anywhere but a trailing `/**`, whatever the files (#530). */
export function pipelineGlobIssue(pipeline: BundleGraphNode, ref: PipelineLibrary): InspectorIssue | undefined {
  const unsupported = ref.kind === "glob" ? unsupportedGlob(ref.path) : undefined;
  if (!unsupported) return undefined;
  return {
    id: `pipeline-glob:${pipeline.id}:${ref.yamlPath}`,
    severity: "error",
    kind: "missing_pipeline_source",
    title: unsupported.title,
    detail: unsupported.suggestion ? `${ref.path}. Did you mean "${unsupported.suggestion}"?` : ref.path,
    ...globFix(ref.path, unsupported.suggestion, ref.sourceFile, ref.sourceLine || undefined, ref.sourceColumn),
    fixHint: unsupported.fixHint,
    ...pipelineLibraryPlace(pipeline, ref),
  };
}

/** The first upload problem of a pipeline library: its file, or the files under its `folder/**`. */
export function pipelineUploadCheck(
  pipeline: BundleGraphNode,
  ref: PipelineLibrary,
  exclusionOf: ExclusionOf,
  bundleRoot: string,
): AnalysisResult<InspectorIssue | undefined> {
  const result = (value?: InspectorIssue): AnalysisResult<InspectorIssue | undefined> => ({ value, limitations: [] });
  if (!ref.checked || !ref.exists || !ref.resolvedPath) return result();
  const excluded = (parts: Pick<InspectorIssue, "kind" | "title" | "fixHint">): InspectorIssue => ({
    id: `excluded-from-sync:${pipeline.id}:${ref.yamlPath}`,
    severity: "warning",
    ...parts,
    ...pipelineLibraryPlace(pipeline, ref),
  });
  if (ref.kind !== "glob") {
    const exclusion = exclusionOf(ref.resolvedPath);
    return result(exclusion ? excluded(syncExclusionIssue(ref.path, exclusion, bundleRoot, ref.resolvedPath)) : undefined);
  }
  // Only `folder/**`: deploy refuses a `folder/*` glob whatever its files ("Single
  // asterisk glob pattern is not supported", live, CLI 1.27.0).
  if (!ref.path.endsWith("/**")) return result();
  // A glob whose every file is left out of the upload: the folder isn't in the workspace,
  // and the update fails with LIBRARY_FILE_NOT_FOUND (live, CLI 1.27.0, #526). One file
  // deployed is enough: with some files ignored, the update completed.
  const scan = globFolderFiles(ref.resolvedPath);
  // Do not make claims about the complete upload from a partial directory listing.
  if (scan.limitations.length) return { value: undefined, limitations: scan.limitations };
  const exclusion = everyFileExcluded(scan.value, exclusionOf);
  if (exclusion) return result(excluded(globExclusionIssue(ref.path, ref.resolvedPath, exclusion, bundleRoot)));
  // Deployed files the pipeline refuses, next to its sources (#531).
  const refused = scan.value.filter((file) => !exclusionOf(file) && failsPipelineGlob(file));
  if (refused.length === 0) return result();
  const shown = refused.map((file) => path.relative(bundleRoot, file).split(path.sep).join("/")).sort();
  const others = shown.length > 1 ? ` and ${shown.length - 1} other file${shown.length > 2 ? "s" : ""}` : "";
  return result({
    id: `unsupported-pipeline-file:${pipeline.id}:${ref.yamlPath}`,
    severity: "error",
    kind: "unsupported_pipeline_file",
    title: `Add "${shown[0]}"${others} to sync.exclude: deployed under "${ref.path}", it may fail the pipeline, which only takes .py and .sql files.`,
    detail: shown.join(", "),
    fixHint:
      'Add the file to sync.exclude or .gitignore, or move it out of the folder. The pipeline update fails with "UNSUPPORTED_LIBRARY_FILE_TYPE ... does not have .py or .sql suffix".',
    ...pipelineLibraryPlace(pipeline, ref),
  });
}
