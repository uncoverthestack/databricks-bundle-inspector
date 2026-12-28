/**
 * The comment that hides the warnings of one line (#760), `# dabi-ignore` or
 * `# bundle-inspector-ignore`, in the files the checks read. `--` starts it in SQL.
 *
 * It covers its own line, or, when it stands alone, the next one. Comment lines in between are
 * passed over, so a longer explanation can follow it; a blank line or a new cell is not. Text
 * after the keyword is a note for people. Never a whole file.
 *
 * In Python, behind nothing but closing brackets, it covers the line the last one opens on: a
 * formatter that spreads a call over several lines moves the comment there.
 *
 * Read with each language's own tokenizer, so the words inside a string, a docstring or a YAML
 * text block (`|`) are not a comment.
 */
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Lexer } from "yaml";
import { parseBundleYaml } from "./bundleYaml.js";
import { notebookViews } from "./code/notebookViews.js";
import { pythonComments, tokenizePython, type CommentSpan } from "./code/pythonTokenizer.js";
import { sqlLineComments } from "./code/sqlTokenizer.js";

export interface IgnoreComment {
  /** The line it is on, counted from 1. */
  line: number;
  /** Where it starts and ends on that line, counted from 1. Left out for a Jupyter notebook, whose lines are JSON. */
  column?: number;
  endColumn?: number;
  /** The line whose warnings it hides; nothing when it stands alone with no code right below it. */
  covers?: number;
}

const KEYWORD = String.raw`\s*(?:dabi|bundle-inspector)-ignore(?![\w-])`;
/** The keyword may follow another tool's comment: `# noqa: E501  # dabi-ignore`. */
const HASH = new RegExp(`#${KEYWORD}`, "i");
const DASHES = new RegExp(`--${KEYWORD}`, "i");
/** Whether a text can hold one at all: almost no file does, and this costs next to nothing. */
const MAY_HOLD_ONE = /(?:dabi|bundle-inspector)-ignore/i;

const BYTE_ORDER_MARK = "\uFEFF";

/** One language's text, with other languages blanked, and its comments. */
interface Layer {
  text: string;
  comments: CommentSpan[];
  keyword: RegExp;
  python?: true;
}

/** Every comment in YAML. Nothing when the lexer's parts don't add up to the text. */
function yamlComments(text: string): CommentSpan[] {
  const comments: CommentSpan[] = [];
  let offset = 0;
  let scalar = false;
  for (const part of new Lexer().lex(text)) {
    // Marks the lexer adds itself: a document starts, a flow collection ends, a scalar follows.
    if (part === "\u0002" || part === "\u0018") continue;
    if (part === "\u001f") {
      scalar = true;
      continue;
    }
    if (part.startsWith("#") && !scalar) comments.push({ start: offset, end: offset + part.length });
    scalar = false;
    offset += part.length;
  }
  return offset === text.length ? comments : [];
}

/** Python before a comment that is closing brackets and nothing else, as `)` or `]),`, up to the last one. */
const ONLY_CLOSING = /^([\s)\]},:]*)[)\]}][\s,:]*$/;

/** Where the bracket opens that closes at offset `closing`. */
function openingBracket(python: string, closing: number): number | undefined {
  const open: number[] = [];
  for (const { kind, value, start } of tokenizePython(python)) {
    if (start > closing) break;
    if (kind !== "op") continue;
    if ("([{".includes(value)) open.push(start);
    else if (")]}".includes(value)) {
      const opened = open.pop();
      if (start === closing) return opened;
    }
  }
  return undefined;
}

function layersOf(filePath: string, text: string): { layers: Layer[]; sourceLines?: readonly number[]; cellStarts: ReadonlySet<number> } | undefined {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".yml" || extension === ".yaml") {
    return { layers: [{ text, comments: yamlComments(text), keyword: HASH }], cellStarts: new Set() };
  }
  if (extension !== ".py" && extension !== ".sql" && extension !== ".ipynb") return undefined;
  const views = notebookViews(text, { jupyter: extension === ".ipynb", fileLanguage: extension === ".sql" ? "sql" : "python" });
  return {
    layers: [
      { text: views.python, comments: pythonComments(views.python), keyword: HASH, python: true },
      { text: views.sql, comments: sqlLineComments(views.sql), keyword: DASHES },
    ],
    ...(views.sourceLines ? { sourceLines: views.sourceLines } : {}),
    cellStarts: new Set(views.cellStarts ?? []),
  };
}

/**
 * The ignore comments in a file, by line. Empty for a file in another language, or one that
 * can't be read as its kind. A comment in a Jupyter cell saved as one long string is left out:
 * every line of that cell has the same line number, so it would hide the whole cell.
 */
export function ignoreCommentsIn(filePath: string, content: string): IgnoreComment[] {
  if (!MAY_HOLD_ONE.test(content)) return [];
  const text = content.startsWith(BYTE_ORDER_MARK) ? content.slice(1) : content;
  let read: ReturnType<typeof layersOf>;
  try {
    read = layersOf(filePath, text);
  } catch {
    return [];
  }
  if (!read) return [];
  const { layers, sourceLines, cellStarts } = read;

  const found: IgnoreComment[] = [];
  for (const layer of layers) {
    const lines = layer.text.split("\n");
    const starts: number[] = [];
    let offset = 0;
    for (const line of lines) {
      starts.push(offset);
      offset += line.length + 1;
    }
    const commentAt = new Map<number, number>();
    let index = 0;
    for (const comment of layer.comments) {
      while (index + 1 < starts.length && starts[index + 1]! <= comment.start) index += 1;
      commentAt.set(index, comment.start - starts[index]!);
    }
    /** Whether a line holds a comment and nothing else. */
    const onlyComment = (line: number) => {
      const at = commentAt.get(line);
      return at !== undefined && lines[line]!.slice(0, at).trim() === "";
    };
    /** Whether several lines with text in them have one line number in the file. */
    const sharesItsLine = (line: number) => {
      const own = sourceLines![line];
      return [line - 1, line + 1].some((other) => sourceLines![other] === own && (lines[other] ?? "").trim() !== "");
    };

    for (const [line, at] of commentAt) {
      const comment = lines[line]!.slice(at).replace(/\r$/, "");
      const keyword = layer.keyword.exec(comment);
      if (!keyword) continue;
      let covers: number | undefined = line;
      const closing = layer.python ? ONLY_CLOSING.exec(lines[line]!.slice(0, at)) : null;
      if (closing) {
        const opened = openingBracket(layer.text, starts[line]! + closing[1]!.length);
        if (opened !== undefined) covers = starts.findLastIndex((start) => start <= opened);
      } else if (onlyComment(line)) {
        covers = line + 1;
        while (onlyComment(covers) && !cellStarts.has(covers + 1)) covers += 1;
        if (cellStarts.has(covers + 1) || (lines[covers] ?? "").trim() === "") covers = undefined;
      }
      if (sourceLines) {
        if (sharesItsLine(line) || (covers !== undefined && sharesItsLine(covers))) continue;
        found.push({ line: sourceLines[line]!, ...(covers !== undefined ? { covers: sourceLines[covers]! } : {}) });
        continue;
      }
      const column = at + keyword.index + 1;
      found.push({ line: line + 1, column, endColumn: at + comment.trimEnd().length + 1, ...(covers !== undefined ? { covers: covers + 1 } : {}) });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** What the light bulb writes. The short spelling: the long one is for people who find the comment in a review. */
const WRITTEN = "dabi-ignore";
/** Notebook markup at the start of a line in a `%sql` or `%python` cell, which its comment needs too. */
const MAGIC = /^(?:#|--) MAGIC ?/;

/**
 * The line to add above `line` (counted from 1) so its warnings are ignored, with the same
 * indent and line ending. Nothing when a comment there would not be one, such as inside a text
 * block or a string, or would change what the file does: a `%run` must start its cell, a
 * backslash joins two lines of Python, and in YAML the values must read exactly as before.
 */
export function ignoreCommentAbove(filePath: string, content: string, line: number): string | undefined {
  const extension = path.extname(filePath).toLowerCase();
  // A Jupyter notebook's lines are JSON.
  if (extension === ".ipynb") return undefined;
  const lines = content.split("\n");
  const covered = lines[line - 1];
  const above = lines[line - 2];
  if (covered === undefined || (extension === ".py" && above !== undefined && /\\\r?$/.test(above))) return undefined;
  const markup = MAGIC.exec(covered)?.[0] ?? "";
  const indent = /^[ \t]*/.exec(covered.slice(markup.length))![0];
  const ending = content.includes("\r\n") ? "\r\n" : "\n";
  for (const marker of extension === ".sql" ? ["--", "#"] : ["#", "--"]) {
    const added = `${markup}${indent}${marker} ${WRITTEN}${ending}`;
    const after = [...lines.slice(0, line - 1), added.slice(0, -1), ...lines.slice(line - 1)].join("\n");
    if (!ignoreCommentsIn(filePath, after).some((comment) => comment.line === line && comment.covers === line + 1)) continue;
    if (/\.ya?ml$/.test(extension) && !readsTheSame(content, after)) continue;
    return added;
  }
  return undefined;
}

function readsTheSame(before: string, after: string): boolean {
  try {
    return isDeepStrictEqual(parseBundleYaml(before), parseBundleYaml(after));
  } catch {
    return false;
  }
}
