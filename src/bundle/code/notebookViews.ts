/**
 * Splits a notebook or source file into one view per language, so each language's
 * tokenizer sees only its own code.
 *
 * A view has exactly the length of the document: other languages' cells, markdown,
 * magic lines and `# MAGIC ` / `-- MAGIC ` prefixes are replaced with spaces, and line
 * breaks are kept. A token's offset in a view is therefore its offset in the document,
 * so line numbers and line text come from the document unchanged.
 *
 * - Databricks source notebooks (`# Databricks notebook source` / `-- Databricks notebook source`):
 *   cells are separated by `COMMAND ----------` lines; a cell starting with
 *   `MAGIC %sql`, `MAGIC %python`, `MAGIC %md` or another magic is in that language.
 * - Jupyter notebooks: the document is the cells' sources joined by line breaks, as
 *   before. Only code cells are code; a first line of `%sql`, `%python` and so on sets
 *   the cell's language. The notebook's own language comes from its metadata.
 * - Code on the same line as `%sql` or `%python` is part of its cell, in both kinds.
 * - Any other file is one cell in the file's language.
 */
import { emptyRecord } from "../ownKeys.js";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";

export type CodeLanguage = "python" | "sql";

export interface NotebookViews {
  /** Source text used to tokenize code (for `.ipynb`, joined cell sources). */
  document: string;
  python: string;
  sql: string;
  /** A `%run` cell, which can define widgets and variables in another notebook. */
  runsOtherNotebooks: boolean;
  /** Each `%run`: the notebook path as written, the `$name="value"` widget values it passes, and its line. */
  runs: readonly NotebookRun[];
  /** A notebook's first cell that a SQL warehouse can't run, with its line in `document`. */
  nonSqlCell?: NonSqlCell;
  /** Maps one-based joined source lines to lines in the Jupyter JSON file. */
  sourceLines?: readonly number[];
  sourceSpans?: ReadonlyArray<{ start: number; end: number; line: number }>;
  /** The lines of `document` a cell starts on, in order; none for a file that isn't a notebook. */
  cellStarts?: readonly number[];
}

export interface NonSqlCell {
  what: "Python" | "%sh" | "%pip";
  line: number;
}

/**
 * A cell's magic that a SQL warehouse refuses, from the magic line itself: `%sh`, `%pip`, or
 * Python written after `%python`. Live, CLI v1.31.0, 2026-12-11 (#934).
 */
function refusedMagic(magic: string, rest: string): NonSqlCell["what"] | undefined {
  const name = magic.toLowerCase();
  if (name === "sh" || name === "pip") return `%${name}`;
  return magicLanguage(name) === "python" && rest.trim() !== "" ? "Python" : undefined;
}

/**
 * Code on the same line as its `%sql` or `%python`, `%sql SELECT :env`, which runs with the rest of
 * the cell. Checked as job runs of `.py`, `.sql` and `.ipynb` notebooks (CLI v1.34.0, serverless,
 * 2026-12-30, two runs each, #1406). `%sql(SELECT 1)`, with no space, fails there.
 * Python that starts a block (`try:`) stays unread: the lines below it would look less indented
 * than it, so its parts couldn't be told apart.
 */
function codeAfterMagic(text: string, magicEnd: number): Line | undefined {
  const language = magicLanguage(/%(\w+)$/.exec(text.slice(0, magicEnd))?.[1] ?? "");
  const rest = text.slice(magicEnd);
  if (language === "other" || !/^\s+\S/.test(rest)) return undefined;
  if (language === "python" && /^\s*(?:@|(?:async|class|def|for|if|match|try|while|with)\b)/.test(rest)) return undefined;
  return { text, language, markupLength: magicEnd };
}

export interface NotebookRun {
  target: string;
  args: Record<string, string>;
  line: number;
  /** The first line with text below a `%run` that starts its cell: the run fails there (#935). */
  textBelow?: number;
  /** A `%run` with text above it in its cell, even a comment: widgets the notebook it runs creates are lost (#935). */
  textAbove?: true;
  /**
   * A `%run` below other text in a Jupyter cell. Jupyter's own `%run` takes it, not Databricks':
   * the notebook's code never runs and the task goes on (live, CLI v1.33.0, 2026-12-23).
   */
  neverRuns?: true;
}

/**
 * Whether a line below a `%run` in its cell fails the run (#935). Databricks reads the whole
 * cell as the `%run` command, so a comment or a second `%run` fails too (live, CLI v1.32.0,
 * 2026-12-22). Its error says a `$name` may follow, so a line that starts with one is left alone.
 */
const failsBelowRun = (text: string): boolean => /^\s*[^\s$]/.test(text);

/**
 * Reads a `%run` line: `%run ./shared $env="dev" $limit=10`
 * (https://docs.databricks.com/aws/en/notebooks/widgets).
 */
function parseRun(text: string, line: number): NotebookRun | undefined {
  // No `$` anchor: a CRLF file leaves "\r" at the end of the line, which `.` can't match.
  const match = /%run\s+("[^"\r\n]*"|'[^'\r\n]*'|[^\s"']\S*)(.*)/.exec(text);
  if (!match) return undefined;
  const args = emptyRecord<string>();
  const argument = /\$(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/g;
  let arg: RegExpExecArray | null;
  while ((arg = argument.exec(match[2] ?? "")) !== null) {
    args[arg[1]!] = arg[2] ?? arg[3] ?? arg[4] ?? "";
  }
  return { target: match[1]!, args, line };
}

type CellLanguage = CodeLanguage | "other";

interface Line {
  text: string;
  language: CellLanguage;
  /** Characters at the start of the line that are notebook markup, not code. */
  markupLength: number;
}

const MAGIC_LANGUAGE: Record<string, CellLanguage> = {
  python: "python",
  py: "python",
  sql: "sql",
};

function magicLanguage(magic: string): CellLanguage {
  return MAGIC_LANGUAGE[magic.toLowerCase()] ?? "other";
}

/**
 * For a cell that starts with `%pip`: tells its `%pip` lines, with what follows a line ending in
 * `\\`, from the Python below them, which runs. Checked as job runs: a `.py` notebook, with and
 * without `# MAGIC` on the Python, and an `.ipynb` (CLI v1.34.0, serverless, 2026-12-30, two runs
 * each, #1381). Only these two words count, not every line with `%` or `!` first: Python can start
 * a line that way too (`% name)`). A `%run` there wasn't tested, so it stays unread.
 */
function pipCommandLines(): (text: string) => boolean {
  let goesOn = false;
  return (text) => {
    const isCommand = goesOn || /^\s*%(?:pip|run)\b/i.test(text);
    goesOn = isCommand && /\\\s*$/.test(text);
    return isCommand;
  };
}

const isPip = (magic: string | undefined): boolean => magic?.toLowerCase() === "pip";

function buildViews(lines: Line[], runs: NotebookRun[]): NotebookViews {
  const view = (language: CodeLanguage) =>
    lines
      .map((line) =>
        line.language === language
          ? " ".repeat(line.markupLength) + line.text.slice(line.markupLength)
          : line.text.replace(/[^\r]/g, " "),
      )
      .join("\n");
  return {
    document: lines.map((line) => line.text).join("\n"),
    python: view("python"),
    sql: view("sql"),
    runsOtherNotebooks: runs.length > 0,
    runs,
  };
}

/**
 * How many lines the notebook's environment takes: Databricks saves it as a `# /// script` block
 * right after the header, with no `# COMMAND` line before the first cell. That cell is read as if
 * the block weren't there: `%run` and `%sql` start it (serverless job runs, CLI v1.34.0, #1371).
 * Python only: with the same block in `--` comments, a SQL notebook's first cell fails to parse.
 * 0 without a block, or when nothing closes it before the notebook's code.
 */
function environmentBlockLength(texts: readonly string[]): number {
  if (!/^# \/\/\/ script\s*$/.test(texts[1] ?? "")) return 0;
  for (let at = 2; at < texts.length && /^#(?! (?:MAGIC|COMMAND|DBTITLE)\b)/.test(texts[at]!); at++) {
    if (/^# \/\/\/\s*$/.test(texts[at]!)) return at;
  }
  return 0;
}

function sourceNotebookLines(
  content: string,
  language: CodeLanguage,
  comment: string = language === "python" ? "#" : "--",
): NotebookViews {
  const separator = new RegExp(`^${comment} COMMAND -{5,}\\s*$`);
  const magicPrefix = new RegExp(`^${comment} MAGIC ?`);
  const magicLine = new RegExp(`^${comment} MAGIC\\s*%(\\w+)`);

  const lines: Line[] = [];
  const runs: NotebookRun[] = [];
  const cellStarts = [1];
  let cellLanguage: CellLanguage = language;
  let atCellStart = true;
  // A cell opened by a magic line has `MAGIC` on every line, even `%python` in a
  // Python notebook, which Databricks runs as Python (job run, CLI v1.28.0, #588).
  let magicCell = false;
  // Set in a `%pip` cell of a Python notebook.
  let isPipCommand: ((text: string) => boolean) | undefined;
  // What the cell holds so far, for a %run that shares it with other text (#935).
  let runStartingCell: NotebookRun | undefined;

  const header = new RegExp(`^${comment} Databricks notebook source`);
  // A cell's title is not its first line of code: a titled `%sql` cell is still SQL (#934).
  const title = new RegExp(`^${comment} DBTITLE `);
  let nonSqlCell: NonSqlCell | undefined;
  const texts = content.split("\n");
  const headerLines = header.test(texts[0]!) ? 1 + (language === "python" ? environmentBlockLength(texts) : 0) : 0;
  for (const text of texts) {
    if (lines.length < headerLines) {
      lines.push({ text, language: "other", markupLength: 0 });
      continue;
    }
    if (atCellStart && title.test(text)) {
      lines.push({ text, language: "other", markupLength: 0 });
      continue;
    }
    if (separator.test(text)) {
      lines.push({ text, language: "other", markupLength: 0 });
      cellStarts.push(lines.length + 1);
      cellLanguage = language;
      atCellStart = true;
      magicCell = false;
      isPipCommand = undefined;
      runStartingCell = undefined;
      continue;
    }
    const magic = magicLine.exec(text);
    // Checked as job runs on a workspace (CLI v1.24.0, 2026-11-06): a %run that starts a
    // cell runs, and so does one further down a Python cell. Further down a %md cell it
    // is text, and further down a SQL cell it is a syntax error, so neither is a run.
    const startsCell = atCellStart && text.trim() !== "";
    if (magic?.[1]?.toLowerCase() === "run" && (startsCell || (cellLanguage === "python" && !isPipCommand))) {
      const run = parseRun(text, lines.length + 1);
      if (run) {
        runs.push(run);
        if (startsCell) runStartingCell = run;
        else run.textAbove = true;
      }
    } else if (runStartingCell && language === "python" && failsBelowRun(text.replace(magicPrefix, ""))) {
      runStartingCell.textBelow ??= lines.length + 1;
    }
    if (atCellStart && text.trim() !== "") {
      atCellStart = false;
      if (magic) {
        cellLanguage = magicLanguage(magic[1]!);
        magicCell = true;
        if (comment === "#" && isPip(magic[1])) {
          cellLanguage = "python";
          isPipCommand = pipCommandLines();
          isPipCommand(text.replace(magicPrefix, ""));
        }
        const what = refusedMagic(magic[1]!, text.slice(magic.index + magic[0].length));
        if (what) nonSqlCell ??= { what, line: lines.length + 1 };
        // The magic itself (`%sql`) is not code.
        lines.push(codeAfterMagic(text, magic.index + magic[0].length) ?? { text, language: "other", markupLength: 0 });
        continue;
      }
    }
    if (isPipCommand?.(text.replace(magicPrefix, ""))) {
      lines.push({ text, language: "other", markupLength: 0 });
      continue;
    }
    const prefix = magicCell ? magicPrefix.exec(text) : null;
    const markupLength = prefix ? prefix[0].length : 0;
    // A comment counts: a Python cell holding only one fails too. An empty cell runs.
    if (cellLanguage === "python" && text.slice(markupLength).trim() !== "") nonSqlCell ??= { what: "Python", line: lines.length + 1 };
    lines.push({ text, language: cellLanguage, markupLength });
  }
  return { ...buildViews(lines, runs), ...(nonSqlCell ? { nonSqlCell } : {}), cellStarts };
}

const SCALA_MARKUP = /^\/\/ (?:Databricks notebook source|COMMAND -{5,}|MAGIC)/;

/**
 * Scala text with its comments (`// ...` and nested block comments) replaced with spaces,
 * line breaks kept. Strings (`"..."`, `"""..."""`) and character literals are skipped.
 * Notebook markup lines (`// MAGIC`, `// COMMAND ----------`, the header) are kept.
 */
function blankScalaComments(content: string): string {
  const out = content.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let i = 0;
  while (i < content.length) {
    const lineStart = i === 0 || content[i - 1] === "\n";
    if (lineStart && SCALA_MARKUP.test(content.slice(i, i + 60))) {
      const end = content.indexOf("\n", i);
      i = end === -1 ? content.length : end + 1;
      continue;
    }
    if (content.startsWith('"""', i)) {
      const end = content.indexOf('"""', i + 3);
      i = end === -1 ? content.length : end + 3;
    } else if (content[i] === '"') {
      let k = i + 1;
      while (k < content.length && content[k] !== '"' && content[k] !== "\n") k += content[k] === "\\" ? 2 : 1;
      i = k + 1;
    } else if (content[i] === "'") {
      const char = /^'(?:\\.|[^\\'\n])'/.exec(content.slice(i, i + 8));
      i += char ? char[0].length : 1;
    } else if (content.startsWith("//", i)) {
      const end = content.indexOf("\n", i);
      const stop = end === -1 ? content.length : end;
      blank(i, stop);
      i = stop;
    } else if (content.startsWith("/*", i)) {
      // Scala block comments nest.
      let depth = 0;
      let k = i;
      while (k < content.length) {
        if (content.startsWith("/*", k)) {
          depth += 1;
          k += 2;
        } else if (content.startsWith("*/", k)) {
          depth -= 1;
          k += 2;
          if (depth === 0) break;
        } else k += 1;
      }
      blank(i, k);
      i = k;
    } else {
      i += 1;
    }
  }
  return out.join("");
}

/**
 * A Scala file or notebook. Its own code goes in the Python view: `dbutils` calls read the
 * same in both, and comments are blanked first so they don't count (#588). A notebook's
 * `%python` and `%sql` cells go in their own views.
 */
function scalaViews(content: string): NotebookViews {
  const code = blankScalaComments(content);
  const views = /^\/\/ Databricks notebook source/.test(content)
    ? sourceNotebookLines(code, "python", "//")
    : buildViews(code.split("\n").map((text): Line => ({ text, language: "python", markupLength: 0 })), []);
  return { ...views, document: content };
}

interface JupyterNotebook {
  cells?: Array<{ cell_type?: string; source?: string | string[] }>;
  metadata?: {
    "application/vnd.databricks.v1+notebook"?: { language?: string };
    language_info?: { name?: string };
    kernelspec?: { language?: string };
  };
}

function jupyterLines(raw: string): NotebookViews {
  const notebook = JSON.parse(raw) as JupyterNotebook;
  const declared =
    notebook.metadata?.["application/vnd.databricks.v1+notebook"]?.language ??
    notebook.metadata?.language_info?.name ??
    notebook.metadata?.kernelspec?.language ??
    "python";
  const notebookLanguage = magicLanguage(declared);

  const lines: Line[] = [];
  const runs: NotebookRun[] = [];
  const sourceLines: number[] = [];
  const cellStarts: number[] = [];
  const sourceSpans: Array<{ start: number; end: number; line: number }> = [];
  let nonSqlCell: NonSqlCell | undefined;
  let documentOffset = 0;
  // JSON is also YAML. Node ranges locate source strings even when their contents repeat.
  const parsed = parseDocument(raw);
  const cellsNode = isMap(parsed.contents) ? parsed.contents.get("cells", true) : undefined;
  const cellNodes = isSeq(cellsNode) ? cellsNode.items : [];
  const lineStarts = [0];
  for (let i = 0; i < raw.length; i++) if (raw[i] === "\n") lineStarts.push(i + 1);
  const lineAt = (offset: number) => {
    let low = 0;
    let high = lineStarts.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (lineStarts[mid]! <= offset) low = mid;
      else high = mid;
    }
    return low + 1;
  };
  for (const [cellIndex, cell] of (notebook.cells ?? []).entries()) {
    const source = Array.isArray(cell.source) ? cell.source.join("") : (cell.source ?? "");
    const cellLines = source.split("\n");
    const node = cellNodes[cellIndex];
    const sourceNode = isMap(node) ? node.get("source", true) : undefined;
    const parts = isSeq(sourceNode) ? sourceNode.items : sourceNode ? [sourceNode] : [];
    const mapped: number[] = [];
    let current = 0;
    let partOffset = documentOffset;
    for (const part of parts) {
      if (!isScalar(part) || typeof part.value !== "string" || !part.range) continue;
      const fileLine = lineAt(part.range[0]);
      sourceSpans.push({ start: partOffset, end: partOffset + part.value.length, line: fileLine });
      partOffset += part.value.length;
      for (const char of part.value) {
        mapped[current] ??= fileLine;
        if (char === "\n") current += 1;
      }
    }
    const fallback = mapped.at(-1) ?? (isMap(node) && node.range ? lineAt(node.range[0]) : 1);
    for (let i = 0; i < cellLines.length; i++) sourceLines.push(mapped[i] ?? fallback);
    documentOffset += source.length + 1;
    const isCode = (cell.cell_type ?? "code") === "code";
    const magic = isCode ? /^\s*%(\w+)/.exec(cellLines[0] ?? "") : null;
    // Blank lines above a `%run` don't count: it still starts the cell (live, CLI v1.33.0, 2026-12-23).
    const first = cellLines.findIndex((text) => text.trim() !== "");
    const isRun = (text: string | undefined) => /^\s*%run\b/i.test(text ?? "");
    const startsWithRun = isCode && isRun(cellLines[first]);
    cellStarts.push(lines.length + 1);
    if (startsWithRun) {
      const run = parseRun(cellLines[first]!, lines.length + 1 + first);
      if (run) runs.push(run);
      const below = cellLines.findIndex((text, index) => index > first && failsBelowRun(text));
      if (run && below !== -1 && notebookLanguage === "python") run.textBelow = lines.length + 1 + below;
    }
    const isPipCommand = notebookLanguage === "python" && isPip(magic?.[1]) ? pipCommandLines() : undefined;
    const language: CellLanguage = !isCode || startsWithRun ? "other" : isPipCommand ? "python" : magic ? magicLanguage(magic[1]!) : notebookLanguage;
    cellLines.forEach((text, index) => {
      if (isPipCommand?.(text) && index > 0) {
        lines.push({ text, language: "other", markupLength: 0 });
        return;
      }
      if (language === "python" && isRun(text)) {
        const run = parseRun(text, lines.length + 1);
        if (run) runs.push({ ...run, textAbove: true, neverRuns: true });
        lines.push({ text, language: "other", markupLength: 0 });
        return;
      }
      const what = magic && index === 0
        ? refusedMagic(magic[1]!, text.slice(magic.index + magic[0].length))
        : language === "python" && text.trim() !== "" ? "Python" : undefined;
      if (what) nonSqlCell ??= { what, line: lines.length + 1 };
      if (magic && index === 0) lines.push(codeAfterMagic(text, magic[0].length) ?? { text, language: "other", markupLength: 0 });
      else lines.push({ text, language, markupLength: 0 });
    });
  }
  return { ...buildViews(lines, runs), ...(nonSqlCell ? { nonSqlCell } : {}), sourceLines, sourceSpans, cellStarts };
}

/**
 * @param fileLanguage The language of a plain file, or of a source notebook's own cells.
 */
export function notebookViews(
  content: string,
  options: { jupyter: boolean; fileLanguage: CodeLanguage; scala?: boolean },
): NotebookViews {
  // A byte order mark first still makes a notebook for the CLI (#589), so read what follows it.
  if (content.startsWith("\uFEFF")) return notebookViews(content.slice(1), options);
  if (options.jupyter) return jupyterLines(content);
  if (options.scala) return scalaViews(content);
  if (/^# Databricks notebook source/.test(content)) return sourceNotebookLines(content, "python");
  if (/^-- Databricks notebook source/.test(content)) return sourceNotebookLines(content, "sql");
  const lines = content
    .split("\n")
    .map((text): Line => ({ text, language: options.fileLanguage, markupLength: 0 }));
  return buildViews(lines, []);
}
