import { readdirSync, statSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { globSync, hasGlobCharacters } from "../goGlob.js";
import {
  checkNotebookPath,
  notebookStartsWithByteOrderMark,
  type NotebookHeaderRule,
  type NotebookPathProblem,
} from "../notebookFiles.js";
import {
  containsTemplate,
  isRemotePath,
  resolveLocalPath,
  type SourceLocationResolver,
  foundOnlyIgnoringCase,
  existsWithCase,
  relativeFrom,
} from "./task.js";

/**
 * A local source a pipeline's `libraries` points at. The CLI does not check
 * these when validating against the probe target, so a missing file would
 * otherwise only surface on `bundle deploy`.
 */
export interface PipelineLibraryReference {
  kind: "notebook" | "file" | "glob";
  path: string;
  resolvedPath: string | undefined;
  exists: boolean;
  /** False when the path could not be checked locally (workspace path, variable, complex glob). */
  checked: boolean;
  /** Set when the path breaks the CLI's notebook rules (see notebookFiles.ts). */
  notebookProblem?: NotebookPathProblem;
  /** A notebook library that starts with a byte order mark: it deploys, then the update fails (#589). */
  startsWithByteOrderMark?: true;
  sourceFile: string;
  sourceLine: number;
  sourceColumn?: number;
  yamlPath: string;
}

// `folder/**` (any file below) and `folder/*` (any file directly inside) are the
// forms checked. Anything else with wildcard characters is left unchecked rather
// than guessed at.
const GLOB_SUFFIX = /\/(\*\*|\*)$/;
const GLOB_CHARS = /[*?[\]{}]/;

function hasFile(dir: string, recursive: boolean): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name === ".git" || entry.name === ".databricks") continue;
      if (recursive && hasFile(resolve(dir, entry.name), true)) return true;
    } else if (entry.isFile()) {
      // Dot-prefixed SQL is deployed and executed too (live CLI v1.28.0).
      // Metadata such as .gitkeep still does not count as a source by itself.
      if (!entry.name.startsWith(".") || [".sql", ".py", ".ipynb"].includes(extname(entry.name).toLowerCase())) return true;
    }
  }
  return false;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function checkGlob(
  pattern: string,
  sourceFileDir: string,
  bundleRoot: string,
): Pick<PipelineLibraryReference, "resolvedPath" | "exists" | "checked"> {
  const suffix = GLOB_SUFFIX.exec(pattern);
  const base = suffix ? pattern.slice(0, suffix.index) : pattern;
  if (!base || GLOB_CHARS.test(base)) {
    return { resolvedPath: undefined, exists: false, checked: false };
  }
  if (!suffix) {
    // No wildcard: a plain file or folder path.
    const { resolvedPath, exists } = resolveLocalPath(base, sourceFileDir, bundleRoot);
    return { resolvedPath, exists, checked: true };
  }
  const recursive = suffix[1] === "**";
  // From the YAML file's folder only, as the CLI reads it: never the bundle root too (#518).
  const candidate = resolve(sourceFileDir, base);
  // With the letter case written: the pipeline reads the glob in the workspace, which is
  // case sensitive, so `./Transformations/**` finds nothing in `transformations/` (#477).
  if (isDirectory(candidate) && existsWithCase(candidate, bundleRoot) && hasFile(candidate, recursive)) {
    return { resolvedPath: candidate, exists: true, checked: true };
  }
  return { resolvedPath: candidate, exists: false, checked: true };
}

/**
 * The files a wildcard in `notebook.path` or `file.path` stands for. The CLI puts one library per
 * match in its place, by Go's `filepath.Glob` (expand_pipeline_glob_paths.go, v0.299.0 and v1.34.0;
 * deployed and run, v1.34.0, 2027-01-01, #1495). With no match it keeps the path as written and stops at it
 * as a missing file, so it stays one path here too. Not the rules of `glob.include`.
 */
export function expandWildcard(path: string, sourceFileDir: string): string[] {
  const matches = hasGlobCharacters(path) ? globSync(sourceFileDir, path) : undefined;
  return matches?.length ? matches : [path];
}

/**
 * Local notebook, file and glob sources in a pipeline's `libraries`, resolved
 * relative to the YAML file that declares the pipeline, as the CLI reads them (#518).
 */
export function getPipelineLibraryReferences(
  pipeline: Record<string, unknown>,
  sourceFile: string,
  sourceFileDir: string,
  bundleRoot: string,
  resolveSourceLocation?: SourceLocationResolver,
  notebookRule: NotebookHeaderRule = "contains",
): PipelineLibraryReference[] {
  const libraries = Array.isArray(pipeline.libraries) ? pipeline.libraries : [];
  const refs: PipelineLibraryReference[] = [];

  libraries.forEach((library: unknown, index) => {
    if (typeof library !== "object" || library === null) return;
    const entry = library as Record<string, Record<string, unknown> | undefined>;

    const candidates: Array<[PipelineLibraryReference["kind"], unknown, string]> = [
      ["notebook", entry.notebook?.path, "notebook.path"],
      ["file", entry.file?.path, "file.path"],
      ["glob", entry.glob?.include, "glob.include"],
    ];
    for (const [kind, written, subPath] of candidates) {
      if (typeof written !== "string" || !written) continue;
      const yamlPath = `libraries[${index}].${subPath}`;
      const location = resolveSourceLocation?.(yamlPath);
      const local = !isRemotePath(written) && !containsTemplate(written);
      for (const rawPath of local && kind !== "glob" ? expandWildcard(written, sourceFileDir) : [written]) {
        const result = !local
          ? { resolvedPath: undefined, exists: false, checked: false }
          : kind === "glob"
            ? checkGlob(rawPath, sourceFileDir, bundleRoot)
            : {
                // No extension guessing: the CLI requires a notebook path's extension.
                ...resolveLocalPath(rawPath, sourceFileDir, bundleRoot),
                checked: true,
              };
        const notebookProblem =
          kind !== "glob" && result.resolvedPath && !foundOnlyIgnoringCase(result.resolvedPath, result.exists)
            ? checkNotebookPath(rawPath, result.resolvedPath, kind === "notebook" ? "notebook" : "file", notebookRule, bundleRoot)
            : undefined;
        // Set by a target in another file (#777): shown as written from that file's folder.
        const shownPath =
          location?.file && location.file !== sourceFile && kind !== "glob" && result.resolvedPath
            ? relativeFrom(dirname(location.file), result.resolvedPath)
            : rawPath;
        refs.push({
          kind,
          path: shownPath,
          ...result,
          ...(notebookProblem ? { notebookProblem } : {}),
          ...(kind === "notebook" && result.resolvedPath && !notebookProblem && notebookStartsWithByteOrderMark(result.resolvedPath, notebookRule)
            ? { startsWithByteOrderMark: true as const }
            : {}),
          sourceFile: location?.file ?? sourceFile,
          sourceLine: location?.line ?? 0,
          ...(location ? { sourceColumn: location.column } : {}),
          yamlPath,
        });
      }
    }
  });

  return refs;
}
