import { respellPath, spelledOnDisk } from "./pathCase.js";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { extname } from "node:path";
import { isAtLeastVersion } from "../databricksCli/parsing.js";

/**
 * How the Databricks CLI tells notebooks from plain files when it checks bundle paths
 * (`libs/notebook/detect.go` and `bundle/config/mutator/translate_paths.go` in databricks/cli):
 *
 * - `.py`, `.r`, `.scala` and `.sql` files are notebooks when their first line has the
 *   notebook marker. The rule depends on the CLI version (see {@link NotebookHeaderRule}).
 * - `.ipynb` files are notebooks when they are Jupyter JSON with `cells` and `metadata`,
 *   at nbformat 4 or later (`libs/notebook/detect_jupyter.go`). The CLI reads the JSON
 *   into typed fields, so a field of the wrong type also makes it no notebook:
 *   `cells` must be a list, `metadata` an object, `nbformat` and `nbformat_minor` whole
 *   numbers (`nbformat_minor` may be missing or null).
 * - Local notebook paths must include the extension; a notebook path without one is
 *   not found, even when `name.py` exists.
 * - A path the CLI expects to be a plain file must not be a notebook.
 */

/** Notebook extensions, in the order the CLI suggests them. */
export const CLI_NOTEBOOK_EXTENSIONS = [".py", ".r", ".scala", ".sql", ".ipynb"];

const NOTEBOOK_HEADERS: Record<string, string> = {
  ".py": "# Databricks notebook source",
  ".r": "# Databricks notebook source",
  ".scala": "// Databricks notebook source",
  ".sql": "-- Databricks notebook source",
};

/** The text every notebook header has, whatever the comment style. */
const NOTEBOOK_MARKER = "Databricks notebook source";

/** The first CLI release that only needs the first line to contain the marker (databricks/cli#7290). */
export const NOTEBOOK_MARKER_RULE_CLI_VERSION = "v1.24.0";

/**
 * How the CLI reads a source file's first line to tell a notebook (`detectSource` in
 * `libs/notebook/detect.go`, checked on v1.23.0 and v1.24.0):
 *
 * - `"exact"`, before v1.24.0: the line, from the first 32 bytes, must equal the header for
 *   the extension, so `# Databricks notebook source` for `.py`. A byte order mark or
 *   other text on the line makes the file a plain file.
 * - `"contains"`, from v1.24.0: the line, from the first 200 bytes, must contain
 *   `Databricks notebook source`, in any comment style.
 */
export type NotebookHeaderRule = "exact" | "contains";

/** The rule of this CLI version. The newer rule when the version can't be read. */
export function notebookHeaderRuleFor(cliVersion: string | undefined): NotebookHeaderRule {
  if (!cliVersion || isAtLeastVersion(cliVersion, NOTEBOOK_MARKER_RULE_CLI_VERSION) !== false) return "contains";
  return "exact";
}

const HEADER_BYTES: Record<NotebookHeaderRule, number> = { exact: 32, contains: 200 };

export type NotebookPathProblem =
  /** A notebook or file path that points at a folder, which the CLI can't read the first line of (#465). */
  | { kind: "is_a_folder"; expects: "notebook" | "file" }
  /** A notebook path without an extension, where `path + extension` exists. */
  | { kind: "missing_extension"; suggestedPath: string }
  /**
   * A notebook path that points at a file that is not a notebook. `markerNotExact` when
   * the first line has the marker but isn't exactly the header, which only the CLIs
   * before v1.24.0 turn down (a byte order mark, other text on the line).
   */
  | { kind: "not_a_notebook"; markerNotExact?: true }
  /** A file path that points at a notebook. */
  | { kind: "is_a_notebook" };

/** The first-line header that makes a file with this extension a notebook, if any. */
export function notebookHeaderFor(filePath: string): string | undefined {
  return NOTEBOOK_HEADERS[extname(filePath).toLowerCase()];
}

function readFirstLine(filePath: string, rule: NotebookHeaderRule): string {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(HEADER_BYTES[rule]);
    const bytesRead = readSync(fd, buffer, 0, HEADER_BYTES[rule], 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    // Like Go's line scanner: up to the first newline, without a trailing carriage return.
    return text.split("\n")[0]!.replace(/\r$/, "");
  } finally {
    closeSync(fd);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Checked against CLI 0.299.0 and 1.21.0 (src/test/jupyterCases.ts). Still different:
 * the CLI also takes text after the JSON and keys in other letter cases (`"Cells"`),
 * and turns down `"nbformat": 4.0`, which JSON.parse can't tell from `4`.
 */
function isJupyterNotebook(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) return false;
    const { cells, metadata, nbformat, nbformat_minor: minor } = parsed;
    return (
      Array.isArray(cells) &&
      isObject(metadata) &&
      Number.isSafeInteger(nbformat) &&
      (nbformat as number) >= 4 &&
      (minor === undefined || minor === null || Number.isSafeInteger(minor))
    );
  } catch {
    return false;
  }
}

/**
 * Whether a local file is a Databricks notebook, as the CLI decides it.
 *
 * @param rule The CLI version's first-line rule (see {@link notebookHeaderRuleFor}).
 * @returns `undefined` when the path is not a readable file (missing or a folder).
 */
export function isNotebookFile(filePath: string, rule: NotebookHeaderRule = "contains"): boolean | undefined {
  try {
    if (!statSync(filePath).isFile()) return undefined;
  } catch {
    return undefined;
  }
  const extension = extname(filePath).toLowerCase();
  const header = NOTEBOOK_HEADERS[extension];
  if (!header && extension !== ".ipynb") return false;
  try {
    if (!header) return isJupyterNotebook(readFileSync(filePath, "utf8"));
    const firstLine = readFirstLine(filePath, rule);
    return rule === "exact" ? firstLine === header : firstLine.includes(NOTEBOOK_MARKER);
  } catch {
    return undefined;
  }
}

function isFolder(filePath: string): boolean {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

/** Whether a file the exact rule turns down would pass the newer rule. */
function hasMarkerNotExact(filePath: string): boolean {
  try {
    return notebookHeaderFor(filePath) !== undefined && isNotebookFile(filePath, "contains") === true;
  } catch {
    return false;
  }
}

/** Notebook extensions run with a byte order mark and seen to fail (#589). R and Scala weren't tested. */
const BYTE_ORDER_MARK_EXTENSIONS = new Set([".py", ".sql"]);

/**
 * Whether a notebook starts with a UTF-8 byte order mark, which deploys and then fails
 * when it runs (#589). Job runs and pipeline updates on CLI v1.28.0, two runs each: the CLI
 * uploads it as a notebook, then a Python notebook fails with `SyntaxError: invalid
 * non-printable character U+FEFF` and a SQL one with `PARSE_SYNTAX_ERROR`. A plain
 * Python file with one runs fine, so only notebooks count. With the CLIs before v1.24.0
 * (rule `"exact"`) the file is no notebook at all, which `not_a_notebook` reports.
 */
export function notebookStartsWithByteOrderMark(filePath: string, rule: NotebookHeaderRule = "contains"): boolean {
  if (rule !== "contains" || !BYTE_ORDER_MARK_EXTENSIONS.has(extname(filePath).toLowerCase())) return false;
  try {
    // Regular files only: opening a named pipe waits for data that never comes (#508).
    if (!statSync(filePath).isFile()) return false;
    const fd = openSync(filePath, "r");
    let first: Buffer;
    try {
      first = Buffer.alloc(3);
      if (readSync(fd, first, 0, 3, 0) < 3) return false;
    } finally {
      closeSync(fd);
    }
    return first[0] === 0xef && first[1] === 0xbb && first[2] === 0xbf && isNotebookFile(filePath, rule) === true;
  } catch {
    return false;
  }
}

/**
 * Checks a resolved local path against the CLI's notebook rules.
 *
 * @param rawPath The path as written in the bundle, used for the suggestion.
 * @param resolvedPath The absolute path the inspector resolved it to.
 * @param expects Whether the bundle field takes a notebook or a plain file.
 * @param rule The CLI version's first-line rule (see {@link notebookHeaderRuleFor}).
 */
export function checkNotebookPath(
  rawPath: string,
  resolvedPath: string,
  expects: "notebook" | "file",
  rule: NotebookHeaderRule = "contains",
  /** The bundle folder. When given, the extension is looked for with the disk's letter case (#477). */
  anchor?: string,
): NotebookPathProblem | undefined {
  if (isFolder(resolvedPath)) return { kind: "is_a_folder", expects };
  const isNotebook = isNotebookFile(resolvedPath, rule);

  if (expects === "file") {
    return isNotebook ? { kind: "is_a_notebook" } : undefined;
  }

  if (isNotebook === false) {
    return rule === "exact" && hasMarkerNotExact(resolvedPath)
      ? { kind: "not_a_notebook", markerNotExact: true }
      : { kind: "not_a_notebook" };
  }
  if (isNotebook === undefined && !existsSync(resolvedPath) && !extname(resolvedPath)) {
    // With the bundle folder, by the disk's names, so `./Notebooks/Main` for `notebooks/main.py`
    // suggests `./notebooks/main.py` on every OS: the workspace is case sensitive.
    for (const extension of CLI_NOTEBOOK_EXTENSIONS) {
      if (anchor) {
        const spelled = spelledOnDisk(resolvedPath + extension, anchor);
        if (spelled) return { kind: "missing_extension", suggestedPath: respellPath(rawPath + extension, spelled) };
      } else if (existsSync(resolvedPath + extension)) {
        return { kind: "missing_extension", suggestedPath: rawPath + extension };
      }
    }
  }
  return undefined;
}
