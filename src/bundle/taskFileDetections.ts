import { placeholderAt, placeholdersIn, type SqlPlaceholder } from "./sqlPlaceholders.js";
import fs from "node:fs/promises";
import path from "node:path";
import { changesImportPath } from "./code/importPath.js";
import { notebookViews, type CodeLanguage, type NotebookViews } from "./code/notebookViews.js";
import { textMemo } from "./code/textMemo.js";
import {
  literalValue,
  readArguments,
  tokenizePython,
  type PythonArgument,
  type PythonToken,
} from "./code/pythonTokenizer.js";
import { legacyReferencesInString, tokenizeSql, type SqlToken } from "./code/sqlTokenizer.js";
import { argumentFact, pythonFacts, type PythonFacts } from "./code/pythonFacts.js";
import { checkRunTarget, unquote } from "./runTargets.js";
import type { NotebookHeaderRule } from "./notebookFiles.js";
import { emptyRecord, hasOwnKey, own } from "./ownKeys.js";

/**
 * A single detected use of a Databricks secret-access call within a file.
 * Covers `dbutils.secrets.get`, `getBytes` and `list` in Python/Jupyter notebook/Source format notebooks and `secret()`/`try_secret()`
 * in Databricks SQL.
 */
export interface SecretDetection {
  /** 1-based line number where the call starts. */
  line: number;
  /** The source line on which the call appears. */
  raw: string;
  /**
   * The literal scope string when it can be determined statically, or `null`
   * when the scope is a variable whose value is only known at runtime.
   */
  scope: string | null;
  /**
   * The literal key string when it can be determined statically, or `null`
   * when the key is a variable whose value is only known at runtime.
   */
  key: string | null;
  /**
   * When `scope` is `null` and the scope comes from a notebook parameter: that parameter's
   * name. Set for `dbutils.widgets.get("x")` as the scope itself, or for a name assigned
   * from one exactly once in the file (issue 535).
   */
  scopeParameter?: string;
  /**
   * Optional human-readable note for contextual information surfaced to the
   * user — for example, a warning that the detected function is a preview
   * feature. Absent when there is nothing extra to communicate.
   */
  note?: string;
}

/** Returns the 1-based line number of `charIndex` within `content`. */
function getStartLine(content: string, charIndex: number): number {
  return content.slice(0, charIndex).split("\n").length;
}

/** Returns the source line that contains `charIndex`, with `\r` stripped. */
function getLineText(content: string, charIndex: number): string {
  const lineStart = content.lastIndexOf("\n", charIndex - 1) + 1;
  const lineEnd = content.indexOf("\n", charIndex);
  const raw = content.slice(
    lineStart,
    lineEnd === -1 ? content.length : lineEnd,
  );
  return raw.replace(/\r$/, "");
}

/** The argument called `keyword`, or else the positional argument at `position`. */
function argument(
  args: PythonArgument[],
  keyword: string,
  position: number,
): PythonArgument | undefined {
  return (
    args.find((arg) => arg.keyword === keyword) ??
    args.filter((arg) => arg.keyword === undefined)[position]
  );
}

/**
 * The names `dbutils` goes by in a file: `dbutils` itself, and variables assigned
 * from it, such as `dbu = dbutils`, `dbu = DBUtils(spark)`, `dbu = get_dbutils(spark)`,
 * `dbutils = w.dbutils` (Databricks SDK) or `from databricks.sdk.runtime import dbutils as dbu`.
 * Also variables holding one of its modules, such as `w = dbutils.widgets`, and
 * Databricks SDK clients (`w = WorkspaceClient()`), whose `secrets` API reads secrets.
 */
interface DbutilsNames {
  dbutils: Set<string>;
  /** Variables holding a Databricks SDK `WorkspaceClient`. */
  workspaceClients: Set<string>;
  /** Names the `WorkspaceClient` class is imported as. */
  clientClasses: Set<string>;
  /** Calls that return dbutils: `DBUtils(spark)`, `get_dbutils(spark)`, and import aliases of them. */
  factories: Set<string>;
  /** Variable name to the dbutils module it holds (`widgets`, `secrets`, ...). */
  modules: Map<string, string>;
  /**
   * For each such variable, the offsets where it is assigned: `true` from the module,
   * `false` from anything else. Read with {@link moduleAt}.
   */
  moduleAssignments: Map<string, Array<{ offset: number; isModule: boolean }>>;
  /** Offsets of `dbutils.<module>` that only feed such an assignment. */
  assignedModuleOffsets: Set<number>;
}

// `DBUtils` is the class in `pyspark.dbutils`; `get_dbutils` is not an API but the
// helper name Databricks examples use to build one, so it is matched by convention.
const DBUTILS_FACTORIES = ["DBUtils", "get_dbutils"];

function isOp(token: PythonToken | undefined, value: string): boolean {
  return token?.kind === "op" && token.value === value;
}

/**
 * The index just past a primary expression starting at `start`: names joined by `.`,
 * with call brackets, such as `w.dbutils` or `WorkspaceClient().dbutils`.
 */
function primaryExpressionEnd(tokens: PythonToken[], start: number): number {
  let i = start;
  while (i < tokens.length) {
    if (tokens[i]?.kind !== "name") return i;
    i += 1;
    while (isOp(tokens[i], "(")) {
      const call = readArguments(tokens, i);
      if (!call) return i;
      i = call.close + 1;
    }
    if (!isOp(tokens[i], ".")) return i;
    i += 1;
  }
  return i;
}

function dbutilsNames(tokens: PythonToken[]): DbutilsNames {
  const names: DbutilsNames = {
    dbutils: new Set(["dbutils"]),
    workspaceClients: new Set(),
    clientClasses: new Set(["WorkspaceClient"]),
    factories: new Set(DBUTILS_FACTORIES),
    modules: new Map(),
    moduleAssignments: new Map(),
    assignedModuleOffsets: new Set(),
  };
  const moduleOffsets = new Set<number>();
  const factories = names.factories;
  const clientClasses = names.clientClasses;
  // Imports under another name: `import ... dbutils as dbu`, `DBUtils as DBU`, `WorkspaceClient as WC`.
  tokens.forEach((token, i) => {
    const alias = tokens[i + 2];
    if (token.kind !== "name" || tokens[i + 1]?.value !== "as" || alias?.kind !== "name") return;
    if (token.value === "dbutils") names.dbutils.add(alias.value);
    if (token.value === "DBUtils") factories.add(alias.value);
    if (token.value === "WorkspaceClient") clientClasses.add(alias.value);
  });
  // Twice, so an alias of an alias (`a = dbutils`, `b = a`) is found too.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < tokens.length; i++) {
      const target = tokens[i]!;
      const previous = tokens[i - 1];
      // `name = ...` as a statement, not `f(name=...)`, `a.name = ...` or `name == ...`.
      if (target.kind !== "name" || !isOp(tokens[i + 1], "=") || isOp(tokens[i + 2], "=")) continue;
      if (previous && previous.kind === "op" && "(,.=".includes(previous.value)) continue;
      const value = tokens[i + 2];
      const after = tokens[i + 3];
      if (value?.kind !== "name") continue;
      const chainEnd = primaryExpressionEnd(tokens, i + 2);
      const last = tokens[chainEnd - 1];
      const clientCall = isOp(after, "(") ? readArguments(tokens, i + 3) : undefined;
      if (clientClasses.has(value.value) && clientCall && chainEnd === clientCall.close + 1) {
        names.workspaceClients.add(target.value);
      } else if (chainEnd > i + 3 && last?.kind === "name" && last.value === "dbutils") {
        // `dbutils = w.dbutils` or `dbu = WorkspaceClient().dbutils`
        names.dbutils.add(target.value);
      } else if (names.dbutils.has(value.value) && !isOp(after, ".") && !isOp(after, "(")) {
        names.dbutils.add(target.value);
      } else if (factories.has(value.value) && isOp(after, "(")) {
        names.dbutils.add(target.value);
      } else if (names.dbutils.has(value.value) && isOp(after, ".")) {
        const module = tokens[i + 4];
        const end = tokens[i + 5];
        if (module?.kind === "name" && !isOp(end, ".") && !isOp(end, "(")) {
          names.modules.set(target.value, module.value);
          names.assignedModuleOffsets.add(value.start);
          moduleOffsets.add(target.start);
        }
      }
    }
  }
  // Every assignment to a module variable, in order, so `w = Fake()` after
  // `w = dbutils.widgets` ends it (#588).
  for (let i = 0; i < tokens.length; i++) {
    const target = tokens[i]!;
    const previous = tokens[i - 1];
    if (target.kind !== "name" || !names.modules.has(target.value)) continue;
    if (!isOp(tokens[i + 1], "=") || isOp(tokens[i + 2], "=")) continue;
    if (previous && previous.kind === "op" && "(,.=".includes(previous.value)) continue;
    const list = names.moduleAssignments.get(target.value) ?? [];
    list.push({ offset: target.start, isModule: moduleOffsets.has(target.start) });
    names.moduleAssignments.set(target.value, list);
  }
  return names;
}

/**
 * The dbutils module a variable holds at `offset`: the module if the last assignment
 * before it was from the module, nothing if it was from something else. Used before any
 * assignment (in a function defined above, say), the variable counts as the module.
 */
function moduleAt(names: DbutilsNames, name: string, offset: number): string | undefined {
  const module = names.modules.get(name);
  if (!module) return undefined;
  const before = (names.moduleAssignments.get(name) ?? []).filter((assignment) => assignment.offset < offset);
  const last = before.at(-1);
  return !last || last.isModule ? module : undefined;
}

/**
 * Whether the receiver ending at `tokens[end]` can be traced to dbutils: a name
 * dbutils goes by (`dbutils`, `self.dbutils`, `w.dbutils`, `dbu = dbutils`), or a
 * call that returns it (`DBUtils(spark)`, `get_dbutils(spark)`).
 */
function isDbutilsReceiver(tokens: PythonToken[], end: number, names: DbutilsNames): boolean {
  const receiver = tokens[end];
  if (receiver?.kind === "name") return names.dbutils.has(receiver.value);
  if (!isOp(receiver, ")")) return false;
  let depth = 0;
  for (let i = end; i >= 0; i--) {
    if (isOp(tokens[i], ")")) depth += 1;
    else if (isOp(tokens[i], "(")) {
      depth -= 1;
      if (depth === 0) {
        const callee = tokens[i - 1];
        return callee?.kind === "name" && names.factories.has(callee.value);
      }
    }
  }
  return false;
}

interface DbutilsCall {
  method: string;
  args: PythonArgument[];
  offset: number;
  /** Offset just past the call's closing `)`. */
  end: number;
  /** Index of the token after the closing `)`. */
  after: number;
  /** Whether the receiver can be traced to dbutils (see {@link isDbutilsReceiver}). */
  knownReceiver: boolean;
}

/**
 * Finds calls to `<receiver>.<module>.<method>(...)` in Python code. dbutils can
 * reach code under any name (a function parameter, an attribute, a helper's return
 * value), so the receiver can be anything: `dbutils`, `dbu`, `self.dbutils`,
 * `get_dbutils(spark)`. Variables holding the module itself (`w = dbutils.widgets`)
 * are followed through {@link dbutilsNames}.
 *
 * @returns Each call's method, its arguments, where it starts, and whether its
 *   receiver is known to be dbutils.
 */
function dbutilsCalls(
  tokens: PythonToken[],
  module: string,
  methods: readonly string[],
  names: DbutilsNames = dbutilsNames(tokens),
): DbutilsCall[] {
  const calls: DbutilsCall[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    let methodIndex: number;
    let knownReceiver: boolean;
    let offset = token.start;
    // `<receiver>.<module>.<method>(`: the receiver ends in a name, `)` or `]`.
    if (
      isOp(token, ".") &&
      tokens[i + 1]?.kind === "name" &&
      tokens[i + 1]!.value === module &&
      isOp(tokens[i + 2], ".")
    ) {
      const receiver = tokens[i - 1];
      if (!receiver || !(receiver.kind === "name" || isOp(receiver, ")") || isOp(receiver, "]"))) continue;
      methodIndex = i + 3;
      knownReceiver = isDbutilsReceiver(tokens, i - 1, names);
      offset = receiver.start;
    } else if (token.kind === "name" && moduleAt(names, token.value, token.start) === module && !isOp(tokens[i - 1], ".")) {
      // `<module variable>.<method>(`
      if (!isOp(tokens[i + 1], ".")) continue;
      methodIndex = i + 2;
      knownReceiver = true;
    } else {
      continue;
    }
    const method = tokens[methodIndex];
    if (method?.kind !== "name" || !methods.includes(method.value)) continue;
    if (!isOp(tokens[methodIndex + 1], "(")) continue;
    const call = readArguments(tokens, methodIndex + 1);
    if (!call) continue;
    calls.push({ method: method.value, args: call.args, offset, end: tokens[call.close]!.end, after: call.close + 1, knownReceiver });
  }
  return calls;
}

/** The files' code, one view per language; see {@link notebookViews}. */
export function viewsFor(
  filePath: string,
  content: string,
  fileTypeHint?: "sql" | "python" | "notebook",
): NotebookViews {
  const ext = path.extname(filePath).toLowerCase();
  const options = {
    jupyter: fileTypeHint === "notebook" || ext === ".ipynb",
    fileLanguage: fileTypeHint === "sql" || ext === ".sql" ? ("sql" as const) : ("python" as const),
    scala: ext === ".scala" && fileTypeHint !== "notebook",
  };
  // Keyed by everything the views depend on, the text included: an edited file never matches.
  return viewMemo(`${options.jupyter}|${options.fileLanguage}|${options.scala}|${content}`, () => notebookViews(content, options));
}

/** Each file's checks build the same views (#858); see {@link textMemo}. */
const viewMemo = textMemo<NotebookViews>(32);

/**
 * The Python view's facts, read with tree-sitter (#649). `undefined` for Scala, whose code
 * goes in the Python view (see {@link notebookViews}) but isn't Python, so it is read with
 * the tokenizer as before.
 */
async function factsFor(
  filePath: string,
  views: NotebookViews,
  fileTypeHint?: "sql" | "python" | "notebook",
): Promise<PythonFacts | undefined> {
  if (path.extname(filePath).toLowerCase() === ".scala" && fileTypeHint !== "notebook") return undefined;
  return pythonFacts(views.python);
}

type LineAt = (offset: number) => number;

const SECRET_METHODS = new Set(["get", "getBytes", "list"]);

/** {@link scanPythonSecrets} from facts. */
function factSecrets(facts: PythonFacts, document: string, lineAt: LineAt): SecretDetection[] {
  return facts.calls
    .filter((call) =>
      call.known && ((call.module === "secrets" && SECRET_METHODS.has(call.method)) || call.module === "sdk.secrets"))
    .map((call) => {
      const scopeArgument = argumentFact(call.args, "scope", 0);
      const scope = scopeArgument?.value ?? null;
      const parameter = scope === null ? scopeArgument?.widgetRead : undefined;
      return {
        line: lineAt(call.start),
        raw: getLineText(document, call.start),
        scope,
        key: argumentFact(call.args, "key", 1)?.value ?? null,
        ...(parameter ? { scopeParameter: parameter } : {}),
      };
    });
}

const WIDGET_READ_METHODS = new Set(["get", "getArgument", "getAll"]);

/** {@link scanPythonWidgets} from facts, including a bare `getArgument(...)` and a bound `read = dbutils.widgets.get`. */
function factWidgets(
  facts: PythonFacts,
  document: string,
  lineAt: LineAt,
  offsets?: Map<WidgetDetection, number>,
): WidgetDetection[] {
  return facts.calls
    .filter((call) => !call.inFalseBranch && call.module === "widgets" && WIDGET_READ_METHODS.has(call.method))
    .map((call) => {
      const method = call.method as WidgetMethod;
      const detection: WidgetDetection = {
        line: lineAt(call.start),
        raw: getLineText(document, call.start),
        // A read on something not traceable to dbutils isn't claimed as a named read,
        // but still marks the notebook as reading widgets the inspector can't check.
        // A read whose call doesn't parse gives no name: what comes out of it is a guess (#1020).
        name: method === "getAll" || !call.known || call.unreadable ? null : (argumentFact(call.args, "name", 0)?.value ?? null),
        method,
      };
      if (method === "getArgument") {
        detection.note = WIDGET_DEPRECATED_NOTE;
        // Only a second positional argument, the form checked live: it returned the default
        // when the widget wasn't set, for both spellings of the call.
        if (call.args.filter((arg) => arg.keyword === undefined).length >= 2) detection.withDefault = true;
      }
      if (call.guarded) detection.guarded = true;
      offsets?.set(detection, call.start);
      return detection;
    });
}

const WIDGET_CREATE_METHODS = new Set(["text", "dropdown", "combobox", "multiselect"]);

/**
 * Whether `dbutils` creates a widget whose name isn't a string literal, such as
 * `dbutils.widgets.text(name, default)` in a helper function or a loop (#767). That widget
 * may be any of the ones the notebook reads. Only on `dbutils` itself, as for defaults (#602).
 */
function factCreatesDynamicWidget(facts: PythonFacts): boolean {
  return facts.calls.some((call) => {
    if (call.inFalseBranch || call.module !== "widgets" || !call.known || !WIDGET_CREATE_METHODS.has(call.method)) return false;
    const name = argumentFact(call.args, "name", 0);
    // No name argument after `*args` means the name is in there; none at all is no widget.
    return name === undefined ? call.args.some((arg) => arg.splat) : name.value === null;
  });
}

/**
 * Widgets created with a default, from facts. Only on `dbutils` itself: an unknown object's
 * `.widgets.text("a")` makes no widget (#602). A widget removed with `remove("a")` or
 * `removeAll()` and then read is left out, as the read fails (live, CLI v1.28.0: "No input
 * widget named needed is defined"); one read before it is removed keeps its default, and so does
 * one that a call in between may have created again.
 */
function factWidgetDefaults(facts: PythonFacts): string[] {
  const created: string[] = [];
  const live = new Set<string>();
  const readAfterRemove = new Set<string>();
  const outOfSight = [...(facts.mayCreateWidgets ?? [])];
  for (const call of [...facts.calls].sort((a, b) => (a.executedAt ?? a.start) - (b.executedAt ?? b.start))) {
    // A helper that creates a widget and reads it is one call.
    while (outOfSight.length > 0 && outOfSight[0]! <= (call.executedAt ?? call.start)) {
      outOfSight.shift();
      for (const name of created) live.add(name);
    }
    if (call.inFalseBranch || call.module !== "widgets" || !call.known) continue;
    const name = argumentFact(call.args, "name", 0)?.value ?? null;
    if (WIDGET_CREATE_METHODS.has(call.method)) {
      if (name === null) continue;
      created.push(name);
      live.add(name);
    } else if (call.method === "remove") {
      if (name !== null) live.delete(name);
    } else if (call.method === "removeAll") {
      live.clear();
    } else if (WIDGET_READS.has(call.method) && name !== null && created.includes(name) && !live.has(name)) {
      readAfterRemove.add(name);
    }
  }
  return created.filter((name) => !readAfterRemove.has(name));
}

const WIDGET_READS = new Set(["get", "getArgument"]);

/**
 * Python widget reads that run before anything creates their widget, though the notebook
 * creates it later: below the read, or by a `%run` below it. The read fails when the
 * widget isn't passed (#807). Only reads certain to run where they are written.
 */
function readsBeforeCreate(facts: PythonFacts, document: string, runs: Array<{ line: number; creates: ReadonlySet<string> }>): Array<{ name: string; offset: number }> {
  const widgets = facts.calls.filter((call) => !call.inFalseBranch && call.module === "widgets" && call.known);
  const nameOf = (call: (typeof widgets)[number]) => argumentFact(call.args, "name", 0)?.value ?? null;
  return widgets.flatMap((read) => {
    const name = nameOf(read);
    if (!read.unconditional || !WIDGET_READS.has(read.method) || name === null) return [];
    const created = widgets.filter((call) => WIDGET_CREATE_METHODS.has(call.method) && nameOf(call) === name);
    const creatingRuns = runs.filter((run) => run.creates.has(name));
    if (!created.length && !creatingRuns.length) return [];
    const line = getStartLine(document, read.start);
    if (created.some((call) => call.start < read.start) || creatingRuns.some((run) => run.line < line)) return [];
    return [{ name, offset: read.start }];
  });
}

/**
 * Offsets of the Python widget reads that come after a `remove` or `removeAll` in the same cell,
 * with nothing in between that can create the widget. Even a value passed to the notebook is gone
 * there; in a later cell it is back (live, CLI v1.33.0, 2026-12-23).
 */
function readsRemovedInCell(facts: PythonFacts, views: NotebookViews): Set<number> {
  const starts = views.cellStarts ?? [];
  const cellOf = (line: number) => starts.filter((start) => start <= line).length;
  const nameOf = (call: PythonFacts["calls"][number]) => argumentFact(call.args, "name", 0)?.value ?? null;
  const events = [
    ...facts.calls
      .filter((call) => call.module === "widgets" && !call.inFalseBranch)
      .map((call) => ({ call, line: getStartLine(views.document, call.start), start: call.start })),
    ...views.runs.map((run) => ({ call: undefined, line: run.line, start: 0 })),
    ...(facts.mayCreateWidgets ?? []).map((start) => ({ call: undefined, line: getStartLine(views.document, start), start })),
  ].sort((a, b) => a.line - b.line || a.start - b.start);
  const found = new Set<number>();
  let cell = -1;
  let all = false;
  const removed = new Set<string>();
  const forget = () => { all = false; removed.clear(); };
  const kept = new Set<string>();
  for (const { call, line } of events) {
    // A %run can create any widget, and so can a helper or a query out of sight.
    if (cellOf(line) !== cell || !call) forget();
    if (cellOf(line) !== cell || !call) kept.clear();
    cell = cellOf(line);
    if (!call) continue;
    const name = nameOf(call);
    if (WIDGET_CREATE_METHODS.has(call.method)) {
      // One created by a name set at run time can be any of them.
      if (name === null) forget();
      else { removed.delete(name); kept.add(name); }
    } else if (call.known && call.unconditional && call.method === "removeAll") {
      all = true;
      kept.clear();
    } else if (call.known && call.unconditional && call.method === "remove" && name !== null) {
      removed.add(name);
      kept.delete(name);
    } else if (call.known && call.unconditional && WIDGET_READS.has(call.method) && name !== null && (removed.has(name) || (all && !kept.has(name)))) {
      found.add(call.start);
    }
  }
  return found;
}

const sourceLine = (views: NotebookViews, line: number): number => views.sourceLines?.[line - 1] ?? line;
/** The line in the file, 1-based, of an offset in its views. */
export const sourceLineAt = (views: NotebookViews, offset: number): number => {
  const spans = views.sourceSpans;
  if (spans) {
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (spans[mid]!.end <= offset) low = mid + 1;
      else high = mid;
    }
    const span = spans[low];
    if (span && span.start <= offset && offset < span.end) return span.line;
  }
  return sourceLine(views, getStartLine(views.document, offset));
};

/**
 * `dbutils.secrets.get(...)`, `dbutils.secrets.getBytes(...)` and `dbutils.secrets.list(...)` calls in Python code
 * (not comments or strings, including multi-line and triple-quoted ones). Scope and
 * key come from `scope=` / `key=` or the first and second positional arguments, and
 * are `null` when not a string literal. `list` takes only a scope, so its key is `null`;
 * it fails the same way as `get` when the scope does not exist (#236).
 */
function scanPythonSecrets(view: string, document: string, lineAt: (offset: number) => number = (offset) => getStartLine(document, offset)): SecretDetection[] {
  const tokens = tokenizePython(view);
  const names = dbutilsNames(tokens);
  const parameterOf = scopeParameterReader(tokens, names);
  const detection = (call: { args: PythonArgument[]; offset: number }): SecretDetection => {
    const scopeArgument = argument(call.args, "scope", 0);
    const scope = literalValue(scopeArgument);
    const parameter = scope === null ? parameterOf(scopeArgument) : undefined;
    return {
      line: lineAt(call.offset),
      raw: getLineText(document, call.offset),
      scope,
      key: literalValue(argument(call.args, "key", 1)),
      ...(parameter ? { scopeParameter: parameter } : {}),
    };
  };
  // Only calls on something traceable to dbutils: `settings.secrets.get("db", "pw")`
  // on a plain object has the same shape. In Databricks' own examples every
  // `.secrets.get` is called on `dbutils` itself.
  const secretCalls = dbutilsCalls(tokens, "secrets", ["get", "getBytes", "list"], names).filter(
    (call) => call.knownReceiver,
  );
  return [...secretCalls, ...sdkSecretCalls(tokens, names)]
    .sort((a, b) => a.offset - b.offset)
    .map(detection);
}

/**
 * The notebook parameter a secret's scope argument comes from, when the file shows it plainly
 * (issue 535): the argument is `dbutils.widgets.get("x")` itself, or a name assigned from such a
 * call once in the file, and never assigned or bound any other way. Anything else, such as an
 * f-string, a function's argument or a name set twice, has no parameter: its value is only known
 * at run time.
 */
function scopeParameterReader(tokens: PythonToken[], names: DbutilsNames): (arg: PythonArgument | undefined) => string | undefined {
  const reads = dbutilsCalls(tokens, "widgets", ["get", "getArgument"], names).filter((call) => call.knownReceiver);
  const readAt = new Map(reads.map((call) => [call.offset, call]));
  const widgetName = (call: DbutilsCall | undefined) => (call ? literalValue(argument(call.args, "name", 0)) ?? undefined : undefined);
  // Each name's plain assignments, and names bound some other way (loops, `as`, augmented
  // assignment, tuple targets, parameters), which make its value unknowable here.
  const assigned = new Map<string, Array<string | undefined>>();
  const boundOtherwise = new Set<string>();
  tokens.forEach((token, i) => {
    if (token.kind !== "name") return;
    const previous = tokens[i - 1];
    const next = tokens[i + 1];
    if (previous?.kind === "name" && ["for", "as", "def", "global", "nonlocal", "lambda"].includes(previous.value)) boundOtherwise.add(token.value);
    // `a, b = ...` and `x += ...`.
    // A tuple target starts a statement, so the token before it ends the one before (or there is none).
    const startsStatement = !previous || previous.kind !== "op" || ")]}".includes(previous.value);
    if (isOp(next, ",") && startsStatement) boundOtherwise.add(token.value);
    if (next?.kind === "op" && "+-*/%|&^@<>".includes(next.value) && isOp(tokens[i + 2], "=")) boundOtherwise.add(token.value);
    // `name := ...`
    if (isOp(next, ":") && isOp(tokens[i + 2], "=")) boundOtherwise.add(token.value);
    // Every name in a `def f(...)` parameter list: a function's own `scope` is not the file's.
    if (previous?.kind === "name" && previous.value === "def" && isOp(next, "(")) {
      const params = readArguments(tokens, i + 1);
      for (const param of params?.args ?? []) {
        const name = param.keyword ?? param.tokens.find((t) => t.kind === "name")?.value;
        if (name) boundOtherwise.add(name);
      }
    }
    if (!isOp(next, "=") || isOp(tokens[i + 2], "=")) return;
    if (previous && previous.kind === "op" && "(,.=".includes(previous.value)) return;
    const value = tokens[i + 2];
    const call = value ? readAt.get(value.start) : undefined;
    // Only `name = dbutils.widgets.get("x")` with nothing after the call.
    const whole = call && !(tokens[call.after]?.kind === "op" && ".[(+-*/%|&^@<>=".includes(tokens[call.after]!.value));
    const list = assigned.get(token.value) ?? [];
    list.push(whole ? widgetName(call) : undefined);
    assigned.set(token.value, list);
  });
  return (arg) => {
    const first = arg?.tokens[0];
    const last = arg?.tokens[arg.tokens.length - 1];
    if (!first || !last) return undefined;
    const direct = readAt.get(first.start);
    if (direct && direct.end === last.end) return widgetName(direct);
    if (arg!.tokens.length !== 1 || first.kind !== "name" || boundOtherwise.has(first.value)) return undefined;
    const values = assigned.get(first.value);
    return values?.length === 1 ? values[0] : undefined;
  };
}

/**
 * The Databricks SDK's Secrets API: `w.secrets.get_secret(scope, key)` on a
 * `WorkspaceClient` variable, or `WorkspaceClient().secrets.get_secret(...)`.
 */
function sdkSecretCalls(
  tokens: PythonToken[],
  names: DbutilsNames,
): Array<{ args: PythonArgument[]; offset: number }> {
  const calls: Array<{ args: PythonArgument[]; offset: number }> = [];
  tokens.forEach((token, i) => {
    if (token.kind !== "name") return;
    let secretsIndex: number;
    if (names.workspaceClients.has(token.value) && !isOp(tokens[i - 1], ".")) {
      secretsIndex = i + 2;
      if (!isOp(tokens[i + 1], ".")) return;
    } else if (names.clientClasses.has(token.value) && isOp(tokens[i + 1], "(")) {
      const client = readArguments(tokens, i + 1);
      if (!client || !isOp(tokens[client.close + 1], ".")) return;
      secretsIndex = client.close + 2;
    } else {
      return;
    }
    if (tokens[secretsIndex]?.value !== "secrets" || !isOp(tokens[secretsIndex + 1], ".")) return;
    if (tokens[secretsIndex + 2]?.value !== "get_secret" || !isOp(tokens[secretsIndex + 3], "(")) return;
    const call = readArguments(tokens, secretsIndex + 3);
    if (call) calls.push({ args: call.args, offset: token.start });
  });
  return calls;
}

const SQL_PREVIEW_NOTE =
  "secret() and try_secret() are Databricks SQL preview features";

/** The arguments of a SQL call whose `(` is at `tokens[open]`, split on top-level commas. */
function sqlArguments(tokens: readonly SqlToken[], open: number): SqlToken[][] {
  const args: SqlToken[][] = [];
  let current: SqlToken[] = [];
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === "op" && token.value === "(") {
      depth += 1;
      if (depth === 1) continue;
    } else if (token.kind === "op" && token.value === ")") {
      depth -= 1;
      if (depth === 0) break;
    } else if (depth === 1 && token.kind === "op" && token.value === ",") {
      args.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length) args.push(current);
  return args;
}

const SQL_SIMPLE_ESCAPES: Record<string, string> = {
  "0": "\0",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  Z: "\x1a",
  "\\": "\\",
  "'": "'",
  '"': '"',
};

function decodeSqlString(body: string, quote: string | undefined): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === "\\" && i + 1 < body.length) {
      const next = body[i + 1]!;
      if (Object.hasOwn(SQL_SIMPLE_ESCAPES, next)) {
        out += SQL_SIMPLE_ESCAPES[next];
        i += 1;
        continue;
      }
      if (next === "u") {
        const hex = body.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCodePoint(parseInt(hex, 16));
          i += 5;
          continue;
        }
      }
      if (next === "x") {
        const hex = body.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCodePoint(parseInt(hex, 16));
          i += 3;
          continue;
        }
      }
      out += ch;
      continue;
    }
    if (quote && ch === quote && body[i + 1] === quote) {
      out += quote;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function sqlLiteral(arg: SqlToken[] | undefined, source?: string): string | null {
  if (arg?.length !== 1 || arg[0]!.kind !== "string" || arg[0]!.value === "") return null;
  const token = arg[0]!;
  if (token.bodyStart === undefined || token.bodyStart - token.start !== 1) return token.value;
  const quote = source && (source[token.start] === "'" || source[token.start] === '"') ? source[token.start] : undefined;
  const decoded = decodeSqlString(token.value, quote);
  return decoded === "" ? null : decoded;
}

/**
 * `secret(scope, key)` and `try_secret(scope, key)` calls in SQL code. Both
 * arguments must be string literals per the Databricks SQL spec. Every detection
 * carries {@link SQL_PREVIEW_NOTE}.
 */
function scanSqlSecrets(view: string, document: string, lineAt: (offset: number) => number = (offset) => getStartLine(document, offset)): SecretDetection[] {
  const tokens = tokenizeSql(view);
  const detections: SecretDetection[] = [];
  tokens.forEach((token, i) => {
    const name = token.kind === "word" ? token.value.toLowerCase() : "";
    if (name !== "secret" && name !== "try_secret") return;
    if (tokens[i + 1]?.value !== "(") return;
    const [scope, key] = sqlArguments(tokens, i + 1);
    detections.push({
      line: lineAt(token.start),
      raw: getLineText(document, token.start),
      scope: sqlLiteral(scope, view),
      key: sqlLiteral(key, view),
      note: SQL_PREVIEW_NOTE,
    });
  });
  return detections;
}

const WIDGET_DEPRECATED_NOTE =
  "dbutils.widgets.getArgument() is deprecated; use dbutils.widgets.get() instead";

/** The retrieval method that produced a {@link WidgetDetection}. */
/**
 * Python: `get`, `getArgument` (deprecated) and `getAll`. SQL: a `:name` parameter
 * marker, or the legacy `${name}` reference (deprecated in DBR 15.2+).
 */
export type WidgetMethod =
  | "get"
  | "getArgument"
  | "getAll"
  | "sqlParameterMarker"
  | "sqlLegacyReference"
  | "sqlGetArgument";

/**
 * A single detected use of a Databricks widget-retrieval call within a file.
 * Covers `dbutils.widgets.get()`, `dbutils.widgets.getArgument()` (deprecated),
 * and `dbutils.widgets.getAll()` in Python files and notebooks.
 */
export interface WidgetDetection {
  /** 1-based line number where the call starts. */
  line: number;
  /** The source line on which the call appears. */
  raw: string;
  /**
   * The literal widget name when it can be determined statically, or `null`
   * when the name is a variable resolved at runtime, or when `method` is
   * `"getAll"` (which returns all widgets rather than a named one).
   */
  name: string | null;
  /** Which retrieval method was used. */
  method: WidgetMethod;
  /**
   * Optional human-readable note — present on `getArgument` detections to
   * flag that the method is deprecated.
   */
  note?: string;
  /**
   * A `getArgument(name, default)` read: when the widget isn't set it returns the default
   * instead of failing, so it never needs the task to pass the widget.
   */
  withDefault?: true;
  /**
   * A widget read in a `try` that has an `except`, or after `"<name>" in dbutils.widgets.getAll()`.
   */
  guarded?: true;
}

/**
 * Calls of the notebook's own `getArgument(...)`, written without `dbutils.widgets.`. It
 * reads a widget like `dbutils.widgets.getArgument` (live, serverless job, 2026-11-25:
 * `getArgument("region")` returned the task's base parameter, and failed with "No input
 * widget named region is defined" when it wasn't passed). Not `x.getArgument(...)`, and
 * not in a file that defines or imports its own `getArgument`.
 */
function bareGetArgumentCalls(tokens: PythonToken[]): DbutilsCall[] {
  const shadowed = tokens.some(
    (token, i) =>
      token.kind === "name" &&
      token.value === "getArgument" &&
      tokens[i - 1]?.kind === "name" &&
      ["def", "import", "as", "class"].includes(tokens[i - 1]!.value),
  ) || tokens.some((token, i) => token.kind === "name" && token.value === "getArgument" && isOp(tokens[i + 1], "=") && !isOp(tokens[i + 2], "="));
  if (shadowed) return [];
  const calls: DbutilsCall[] = [];
  tokens.forEach((token, i) => {
    if (token.kind !== "name" || token.value !== "getArgument" || isOp(tokens[i - 1], ".") || !isOp(tokens[i + 1], "(")) return;
    if (inImportList(tokens, i)) return;
    const call = readArguments(tokens, i + 1);
    if (!call) return;
    calls.push({ method: "getArgument", args: call.args, offset: token.start, end: tokens[call.close]!.end, after: call.close + 1, knownReceiver: true });
  });
  return calls;
}

/**
 * `dbutils.widgets.get(...)`, `getArgument(...)` and `getAll()` calls in Python code, and a
 * bare `getArgument(...)`. The name is the `name=` or first positional argument when it is
 * a string literal.
 */
function scanPythonWidgets(
  view: string,
  document: string,
  lineAt: (offset: number) => number = (offset) => getStartLine(document, offset),
  offsets?: Map<WidgetDetection, number>,
): WidgetDetection[] {
  const tokens = tokenizePython(view);
  return [...dbutilsCalls(tokens, "widgets", ["get", "getArgument", "getAll"]), ...bareGetArgumentCalls(tokens)]
    .sort((a, b) => a.offset - b.offset)
    .map((call) => {
      const method = call.method as WidgetMethod;
      const detection: WidgetDetection = {
        line: lineAt(call.offset),
        raw: getLineText(document, call.offset),
        // A read on something not traceable to dbutils isn't claimed as a named read,
        // but still marks the notebook as reading widgets the inspector can't check.
        name:
          method === "getAll" || !call.knownReceiver
            ? null
            : literalValue(argument(call.args, "name", 0)),
        method,
      };
      if (method === "getArgument") {
        detection.note = WIDGET_DEPRECATED_NOTE;
        // Only a second positional argument, the form checked live: it returned the default
        // when the widget wasn't set, for both spellings of the call.
        if (call.args.filter((arg) => arg.keyword === undefined).length >= 2) detection.withDefault = true;
      }
      offsets?.set(detection, call.offset);
      return detection;
    });
}

/**
 * Widgets created with a default in Python: `text`, `dropdown`, `combobox`, `multiselect`.
 * Counted whatever the receiver is: a default can only suppress a warning.
 */
function scanPythonWidgetDefaults(view: string): string[] {
  return dbutilsCalls(tokenizePython(view), "widgets", [
    "text",
    "dropdown",
    "combobox",
    "multiselect",
  ]).flatMap((call) => {
    const name = literalValue(argument(call.args, "name", 0));
    return name ? [name] : [];
  });
}

/** {@link factCreatesDynamicWidget} without a syntax tree: a widget created by a name that isn't a string literal. */
function scanCreatesDynamicWidget(view: string): boolean {
  return dbutilsCalls(tokenizePython(view), "widgets", [...WIDGET_CREATE_METHODS]).some((call) => {
    const name = argument(call.args, "name", 0);
    return name !== undefined && literalValue(name) === null;
  });
}

/** `dbutils.widgets` used as a value, not followed by a method call. */
/** Whether `tokens[index]` is a name in `from x import (a, b)`. */
function inImportList(tokens: PythonToken[], index: number): boolean {
  for (let j = index - 1; j >= 0; j--) {
    const token = tokens[j]!;
    if (token.kind === "name" && token.value === "import") return true;
    if (!(token.kind === "name" || isOp(token, ",") || isOp(token, "("))) return false;
  }
  return false;
}

function passesWidgetsObjectOffset(view: string): number | undefined {
  const tokens = tokenizePython(view);
  const names = dbutilsNames(tokens);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind !== "name") continue;
    // dbutils itself handed to other code, `run(dbutils)` or `run(dbu=dbutils)`,
    // which can read widgets where the inspector can't see.
    if (
      names.dbutils.has(token.value) &&
      !inImportList(tokens, i) &&
      !isOp(tokens[i - 1], ".") &&
      (isOp(tokens[i - 1], "(") || isOp(tokens[i - 1], ",") || (isOp(tokens[i - 1], "=") && tokens[i - 2]?.kind === "name" && (isOp(tokens[i - 3], "(") || isOp(tokens[i - 3], ",")))) &&
      (isOp(tokens[i + 1], ")") || isOp(tokens[i + 1], ","))
    ) {
      return token.start;
    }
    // `dbutils.widgets` passed on, but not `w = dbutils.widgets`, which is followed instead.
    if (
      names.dbutils.has(token.value) &&
      isOp(tokens[i + 1], ".") &&
      tokens[i + 2]?.value === "widgets" &&
      !isOp(tokens[i + 3], ".")
    ) {
      if (!names.assignedModuleOffsets.has(token.start)) return token.start;
    }
    // A variable holding dbutils.widgets, passed on: `helper(w)`.
    if (
      moduleAt(names, token.value, token.start) === "widgets" &&
      !isOp(tokens[i - 1], ".") &&
      !isOp(tokens[i + 1], ".") &&
      !isOp(tokens[i + 1], "=")
    ) {
      return token.start;
    }
  }
  return undefined;
}

function passesWidgetsObject(view: string): boolean {
  return passesWidgetsObjectOffset(view) !== undefined;
}

const WIDGET_NAME = /^[A-Za-z_]\w*$/;
const LEGACY_NOTE = "${param} is deprecated in Databricks Runtime 15.2 and above; use :param";
// Keywords after which an expression starts, so a `:name` there is a parameter.
// After any other word (a column, a function's result) a colon is a JSON path.
const EXPRESSION_START_KEYWORDS = new Set([
  "ALL", "AND", "ANY", "AS", "BETWEEN", "BY", "CASE", "COMMENT", "DATE", "DECLARE",
  "DEFAULT", "DISTINCT", "ELSE", "ELSEIF", "ESCAPE", "EXCEPT", "EXECUTE", "EXISTS", "FROM",
  "GROUP", "HAVING", "IF", "ILIKE", "IMMEDIATE", "IN", "INTERSECT", "INTERVAL", "INTO",
  "IS", "JOIN", "LIKE", "LIMIT", "LOCATION", "MINUS", "NOT", "OFFSET", "ON", "OPTIONS",
  "OR", "ORDER", "PARTITION", "QUALIFY", "REGEXP", "RETURN", "RLIKE", "SELECT", "SET",
  "SOME", "TABLE", "TBLPROPERTIES", "THEN", "TIMESTAMP", "TIMESTAMP_NTZ", "TO", "UNION",
  "USING", "VALUES", "VAR", "VARIABLE", "WHEN", "WHERE", "WITH",
]);

/** Words of the list above that are also ordinary column names: a value follows them only as a clause (`LOCATION :path`). */
const KEYWORD_COLUMNS = new Set(["COMMENT", "DATE", "LOCATION", "OPTIONS", "TIMESTAMP", "TIMESTAMP_NTZ"]);
/** Words before a column in the part of a statement that has those clauses. `SET` isn't here: `ALTER TABLE t SET LOCATION :path`. */
const BEFORE_COLUMN = new Set(["AND", "BY", "DISTINCT", "ELSE", "RETURN", "THEN", "WHEN"]);

const isAfterDot = (tokens: readonly SqlToken[], index: number) => tokens[index - 1]?.kind === "op" && tokens[index - 1]!.value === ".";

/**
 * Whether a token is in the part of a `CREATE`, `ALTER` or `REPLACE TABLE` statement that says what
 * to make, before the query it may end with. Looks back for the word that decides, past anything
 * in brackets that are closed by then.
 */
function isInDefinition(tokens: readonly SqlToken[], index: number): boolean {
  let closed = 0;
  for (let i = index - 1; i >= 0; i--) {
    const { kind, value } = tokens[i]!;
    if (kind === "op") {
      if (value === ";") return false;
      if (value === ")") closed++;
      else if (value === "(" && closed > 0) closed--;
    } else if (kind === "word" && closed === 0 && !isAfterDot(tokens, i)) {
      const word = value.toUpperCase();
      if (word === "SELECT" || word === "WHERE" || word === "MERGE") return false;
      if (word === "CREATE" || word === "ALTER" || (word === "REPLACE" && tokens[i + 1]?.value.toUpperCase() === "TABLE")) return true;
    }
  }
  return false;
}

/**
 * Whether a keyword is a column here, so the `:` after it is a JSON path (#1382): any of them
 * after a dot (`e.location:city`), and the ones in {@link KEYWORD_COLUMNS} everywhere but as a
 * clause of a definition (#1399). Checked on a serverless SQL warehouse, 2026-12-30: all 57
 * keywords after a dot, and those six in 80 statements, two runs each.
 */
function isKeywordColumn(tokens: readonly SqlToken[], index: number): boolean {
  const token = tokens[index];
  const before = tokens[index - 1];
  if (token?.kind !== "word") return false;
  if (isAfterDot(tokens, index)) return true;
  if (!KEYWORD_COLUMNS.has(token.value.toUpperCase())) return false;
  if (!isInDefinition(tokens, index)) return true;
  // `GENERATED ALWAYS AS (location:city)`, and not `y INT COMMENT :text`.
  return before?.kind === "op" ? ["(", ",", "="].includes(before.value) : before?.kind === "word" && BEFORE_COLUMN.has(before.value.toUpperCase());
}

/** Whether a token ends an expression, so a `:` after it is a JSON path (`details :a.b`). */
function endsExpression(token: SqlToken): boolean {
  if (token.kind === "word") return !EXPRESSION_START_KEYWORDS.has(token.value.toUpperCase());
  if (token.kind === "op") return token.value === ")" || token.value === "]";
  return true;
}

/**
 * Widget reads and defaults in SQL code
 * (https://docs.databricks.com/aws/en/notebooks/widgets):
 *
 * - `:name` parameter markers, where an expression starts: after `=`, `(`, `,` or a
 *   keyword such as `WHERE` or `LIMIT`, and in `IDENTIFIER(:name)`. Not `::` casts, and
 *   not JSON paths, where the colon follows an expression (`raw:owner`, `details :a.b`)
 *   or the name continues with `.` or `[`. Not a type's fields either (`STRUCT<date:STRING>`).
 * - Legacy `${name}` references, in code, strings or backtick identifiers.
 * - `CREATE WIDGET TEXT|DROPDOWN|COMBOBOX|MULTISELECT name DEFAULT ...` sets a default.
 */
function scanSqlWidgets(
  view: string,
  document: string,
  lineAt: (offset: number) => number = (offset) => getStartLine(document, offset),
  offsets?: Map<WidgetDetection, number>,
): { reads: WidgetDetection[]; defaults: string[]; createLines: Map<string, number>; createOffsets: Map<string, number> } {
  const tokens = tokenizeSql(view);
  const reads: WidgetDetection[] = [];
  const legacy: WidgetDetection[] = [];
  const defaults: string[] = [];
  const createLines = new Map<string, number>();
  const createOffsets = new Map<string, number>();
  const pushRead = (target: WidgetDetection[], offset: number, fields: Omit<WidgetDetection, "line" | "raw">) => {
    const detection: WidgetDetection = {
      line: lineAt(offset),
      raw: getLineText(document, offset),
      ...fields,
    };
    offsets?.set(detection, offset);
    target.push(detection);
  };

  // How many `STRUCT<`, `ARRAY<` and `MAP<` are open at this token.
  let openTypes = 0;
  tokens.forEach((token, i) => {
    const previous = tokens[i - 1];
    const next = tokens[i + 1];
    if (token.kind === "op" && token.value === "<" && previous?.kind === "word" && /^(STRUCT|ARRAY|MAP)$/i.test(previous.value)) openTypes++;
    if (token.kind === "op" && token.value === ">" && openTypes > 0) openTypes--;
    if (token.kind === "op" && token.value === ":") {
      const afterName = tokens[i + 2];
      // OF alone can be a column name (of:field is JSON extraction). Recognize
      // the confirmed time-travel clause without turning every OF into a keyword.
      const versionAsOf = ["VERSION", "AS", "OF"].every((word, offset) => {
        const before = tokens[i - 3 + offset];
        return before?.kind === "word" && before.value.toUpperCase() === word;
      });
      // `date` in STRUCT<id:INT, date:STRING> is a field's name there, not the keyword.
      const beforeName = tokens[i - 2];
      const isTypeField = openTypes > 0 && previous?.kind === "word" && beforeName?.kind === "op" && (beforeName.value === "<" || beforeName.value === ",");
      const isJsonPath =
        (previous !== undefined && (endsExpression(previous) || isKeywordColumn(tokens, i - 1)) && !versionAsOf) ||
        (afterName?.kind === "op" && (afterName.value === "." || afterName.value === "[") && afterName.start === next?.end);
      if (!isJsonPath && !isTypeField && next?.kind === "word" && next.start === token.end && WIDGET_NAME.test(next.value)) {
        pushRead(reads, token.start, { name: next.value, method: "sqlParameterMarker" });
      }
    }
    // Deprecated `getArgument('name')`, which reads a widget from SQL.
    if (token.kind === "word" && token.value.toLowerCase() === "getargument" && next?.value === "(") {
      const name = sqlLiteral(sqlArguments(tokens, i + 1)[0], view);
      pushRead(reads, token.start, {
        name,
        method: "sqlGetArgument",
        note: "getArgument() is deprecated; use :param",
      });
    }
    if (token.kind === "legacy_reference" && WIDGET_NAME.test(token.value)) {
      pushRead(legacy, token.start, { name: token.value, method: "sqlLegacyReference", note: LEGACY_NOTE });
    }
    if (token.kind === "string" || token.kind === "quoted_identifier") {
      for (const reference of legacyReferencesInString(token)) {
        if (!WIDGET_NAME.test(reference.name)) continue;
        pushRead(legacy, reference.offset, { name: reference.name, method: "sqlLegacyReference", note: LEGACY_NOTE });
      }
    }
    if (
      token.kind === "word" &&
      token.value.toUpperCase() === "CREATE" &&
      next?.kind === "word" &&
      next.value.toUpperCase() === "WIDGET" &&
      /^(TEXT|DROPDOWN|COMBOBOX|MULTISELECT)$/i.test(tokens[i + 2]?.value ?? "")
    ) {
      const name = tokens[i + 3];
      if ((name?.kind === "word" || name?.kind === "quoted_identifier") && WIDGET_NAME.test(name.value)) {
        defaults.push(name.value);
        // Document line and offset (not JSON line in .ipynb), so %run and cell order compare reliably.
        if (!createLines.has(name.value)) createLines.set(name.value, getStartLine(document, name.start));
        if (!createOffsets.has(name.value)) createOffsets.set(name.value, name.start);
      }
    }
  });

  const byPosition = (a: WidgetDetection, b: WidgetDetection) =>
    a.line - b.line || (offsets?.get(a) ?? 0) - (offsets?.get(b) ?? 0);
  legacy.sort(byPosition);
  return { reads: [...reads, ...legacy].sort(byPosition), defaults, createLines, createOffsets };
}

function byLine<T extends { line: number }>(a: T, b: T): number {
  return a.line - b.line;
}

/**
 * Scans a local file for secret-access calls and returns one
 * {@link SecretDetection} per call found in executable code.
 *
 * | Code                  | Detected call                          |
 * |-----------------------|----------------------------------------|
 * | Python (`.py`, `.ipynb`, `%python` cells) | `dbutils.secrets.get()`, `.getBytes()`, `.list()` |
 * | SQL (`.sql`, `%sql` cells)                | `secret()`, `try_secret()`             |
 *
 * Notebooks are read cell by cell in each cell's language, so a `%sql` cell in a
 * Python notebook is read as SQL. Jupyter findings use lines in the notebook JSON file.
 *
 * `null` on `scope` or `key` means that argument is not a string literal.
 * SQL detections always carry a `note` marking the preview status.
 */
export async function detectSecretInNotebook(
  filePath: string,
  fileTypeHint?: "sql" | "python" | "notebook",
): Promise<SecretDetection[]> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const lineAt = (offset: number) => sourceLineAt(views, offset);
  const facts = await factsFor(filePath, views, fileTypeHint);
  return [
    ...(facts ? factSecrets(facts, views.document, lineAt) : scanPythonSecrets(views.python, views.document, lineAt)),
    ...scanSqlSecrets(views.sql, views.document, lineAt),
  ].sort(byLine);
}

/**
 * Scans a local file for widget reads and returns one {@link WidgetDetection} per
 * read found in executable code: `dbutils.widgets.get()`, `.getArgument()` and
 * `.getAll()` in Python, `:name` and legacy `${name}` in SQL.
 *
 * `null` on `name` means the argument is not a string literal, or the method is
 * `getAll` (which retrieves every widget, not a named one).
 */
export async function detectWidgetsInFile(
  filePath: string,
  fileTypeHint?: "sql" | "python" | "notebook",
): Promise<WidgetDetection[]> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const lineAt = (offset: number) => sourceLineAt(views, offset);
  const facts = await factsFor(filePath, views, fileTypeHint);
  return [
    ...(facts ? factWidgets(facts, views.document, lineAt) : scanPythonWidgets(views.python, views.document, lineAt)),
    ...scanSqlWidgets(views.sql, views.document, lineAt).reads,
  ].sort(byLine);
}

/** A dotted name written in code, such as `workspace.sales.orders`, split into its parts. */
export interface QualifiedName {
  parts: string[];
  line: number;
  /** True when extracted from a SQL string literal. */
  fromString?: true;
}

const DOTTED_IN_TEXT = /[A-Za-z_`][\w`]*(?:\.[A-Za-z_`][\w`]*)+/g;

/** Unambiguous file extensions skipped when matching dotted names inside string literals. */
export const FILE_EXTENSIONS = new Set([
  "csv", "parquet", "json", "jsonl", "ndjson", "avro", "orc", "txt", "tsv", "xml",
  "yml", "yaml", "py", "pyc", "ipynb", "sql", "scala", "sh", "md", "log",
  "zip", "gz", "bz2", "xz", "tar", "whl", "jar", "egg", "xlsx", "xls", "pdf",
  "toml", "ini", "cfg", "conf", "properties", "pkl", "pickle", "feather", "arrow",
  "ipc", "lance", "h5", "hdf5", "onnx", "safetensors", "bin", "html", "css",
  "js", "ts", "png", "jpg", "jpeg", "svg", "sqlite", "db",
]);

const DOMAIN_TLDS = new Set(["com", "org", "net", "edu", "gov"]);
const URL_SCHEME_PREFIX = /^(?:https?|s3|abfss|gs|wasbs):\/\/|^dbfs:\//i;
const URL_CUE_IN_TOKEN = /:\/\/|[/?#]|:\d+|^www\./i;

function isUrlOrFilePathMatch(text: string, index: number, end: number, parts: string[]): boolean {
  const prev = index > 0 ? text[index - 1]! : "";
  const next = end < text.length ? text[end]! : "";
  if (prev !== "" && "/\\:@".includes(prev)) return true;
  if (next !== "" && "/\\:?#".includes(next)) return true;

  let tokenStart = index;
  while (tokenStart > 0 && !/\s/.test(text[tokenStart - 1]!)) tokenStart -= 1;
  let tokenEnd = end;
  while (tokenEnd < text.length && !/\s/.test(text[tokenEnd]!)) tokenEnd += 1;
  const wordToken = text.slice(tokenStart, tokenEnd);

  const scheme = URL_SCHEME_PREFIX.exec(wordToken);
  if (scheme) {
    const afterScheme = tokenStart + scheme[0].length;
    let authorityEnd = tokenEnd;
    for (let k = afterScheme; k < tokenEnd; k++) {
      if ("/?#".includes(text[k]!)) {
        authorityEnd = k;
        break;
      }
    }
    if (index >= afterScheme && end <= authorityEnd) return true;
  }

  const last = parts[parts.length - 1]!.toLowerCase();
  if (FILE_EXTENSIONS.has(last)) return true;
  if (DOMAIN_TLDS.has(last) && (parts[0]!.toLowerCase() === "www" || URL_CUE_IN_TOKEN.test(wordToken))) {
    return true;
  }
  return false;
}

/** The dotted names inside a string's text (`"SELECT * FROM main.sales.orders"`). */
function dottedNamesIn(text: string, offset: number, document: string, lineAt: (offset: number) => number = (at) => getStartLine(document, at)): QualifiedName[] {
  const found: QualifiedName[] = [];
  for (const match of text.matchAll(DOTTED_IN_TEXT)) {
    const index = match.index!;
    const end = index + match[0].length;
    const parts = match[0].split(".").map((part) => part.replace(/`/g, ""));
    if (isUrlOrFilePathMatch(text, index, end, parts)) continue;
    found.push({
      parts,
      line: lineAt(offset + index),
      fromString: true,
    });
  }
  return found;
}

const NON_ALIAS_SQL_KEYWORDS = new Set([
  "WHERE", "ON", "USING", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS",
  "NATURAL", "LATERAL", "GROUP", "ORDER", "HAVING", "QUALIFY", "LIMIT", "OFFSET",
  "FETCH", "UNION", "INTERSECT", "EXCEPT", "SET", "VALUES", "SELECT", "WHEN",
  "THEN", "ELSE", "END", "AS", "PIVOT", "UNPIVOT", "TABLESAMPLE", "WINDOW",
  "CLUSTER", "DISTRIBUTE", "SORT", "FOR", "AT", "ASOF", "MATCHED", "NOT",
  "AND", "OR", "INTO", "SEMI", "ANTI", "OUTER", "WITH", "RETURNING",
]);

const TABLE_POSITION_MODIFIERS = new Set([
  "TABLE", "IF", "NOT", "EXISTS", "LATERAL", "ONLY", "DETAIL", "HISTORY", "EXTENDED", "FORMATTED",
]);

const SQL_CLAUSE_ENDERS = new Set([
  "WHERE", "GROUP", "ORDER", "HAVING", "QUALIFY", "LIMIT", "OFFSET", "FETCH",
  "UNION", "INTERSECT", "EXCEPT", "SET", "VALUES", "SELECT", "WINDOW",
  "CLUSTER", "DISTRIBUTE", "SORT", "RETURNING",
]);

function readSqlTableRefEnd(tokens: readonly SqlToken[], start: number): number {
  let i = start;
  const consumeSegment = (at: number): number => {
    const tok = tokens[at];
    if (!tok) return -1;
    if (tok.kind === "word" || tok.kind === "quoted_identifier" || tok.kind === "legacy_reference") return at;
    if (tok.kind === "op" && tok.value === "{") {
      let depth = 0;
      for (let k = at; k < tokens.length; k++) {
        if (tokens[k]!.kind === "op" && tokens[k]!.value === "{") depth += 1;
        else if (tokens[k]!.kind === "op" && tokens[k]!.value === "}") {
          depth -= 1;
          if (depth === 0) return k;
        }
      }
    }
    return -1;
  };
  let end = consumeSegment(i);
  if (end === -1) return -1;
  i = end;
  while (tokens[i + 1]?.kind === "op" && tokens[i + 1]!.value === ".") {
    const nextEnd = consumeSegment(i + 2);
    if (nextEnd === -1) break;
    i = nextEnd;
  }
  return i;
}

interface SqlAnalysisFrame {
  inFromList: boolean;
  expectingTable: boolean;
  aliasAllowed: boolean;
  inFunctionCall: boolean;
  withState: "none" | "expectName" | "afterName" | "afterAs" | "afterBody";
  isCteBody: boolean;
  openedAsTableExpr: boolean;
  openedAliasAllowed: boolean;
  afterTableExpr: boolean;
  sawAsAfterTable: boolean;
  /** The table just read after FROM/JOIN/USING, until an alias follows it or not. */
  lastTable?: { name: string; aliased: boolean } | undefined;
}

function newSqlFrame(): SqlAnalysisFrame {
  return {
    inFromList: false,
    expectingTable: false,
    aliasAllowed: false,
    inFunctionCall: false,
    withState: "none",
    isCteBody: false,
    openedAsTableExpr: false,
    openedAliasAllowed: false,
    afterTableExpr: false,
    sawAsAfterTable: false,
  };
}

function analyzeSqlStatement(tokens: readonly SqlToken[]): {
  aliases: Set<string>;
  tablePositions: Set<number>;
  unaliasedTables: Set<string>;
} {
  const aliases = new Set<string>();
  const tablePositions = new Set<number>();
  const tableRefs: Array<{ name: string; aliased: boolean }> = [];
  const stack: SqlAnalysisFrame[] = [newSqlFrame()];
  const top = () => stack[stack.length - 1]!;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const frame = top();

    if (token.kind === "op" && token.value === "(") {
      const prev = tokens[i - 1];
      if (frame.withState === "afterAs") {
        const nextFrame = newSqlFrame();
        nextFrame.isCteBody = true;
        stack.push(nextFrame);
        continue;
      }
      if (frame.withState === "afterName") {
        stack.push(newSqlFrame());
        continue;
      }
      const next = tokens[i + 1];
      const isSubqueryStart = next?.kind === "word" && /^(SELECT|WITH|VALUES)$/i.test(next.value);
      const nextFrame = newSqlFrame();
      if (frame.expectingTable) {
        nextFrame.openedAsTableExpr = true;
        nextFrame.openedAliasAllowed = frame.aliasAllowed;
        // A subquery in table position: its alias is not the previous table's.
        frame.lastTable = undefined;
      } else if (frame.afterTableExpr) {
        nextFrame.openedAsTableExpr = true;
        nextFrame.openedAliasAllowed = true;
        nextFrame.inFunctionCall = !isSubqueryStart;
      } else {
        nextFrame.inFunctionCall =
          !isSubqueryStart &&
          prev?.kind === "word" &&
          !NOT_A_FUNCTION.has(prev.value.toUpperCase());
      }
      frame.expectingTable = false;
      frame.aliasAllowed = false;
      frame.afterTableExpr = false;
      frame.sawAsAfterTable = false;
      stack.push(nextFrame);
      continue;
    }

    if (token.kind === "op" && token.value === ")") {
      if (stack.length > 1) {
        const closed = stack.pop()!;
        const parent = top();
        if (closed.isCteBody) {
          parent.withState = "afterBody";
        } else if (closed.openedAsTableExpr && closed.openedAliasAllowed) {
          parent.afterTableExpr = true;
          parent.sawAsAfterTable = false;
        }
      }
      continue;
    }

    if (token.kind === "op" && token.value === ",") {
      if (frame.withState === "afterBody") {
        frame.withState = "expectName";
        continue;
      }
      if (frame.inFromList) {
        frame.expectingTable = true;
        frame.aliasAllowed = true;
        frame.afterTableExpr = false;
        frame.sawAsAfterTable = false;
        continue;
      }
      frame.expectingTable = false;
      frame.aliasAllowed = false;
      frame.afterTableExpr = false;
      frame.sawAsAfterTable = false;
      continue;
    }

    if (frame.withState !== "none") {
      if (frame.withState === "expectName") {
        if (token.kind === "word" && token.value.toUpperCase() === "RECURSIVE") continue;
        if (token.kind === "word" || token.kind === "quoted_identifier") {
          aliases.add(token.value.toLowerCase());
          frame.withState = "afterName";
          continue;
        }
        frame.withState = "none";
      } else if (frame.withState === "afterName") {
        if (token.kind === "word" && token.value.toUpperCase() === "AS") {
          frame.withState = "afterAs";
          continue;
        }
        frame.withState = "none";
      } else if (frame.withState === "afterAs") {
        if (
          token.kind === "word" &&
          (token.value.toUpperCase() === "NOT" || token.value.toUpperCase() === "MATERIALIZED")
        ) {
          continue;
        }
        frame.withState = "none";
      } else if (frame.withState === "afterBody") {
        frame.withState = "none";
      }
    }

    if (frame.sawAsAfterTable) {
      frame.sawAsAfterTable = false;
      frame.afterTableExpr = false;
      if (token.kind === "word" || token.kind === "quoted_identifier") {
        const upper = token.value.toUpperCase();
        if (token.kind === "quoted_identifier" || (!NON_ALIAS_SQL_KEYWORDS.has(upper) && upper !== "OF")) {
          aliases.add(token.value.toLowerCase());
          if (frame.lastTable) frame.lastTable.aliased = true;
          continue;
        }
      }
    }

    if (frame.afterTableExpr) {
      if (token.kind === "word" && token.value.toUpperCase() === "AS") {
        frame.sawAsAfterTable = true;
        continue;
      }
      if (token.kind === "word" || token.kind === "quoted_identifier") {
        const upper = token.value.toUpperCase();
        const nextUpper = tokens[i + 1]?.kind === "word" ? tokens[i + 1]!.value.toUpperCase() : "";
        if ((upper === "TIMESTAMP" || upper === "VERSION") && nextUpper === "AS") {
          frame.afterTableExpr = false;
          continue;
        }
        if (token.kind === "quoted_identifier" || !NON_ALIAS_SQL_KEYWORDS.has(upper)) {
          aliases.add(token.value.toLowerCase());
          if (frame.lastTable) frame.lastTable.aliased = true;
          frame.afterTableExpr = false;
          continue;
        }
      }
      frame.afterTableExpr = false;
    }

    if (frame.expectingTable) {
      if (token.kind === "word") {
        const upper = token.value.toUpperCase();
        if (TABLE_POSITION_MODIFIERS.has(upper)) continue;
        if (upper === "SELECT" || upper === "WITH" || upper === "VALUES") {
          frame.expectingTable = false;
          frame.aliasAllowed = false;
        }
      }
      if (frame.expectingTable) {
        const refEnd = readSqlTableRefEnd(tokens, i);
        if (refEnd !== -1) {
          for (let k = i; k <= refEnd; k++) tablePositions.add(k);
          const allowAlias = frame.aliasAllowed;
          const last = tokens[refEnd]!;
          frame.lastTable = undefined;
          if (allowAlias && (last.kind === "word" || last.kind === "quoted_identifier")) {
            frame.lastTable = { name: last.value.toLowerCase(), aliased: false };
            tableRefs.push(frame.lastTable);
          }
          frame.expectingTable = false;
          frame.aliasAllowed = false;
          if (allowAlias) {
            frame.afterTableExpr = true;
            frame.sawAsAfterTable = false;
          }
          i = refEnd;
          continue;
        }
        frame.expectingTable = false;
        frame.aliasAllowed = false;
      }
    }

    if (token.kind !== "word") continue;
    const upper = token.value.toUpperCase();
    const prevWord = tokens[i - 1]?.kind === "word" ? tokens[i - 1]!.value.toUpperCase() : "";

    if (upper === "WITH" && isWithCteStart(tokens, i)) {
      frame.withState = "expectName";
      continue;
    }
    if (upper === "FROM" && prevWord !== "DISTINCT" && !frame.inFunctionCall) {
      frame.inFromList = true;
      frame.expectingTable = true;
      frame.aliasAllowed = true;
      continue;
    }
    if (upper === "JOIN") {
      frame.inFromList = true;
      frame.expectingTable = true;
      frame.aliasAllowed = true;
      continue;
    }
    if (upper === "USING") {
      const next = tokens[i + 1];
      const nextInside = tokens[i + 2];
      const isJoinColumnList =
        next?.kind === "op" &&
        next.value === "(" &&
        !(nextInside?.kind === "word" && /^(SELECT|WITH|VALUES)$/i.test(nextInside.value));
      if (!isJoinColumnList) {
        frame.expectingTable = true;
        frame.aliasAllowed = true;
      }
      continue;
    }
    if (upper === "INTO" && (prevWord === "INSERT" || prevWord === "MERGE")) {
      frame.expectingTable = true;
      frame.aliasAllowed = prevWord === "MERGE";
      continue;
    }
    if (upper === "UPDATE" && prevWord !== "THEN") {
      frame.expectingTable = true;
      frame.aliasAllowed = true;
      continue;
    }
    if (
      upper === "TABLE" ||
      upper === "DESCRIBE" ||
      upper === "TRUNCATE" ||
      upper === "OPTIMIZE" ||
      upper === "VACUUM" ||
      upper === "ANALYZE" ||
      upper === "REFRESH"
    ) {
      frame.expectingTable = true;
      frame.aliasAllowed = false;
      continue;
    }
    if (SQL_CLAUSE_ENDERS.has(upper)) {
      frame.inFromList = false;
      frame.expectingTable = false;
      frame.aliasAllowed = false;
      continue;
    }
    if (upper === "ON" || upper === "WHEN" || upper === "PIVOT" || upper === "UNPIVOT" || upper === "TABLESAMPLE" || upper === "LATERAL") {
      frame.expectingTable = false;
      frame.aliasAllowed = false;
      if (upper === "LATERAL") frame.inFromList = false;
    }
  }

  const unaliasedTables = new Set(tableRefs.filter((ref) => !ref.aliased).map((ref) => ref.name));
  return { aliases, tablePositions, unaliasedTables };
}

function isWithCteStart(tokens: readonly SqlToken[], withIndex: number): boolean {
  let idx = withIndex + 1;
  if (tokens[idx]?.kind === "word" && tokens[idx]!.value.toUpperCase() === "RECURSIVE") idx += 1;
  const name = tokens[idx];
  if (!name || (name.kind !== "word" && name.kind !== "quoted_identifier")) return false;
  idx += 1;
  if (tokens[idx]?.kind === "op" && tokens[idx]!.value === "(") {
    let depth = 0;
    while (idx < tokens.length) {
      if (tokens[idx]!.kind === "op" && tokens[idx]!.value === "(") depth += 1;
      else if (tokens[idx]!.kind === "op" && tokens[idx]!.value === ")") {
        depth -= 1;
        if (depth === 0) {
          idx += 1;
          break;
        }
      }
      idx += 1;
    }
  }
  if (tokens[idx]?.kind !== "word" || tokens[idx]!.value.toUpperCase() !== "AS") return false;
  idx += 1;
  if (tokens[idx]?.kind === "word" && tokens[idx]!.value.toUpperCase() === "NOT") idx += 1;
  if (tokens[idx]?.kind === "word" && tokens[idx]!.value.toUpperCase() === "MATERIALIZED") idx += 1;
  return tokens[idx]?.kind === "op" && tokens[idx]!.value === "(";
}

function splitSqlStatements(tokens: readonly SqlToken[]): SqlToken[][] {
  const statements: SqlToken[][] = [];
  let current: SqlToken[] = [];
  for (const token of tokens) {
    if (token.kind === "op" && token.value === ";") {
      if (current.length > 0) {
        statements.push(current);
        current = [];
      }
      continue;
    }
    current.push(token);
  }
  if (current.length > 0) statements.push(current);
  return statements;
}

/** Declared table aliases and CTE names per semicolon-delimited SQL statement. */
export function sqlAliasesByStatement(tokens: readonly SqlToken[]): Set<string>[] {
  return splitSqlStatements(tokens).map((statement) => analyzeSqlStatement(statement).aliases);
}

function collectSqlQualifiedNames(
  tokens: readonly SqlToken[],
  document: string,
  lineAt: (offset: number) => number,
): QualifiedName[] {
  const names: QualifiedName[] = [];
  for (const statement of splitSqlStatements(tokens)) {
    const { aliases, tablePositions, unaliasedTables } = analyzeSqlStatement(statement);
    for (let i = 0; i < statement.length; i++) {
      const token = statement[i]!;
      if (token.kind === "string") {
        names.push(...dottedNamesIn(token.value, token.bodyStart ?? token.start, document, lineAt));
        continue;
      }
      if (token.kind !== "word" && token.kind !== "quoted_identifier") continue;
      // A run of identifiers joined by dots with nothing between them: a.b, `a`.b.c
      const parts = [token.value];
      const quoted = [token.kind === "quoted_identifier"];
      let j = i;
      while (statement[j + 1]?.value === "." && statement[j + 1]!.kind === "op" && statement[j + 1]!.start === statement[j]!.end) {
        const next = statement[j + 2];
        if (!next || (next.kind !== "word" && next.kind !== "quoted_identifier") || next.start !== statement[j + 1]!.end) break;
        parts.push(next.value);
        quoted.push(next.kind === "quoted_identifier");
        j += 2;
      }
      if (parts.length > 1) {
        const prevTok = statement[i - 1];
        const nextTok = statement[j + 1];
        const hasAdjacentDelimiter =
          (prevTok?.kind === "op" && prevTok.end === token.start && "/\\:@".includes(prevTok.value)) ||
          (nextTok?.kind === "op" && nextTok.start === statement[j]!.end && "/\\:?#".includes(nextTok.value));
        const isWwwDomain =
          !quoted.some(Boolean) &&
          parts[0]!.toLowerCase() === "www" &&
          DOMAIN_TLDS.has(parts[parts.length - 1]!.toLowerCase());
        // `sales.region` after `FROM other.schema.sales` with no alias: SQL reads `sales` as that table (#999).
        // `sales.fn(x)` is still a function in schema `sales`: a column can't be called.
        const first = parts[0]!.toLowerCase();
        const isCall = nextTok?.value === "(" && nextTok.kind !== "string";
        const isAliasedColumn = !tablePositions.has(i) &&
          (aliases.has(first) || (parts.length === 2 && !isCall && unaliasedTables.has(first)));
        if (!hasAdjacentDelimiter && !isWwwDomain && !isAliasedColumn) {
          names.push({
            parts,
            line: lineAt(token.start),
          });
        }
      }
      i = j;
    }
  }
  return names;
}

/**
 * Dotted names in SQL files and SQL notebook cells, for schema rename checks.
 * Python strings are outside this check's coverage, including SQL passed to spark.sql.
 */
/**
 * The parameters a file's SQL uses in a schema's place (#1000), from a closed list of forms:
 * `IDENTIFIER(...)` whose `:name` or `{{name}}` lands in the schema part once its strings are
 * joined (`IDENTIFIER(:s || '.orders')`, `IDENTIFIER('main.' || :s || '.orders')`), after
 * `SCHEMA`/`DATABASE` or a bare `USE` (`USE SCHEMA IDENTIFIER(:s)`), and the same places for a
 * legacy `${name}` written as part of a dotted name (`${s}.orders`). Python is not read.
 */
export function sqlSchemaParameters(tokens: readonly SqlToken[]): string[] {
  const found = new Set<string>();
  type Piece = { text: string } | { parameter: string };
  // Which part is the schema, given how many parts the name has and what comes before it.
  const schemaIndex = (count: number, at: number): number => {
    // `CREATE SCHEMA IF NOT EXISTS x`, `DROP SCHEMA IF EXISTS x`: the word before the clause.
    let back = at - 1;
    while (tokens[back]?.kind === "word" && /^(IF|NOT|EXISTS)$/i.test(tokens[back]!.value)) back--;
    const before = tokens[back];
    const word = before?.kind === "word" ? before.value.toUpperCase() : "";
    const schemaObject = word === "SCHEMA" || word === "DATABASE" || word === "USE";
    if (schemaObject) return count === 1 ? 0 : count === 2 ? 1 : -1;
    return count === 3 ? 1 : count === 2 ? 0 : -1;
  };
  const mark = (pieces: Piece[], at: number) => {
    // Join the pieces, then split on dots: a part that is one parameter alone is that part.
    const parts: Piece[][] = [[]];
    for (const piece of pieces) {
      if ("parameter" in piece) { parts[parts.length - 1]!.push(piece); continue; }
      const chunks = piece.text.split(".");
      chunks.forEach((chunk, k) => {
        if (k > 0) parts.push([]);
        if (chunk !== "") parts[parts.length - 1]!.push({ text: chunk });
      });
    }
    const index = schemaIndex(parts.length, at);
    const part = parts[index];
    if (part?.length === 1 && "parameter" in part[0]!) found.add(part[0].parameter);
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === "word" && token.value.toUpperCase() === "IDENTIFIER" && tokens[i + 1]?.value === "(") {
      const pieces: Piece[] = [];
      let k = i + 2;
      let ok = true;
      // `IDENTIFIER(concat(a, b))` joins its arguments like `a || b`.
      const concat = tokens[k]?.kind === "word" && tokens[k]!.value.toLowerCase() === "concat" && tokens[k + 1]?.value === "(";
      if (concat) k += 2;
      for (;;) {
        const t = tokens[k];
        if (t?.kind === "string") { pieces.push({ text: t.value }); k += 1; }
        else if (t?.kind === "op" && t.value === ":" && tokens[k + 1]?.kind === "word" && tokens[k + 1]!.start === t.end) {
          pieces.push({ parameter: tokens[k + 1]!.value }); k += 2;
        } else if (t?.value === "{" && tokens[k + 1]?.value === "{" && tokens[k + 2]?.kind === "word" && tokens[k + 3]?.value === "}" && tokens[k + 4]?.value === "}") {
          pieces.push({ parameter: tokens[k + 2]!.value }); k += 5;
        } else { ok = false; break; }
        if (tokens[k]?.value === ")") {
          if (concat && tokens[k + 1]?.value !== ")") ok = false;
          break;
        }
        if (concat && tokens[k]?.value === ",") { k += 1; continue; }
        if (!concat && tokens[k]?.value === "|" && tokens[k + 1]?.value === "|" && tokens[k + 1]!.start === tokens[k]!.end) { k += 2; continue; }
        ok = false;
        break;
      }
      if (ok && pieces.length > 0) mark(pieces, i);
      continue;
    }
    // `${s}.orders`, `main.${s}.orders`: a dotted name with a legacy reference in it.
    if (token.kind === "legacy_reference" || token.kind === "word" || token.kind === "quoted_identifier") {
      const previous = tokens[i - 1];
      if (previous?.value === "." && previous.end === token.start) continue;
      const pieces: Piece[] = [];
      let k = i;
      for (;;) {
        const t = tokens[k]!;
        pieces.push(t.kind === "legacy_reference" ? { parameter: t.value.trim() } : { text: t.value.replace(/\./g, "_") });
        const dot = tokens[k + 1];
        const next = tokens[k + 2];
        if (dot?.value !== "." || dot.start !== t.end || !next || next.start !== dot.end ||
          (next.kind !== "word" && next.kind !== "quoted_identifier" && next.kind !== "legacy_reference")) break;
        pieces.push({ text: "." });
        k += 2;
      }
      if (pieces.some((piece) => "parameter" in piece) && (pieces.length > 1 || schemaIndex(1, i) === 0)) mark(pieces, i);
      i = k;
    }
  }
  return [...found];
}

/** {@link sqlSchemaParameters} for a file's SQL. */
export async function detectSchemaParametersInFile(filePath: string, fileTypeHint?: "sql" | "python" | "notebook"): Promise<string[]> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  return sqlSchemaParameters(tokenizeSql(views.sql));
}

export async function detectQualifiedNamesInFile(
  filePath: string,
  fileTypeHint?: "sql" | "python" | "notebook",
): Promise<QualifiedName[]> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const lineAt = (offset: number) => sourceLineAt(views, offset);
  return collectSqlQualifiedNames(tokenizeSql(views.sql), views.document, lineAt).sort(byLine);
}

/**
 * The named parameter markers (`:name`) a SQL file run by a SQL file task reads, in order,
 * one per marker. The task's `sql_task.parameters` and the job's parameters fill them; one
 * neither passes fails the run with UNBOUND_SQL_PARAMETER (tested on a serverless SQL
 * warehouse, CLI v1.24.0, issue 234). Not casts (`x::int`), JSON paths, comments or
 * strings, and not legacy `${name}` text, which this check has not tested.
 */
export async function detectSqlParameterMarkersInFile(filePath: string): Promise<Array<{ name: string; line: number }>> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), "sql");
  return scanSqlWidgets(views.sql, views.document, (offset) => sourceLineAt(views, offset))
    .reads.filter((read) => read.method === "sqlParameterMarker" && read.name)
    .map((read) => ({ name: read.name!, line: read.line }));
}

/** A `{{name}}` text parameter in a SQL file (#484), with where it sits. */
export interface SqlTextParameter {
  name: string;
  line: number;
  /** 1-based columns of `{{name}}` itself: `endColumn` is the column just after it. */
  column: number;
  endColumn: number;
  /** Inside a string, where an unpassed one stays as text and the query still runs. */
  inString: boolean;
  /** The whole string is `'{{name}}'`: a passed value, already quoted, makes `''value''`. */
  wholeString: boolean;
  /** Inside `'...'`, `"..."` or `r'...'`. */
  inQuotes?: true;
  /**
   * Used where SQL needs a name, not a value (#707): inside backticks, joined to a name with a
   * dot, or right after `FROM`, `JOIN`, `USE`, `USE SCHEMA`, `USE DATABASE`, `INSERT INTO`,
   * `MERGE INTO` or `INSERT INTO TABLE`. The pasted-in value is quoted (`'system'`), so the run
   * fails whether or not it is passed. Not set for `USE CATALOG {{name}}` or
   * `IDENTIFIER({{name}})`, which take a quoted name and run.
   */
  asName?: true;
}

/** Words after which a `(` opens a subquery or a list, not a function call's arguments. */
const NOT_A_FUNCTION = new Set(["AS", "IN", "FROM", "JOIN", "EXISTS", "ON", "AND", "OR", "NOT", "WHERE", "SELECT", "UNION", "ALL", "WITH", "VALUES", "USING", "LATERAL"]);

/** Whether the `{{name}}` made of the tokens from `tokens[at]` to `tokens[last]` stands where SQL needs a name. */
function usedAsName(tokens: readonly SqlToken[], at: number, last: number, inFunctionCall: boolean): boolean {
  const before = tokens[at - 1];
  const after = tokens[last + 1];
  // Joined to a name by a dot, spaces and line breaks allowed: {{cat}}.sales.orders, system . {{schema}}
  if (after?.kind === "op" && after.value === ".") return true;
  if (before?.kind === "op" && before.value === ".") return true;
  if (before?.kind !== "word") return false;
  const word = before.value.toUpperCase();
  const wordBefore = tokens[at - 2]?.kind === "word" ? tokens[at - 2]!.value.toUpperCase() : "";
  const wordTwoBefore = tokens[at - 3]?.kind === "word" ? tokens[at - 3]!.value.toUpperCase() : "";
  if (word === "USE") return true;
  if ((word === "SCHEMA" || word === "DATABASE") && wordBefore === "USE") return true;
  if (word === "INTO" && (wordBefore === "INSERT" || wordBefore === "MERGE")) return true;
  if (word === "TABLE" && wordBefore === "INTO" && wordTwoBefore === "INSERT") return true;
  // FROM also comes before values: EXTRACT(YEAR FROM x), a IS DISTINCT FROM x.
  if (word === "JOIN") return true;
  return word === "FROM" && wordBefore !== "DISTINCT" && !inFunctionCall;
}

/** A plain name, which may join parts with `-` or `.`. */
const TEXT_PARAMETER_NAME = /^[A-Za-z_]\w*(?:[.-]\w+)*$/;

/** The placeholders the checks report on: the ones Databricks fills, spaces allowed, tabs not (#831). */
const isChecked = (found: SqlPlaceholder): boolean => !found.badPadding && TEXT_PARAMETER_NAME.test(found.name);

/**
 * The `{{name}}` text parameters a SQL file run by a SQL file task uses, in order, one per
 * use. The task's `sql_task.parameters` and the job's parameters fill them by pasting in the
 * value already quoted; an unpassed one stays as written (tested on a serverless SQL warehouse,
 * CLI v1.27.0, issue 484, and v1.30.0, issue 831). Spaces may pad the name; a tab may not.
 * Never comments.
 */
export async function detectSqlTextParametersInFile(filePath: string): Promise<SqlTextParameter[]> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), "sql");
  const document = views.document;
  const at = (offset: number) => ({ line: getStartLine(document, offset), column: offset - document.lastIndexOf("\n", offset - 1) });
  const found: SqlTextParameter[] = [];
  const tokens = tokenizeSql(views.sql);
  // For each open bracket, whether it holds a function call's arguments.
  const brackets: boolean[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === "op" && token.value === "(") {
      const before = tokens[i - 1];
      // A bracket that starts a query is a subquery, whatever word comes before it (THEN, BETWEEN).
      const next = tokens[i + 1];
      const subquery = next?.kind === "word" && /^(select|with)$/i.test(next.value);
      brackets.push(!subquery && before?.kind === "word" && !NOT_A_FUNCTION.has(before.value.toUpperCase()));
      continue;
    }
    if (token.kind === "op" && token.value === ")") {
      brackets.pop();
      continue;
    }
    if (token.kind === "op" && token.value === ";") brackets.length = 0;
    // `{{cat}}` inside backticks is a name: passed, it becomes `'system'`; not passed, it
    // stays as written. The run fails either way (#707).
    if (token.kind === "quoted_identifier") {
      const body = token.bodyStart ?? token.start;
      for (const inside of placeholdersIn(token.value).filter(isChecked)) {
        const { line, column } = at(body + inside.start);
        found.push({ name: inside.name, line, column, endColumn: column + (inside.end - inside.start), inString: false, wholeString: false, asName: true });
      }
      continue;
    }
    if (token.kind === "string") {
      const body = token.bodyStart ?? token.start;
      // '...', "..." or r'...', not $$...$$, which was not tested.
      const inQuotes = /^[rR]?['"]/.test(views.sql.slice(token.start, token.start + 2));
      // A plain quoted string (not r'...' or $$...$$) that holds only the parameter.
      const plainQuotes = token.end - token.start === token.value.length + 2;
      for (const inside of placeholdersIn(token.value).filter(isChecked)) {
        const { line, column } = at(body + inside.start);
        const wholeString = plainQuotes && inside.start === 0 && inside.end === token.value.length;
        found.push({ name: inside.name, line, column, endColumn: column + (inside.end - inside.start), inString: true, wholeString, ...(inQuotes ? { inQuotes } : {}) });
      }
      continue;
    }
    // In code.
    const here = token.value === "{" ? placeholderAt(views.sql, token.start) : undefined;
    if (here && isChecked(here)) {
      let last = i;
      while (tokens[last + 1] && tokens[last + 1]!.start < here.end) last++;
      const { line, column } = at(token.start);
      const asName = usedAsName(tokens, i, last, brackets.at(-1) === true);
      found.push({ name: here.name, line, column, endColumn: column + (here.end - here.start), inString: false, wholeString: false, ...(asName ? { asName } : {}) });
      i = last;
    }
  }
  return found;
}

/**
 * How a notebook reads its parameters: the widgets it reads by name, the widgets it
 * gives a default, and whether it pulls in other notebooks with `%run`, which can
 * define widgets the inspector does not see.
 */
export interface WidgetUsage {
  /** `withDefault`: `getArgument(name, default)`, which works whether or not the widget is set. */
  reads: Array<{ name: string; line: number; language: CodeLanguage; withDefault?: true; beforeCreate?: true; guarded?: true; removedInCell?: true }>;
  /**
   * Widgets created with a default: `text`, `dropdown`, `combobox`, `multiselect` in
   * Python, `CREATE WIDGET` in SQL. Includes widgets created by notebooks run with `%run`.
   */
  defaults: string[];
  /**
   * The language of the cells that create each of this notebook's own defaults. A widget
   * created in one language can't be read in another when the notebook runs as a job
   * (https://docs.databricks.com/aws/en/notebooks/notebook-limitations).
   */
  defaultLanguages: Record<string, CodeLanguage[]>;
  /**
   * Reads whose names the inspector can't know: a name held in a variable, `getAll()`,
   * or `dbutils.widgets` passed to other code, e.g. `helper(widgets=dbutils.widgets)`.
   */
  hasDynamicReads: boolean;
  /**
   * The first widget read whose own line doesn't parse (#1020), here or in a notebook this
   * one runs with `%run`. Its name can't be known, so parameters can't be matched to reads.
   */
  unreadableRead?: { file: string; line: number };
  /**
   * A widget created by a name the inspector can't know, such as `dbutils.widgets.text(name, d)`
   * in a helper or a loop, here or in a notebook this one runs with `%run`. Any read may be of
   * that widget, so reads aren't reported as unset (#767).
   */
  hasDynamicCreates: boolean;
  /**
   * A notebook run with `%run` under other lines creates widgets by names set at run time.
   * They don't reach this notebook (#935), but that notebook's own reads aren't checked.
   */
  lostDynamicCreates?: true;
  /**
   * A `%run` the inspector could not follow: a workspace path, a missing file, or
   * one nested too deep. That notebook can define widgets the inspector does not see.
   */
  hasUnresolvedRuns: boolean;
  /**
   * Widget names read by literal name in the `.py` modules this file imports, at any depth
   * (#956). See {@link importedModuleReads} for which imports are followed.
   */
  importedReadNames: string[];
  /** The module files read for {@link importedReadNames}; watched like {@link runFiles}. */
  importFiles?: string[];
  /**
   * Widgets created only by a notebook whose `%run` has text above it in its cell, with that
   * path (#935): the next cell can't read them.
   */
  lostDefaults?: Record<string, string>;
  /** Widget names read by notebooks this one runs with `%run`. */
  runReadNames: string[];
  /**
   * Widgets read by a notebook run with `%run` that neither the `%run` line passes
   * (`$name="value"`) nor that notebook gives a default. `%run` runs a notebook with
   * its own widget defaults (https://docs.databricks.com/aws/en/notebooks/widgets).
   */
  unsetRunReads: Array<{ name: string; line: number; file: string; target: string; beforeCreate?: true }>;
  /**
   * The local notebooks this one's `%run` lines point at, at any depth, found or not: each as
   * the path written (`./child` → `<folder>/child`) and, when found, the file itself. Saving,
   * creating or deleting one changes what the widget checks find, so they are watched.
   */
  runFiles: string[];
}

/** A `.py` file of the bundle that a task's code imports, with what it does. */
interface ImportedModule {
  views: NotebookViews;
  facts: PythonFacts;
}

/**
 * The local modules a notebook or Python file imports, and the files read. Checked live on
 * serverless (Databricks CLI v1.30.0, 2026-12-09, two runs): only
 * the notebook's own folder is searched, so `import a.b` runs `<folder>/a/__init__.py` and then
 * `<folder>/a/b.py` or `<folder>/a/b/__init__.py`, also from inside a module (see `resolveFrom`).
 * A relative import in the notebook fails the run ("no known parent package"), so it is
 * followed only inside a package (a module
 * that is not in the notebook's folder itself). A package at the bundle root fails from a
 * notebook in a subfolder ("No module named"), and a file with the notebook header can't be
 * imported, so neither is read. Imports are followed MAX_IMPORT_DEPTH deep.
 */
async function importedModules(notebook: string, imports: readonly string[]): Promise<{ modules: ImportedModule[]; files: string[] }> {
  const root = path.dirname(path.resolve(notebook));
  const read: ImportedModule[] = [];
  const files: string[] = [];
  const seen = new Set<string>([path.resolve(notebook)]);
  const isFile = (file: string) => fs.stat(file).then((stat) => stat.isFile(), () => false);
  const isDir = (dir: string) => fs.stat(dir).then((stat) => stat.isDirectory(), () => false);
  // The files Python runs for `import a.b.c`, in order: each package's `__init__.py` on the way,
  // then the module. A folder with `__init__.py` wins over a same-named `a.py`; a folder without
  // one is a namespace package that runs nothing; a plain `a.py` has no submodules, so the walk
  // stops there ("'flat' is not a package"). Live on serverless, Databricks CLI v1.31.0,
  // 2026-12-11, two runs, #1043.
  const resolveFrom = async (from: string, module: string): Promise<string[]> => {
    const dots = /^\.*/.exec(module)![0].length;
    const parts = module.slice(dots).split(".").filter(Boolean);
    if (parts.length === 0) return [];
    let base = root;
    if (dots > 0) {
      // Relative: only inside a package, never from the notebook's own folder.
      if (from === path.resolve(notebook) || path.dirname(from) === root) return [];
      base = path.dirname(from);
      for (let up = 1; up < dots; up++) base = path.dirname(base);
      if (base !== root && !base.startsWith(root + path.sep)) return [];
    }
    const found: string[] = [];
    for (const part of parts) {
      const folder = path.join(base, part);
      const init = path.join(folder, "__init__.py");
      if (await isFile(init)) {
        found.push(init);
        base = folder;
      } else if (await isFile(folder + ".py")) {
        found.push(folder + ".py");
        break;
      } else if (await isDir(folder)) {
        base = folder;
      } else {
        break;
      }
    }
    return found;
  };
  let level: Array<{ from: string; modules: readonly string[] }> = [{ from: path.resolve(notebook), modules: imports }];
  for (let depth = 0; depth < MAX_IMPORT_DEPTH && level.length > 0; depth++) {
    const next: typeof level = [];
    for (const { from, modules } of level) {
      for (const module of modules) {
        for (const file of await resolveFrom(from, module)) {
          if (seen.has(file)) continue;
          seen.add(file);
          try {
            const text = await fs.readFile(file, "utf8");
            if (/^\s*# Databricks notebook source/.test(text)) continue;
            files.push(file);
            const views = viewsFor(file, text, "python");
            const moduleFacts = await factsFor(file, views, "python");
            if (!moduleFacts) continue;
            read.push({ views, facts: moduleFacts });
            if (moduleFacts.imports?.length) next.push({ from: file, modules: moduleFacts.imports });
          } catch {
            // An unreadable module is left out: what it does stays unknown.
          }
        }
      }
    }
    level = next;
  }
  return { modules: read, files };
}

const MAX_IMPORT_DEPTH = 5;

/**
 * The imports of one file, read once for all its checks in one run. Make a new one for each run:
 * the imported files may have changed since.
 */
export interface ImportWalk {
  modules?: ReturnType<typeof importedModules>;
}

/**
 * The widget names the local modules a notebook imports read by literal name (#956), and the files
 * read. A module's read counts only when it imports `dbutils` from `databricks.sdk.runtime`, and
 * never a bare `getArgument`.
 */
async function importedModuleReads(notebook: string, imports: readonly string[], walk: ImportWalk): Promise<{ names: string[]; files: string[] }> {
  const { modules, files } = await (walk.modules ??= importedModules(notebook, imports));
  const names = new Set<string>();
  for (const { views, facts } of modules) {
    // A module has no `dbutils` or `getArgument` of its own: without
    // `from databricks.sdk.runtime import dbutils` the read fails the run with a NameError,
    // and so does a bare `getArgument(...)` (live, same runs).
    // `dbutils = DBUtils(spark)` after `from pyspark.dbutils import DBUtils` reads the task's
    // parameters too (live, serverless, CLI v1.31.0, 2026-12-10, two runs, #1004). Only reads
    // on a value made by that call count; a bare `dbutils` there is still a NameError.
    const sdkRuntime = facts.imports?.includes("databricks.sdk.runtime.dbutils") === true;
    const pysparkDbutils = facts.imports?.includes("pyspark.dbutils.DBUtils") === true;
    if (!sdkRuntime && !pysparkDbutils) continue;
    const offsets = new Map<WidgetDetection, number>();
    const viaDBUtils = new Set(facts.calls.filter((call) => call.viaDBUtils).map((call) => call.start));
    for (const read of factWidgets(facts, views.document, (offset) => sourceLineAt(views, offset), offsets)) {
      const at = offsets.get(read) ?? -1;
      const bare = views.document.startsWith("getArgument", at);
      if (!sdkRuntime && !viaDBUtils.has(at)) continue;
      if (read.name && read.method !== "getAll" && !bare) names.add(read.name);
    }
  }
  return { names: [...names], files };
}

/** Notebooks the widget scan can read; R and Scala notebooks are not scanned. */
const SCANNED_NOTEBOOK_EXTENSIONS = [".py", ".sql", ".ipynb"];
const MAX_RUN_DEPTH = 5;

/**
 * The local notebook a `%run` path points at, found the same way as the run-target
 * check (runTargets.ts), so both read the same file: `./two` with a plain two.py and a
 * notebook two.sql runs two.sql.
 */
function resolveRunTarget(fromFile: string, target: string, rule: NotebookHeaderRule): string | undefined {
  const check = checkRunTarget(fromFile, target, rule);
  if (check.status !== "notebook") return undefined;
  return SCANNED_NOTEBOOK_EXTENSIONS.includes(path.extname(check.file).toLowerCase()) ? check.file : undefined;
}

function isDynamicWidgetCall(call: PythonFacts["calls"][number]): boolean {
  if (call.inFalseBranch || call.module !== "widgets" || !WIDGET_READ_METHODS.has(call.method)) return false;
  // A read that doesn't parse isn't one by a runtime name: see `unreadableRead` (#1020).
  if (call.unreadable) return false;
  if (call.literalMembershipOnly) return false;
  return call.method === "getAll" || !call.known || (argumentFact(call.args, "name", 0)?.value ?? null) === null;
}

/**
 * First source line in `filePath` (or of a `%run` line whose child has dynamic reads)
 * responsible for `hasDynamicReads` (Item 8). Kept separate from {@link WidgetUsage} so
 * existing callers and snapshots of `WidgetUsage` stay unchanged.
 */
export async function detectDynamicWidgetReadLineInFile(
  filePath: string,
  fileTypeHint?: "sql" | "python" | "notebook",
  visited: ReadonlySet<string> = new Set([path.resolve(filePath)]),
  rule: NotebookHeaderRule = "contains",
): Promise<number | undefined> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const lineAt = (offset: number) => sourceLineAt(views, offset);
  const facts = await factsFor(filePath, views, fileTypeHint);

  if (facts) {
    let firstOffset = Infinity;
    for (const call of facts.calls) {
      if (isDynamicWidgetCall(call) && call.start < firstOffset) firstOffset = call.start;
    }
    const callLine = firstOffset !== Infinity ? lineAt(firstOffset) : undefined;
    const passLine = facts.passesWidgetsOffset !== undefined ? lineAt(facts.passesWidgetsOffset) : undefined;
    if (callLine !== undefined && passLine !== undefined) return Math.min(callLine, passLine);
    if (callLine !== undefined) return callLine;
    if (passLine !== undefined) return passLine;
  } else {
    const firstDynamic = scanPythonWidgets(views.python, views.document, lineAt).find((d) => d.name === null);
    const passOffset = passesWidgetsObjectOffset(views.python);
    const passLine = passOffset !== undefined ? lineAt(passOffset) : undefined;
    if (firstDynamic && passLine !== undefined) return Math.min(firstDynamic.line, passLine);
    if (firstDynamic) return firstDynamic.line;
    if (passLine !== undefined) return passLine;
  }

  for (const run of views.runs) {
    const target = resolveRunTarget(filePath, run.target, rule);
    if (!target || visited.size > MAX_RUN_DEPTH || visited.has(target)) continue;
    try {
      const child = await detectWidgetUsageInFile(target, undefined, new Set([...visited, target]), rule);
      if (child.hasDynamicReads) return sourceLine(views, run.line);
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Reads how a Python or SQL notebook takes widget parameters, following `%run` into
 * the notebooks it runs.
 */
export async function detectWidgetUsageInFile(
  filePath: string,
  fileTypeHint?: "sql" | "python" | "notebook",
  visited: ReadonlySet<string> = new Set([path.resolve(filePath)]),
  rule: NotebookHeaderRule = "contains",
  walk: ImportWalk = {},
): Promise<WidgetUsage> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const lineAt = (offset: number) => sourceLineAt(views, offset);
  const facts = await factsFor(filePath, views, fileTypeHint);
  const detectionOffsets = new Map<WidgetDetection, number>();
  const python = facts
    ? factWidgets(facts, views.document, lineAt, detectionOffsets)
    : scanPythonWidgets(views.python, views.document, lineAt, detectionOffsets);
  const sql = scanSqlWidgets(views.sql, views.document, lineAt, detectionOffsets);
  const pythonDefaults = facts ? factWidgetDefaults(facts) : scanPythonWidgetDefaults(views.python);
  const pythonCreateOffsets = new Map<string, number>();
  if (facts) {
    for (const call of facts.calls) {
      if (call.inFalseBranch || call.module !== "widgets" || !call.known || !WIDGET_CREATE_METHODS.has(call.method)) continue;
      const name = argumentFact(call.args, "name", 0)?.value ?? null;
      if (name === null) continue;
      if (call.start < (pythonCreateOffsets.get(name) ?? Infinity)) pythonCreateOffsets.set(name, call.start);
    }
  }
  const defaultLanguages = emptyRecord<CodeLanguage[]>();
  for (const [language, names] of [["python", pythonDefaults], ["sql", sql.defaults]] as const) {
    for (const name of names) defaultLanguages[name] = [...(own(defaultLanguages, name) ?? []), language];
  }
  const readOffsets = new Map<WidgetUsage["reads"][number], number>();
  const withLanguage = (language: CodeLanguage) => (d: WidgetDetection) => {
    if (!d.name || d.method === "getAll") return [];
    const entry: WidgetUsage["reads"][number] = {
      name: d.name,
      line: d.line,
      language,
      ...(d.withDefault ? { withDefault: true as const } : {}),
      ...(d.guarded ? { guarded: true as const } : {}),
    };
    const offset = detectionOffsets.get(d);
    if (offset !== undefined) readOffsets.set(entry, offset);
    return [entry];
  };
  const hasOwnDynamicReads = facts
    ? facts.calls.some(isDynamicWidgetCall) || facts.passesWidgets
    : python.some((d) => d.name === null) || passesWidgetsObject(views.python);
  const unreadableCall = facts?.calls.find((call) => call.unreadable && !call.inFalseBranch && call.module === "widgets");
  const usage: WidgetUsage = {
    reads: [...python.flatMap(withLanguage("python")), ...sql.reads.flatMap(withLanguage("sql"))].sort(
      (a, b) => a.line - b.line || (readOffsets.get(a) ?? 0) - (readOffsets.get(b) ?? 0),
    ),
    defaults: [...pythonDefaults, ...sql.defaults],
    defaultLanguages,
    hasDynamicReads: hasOwnDynamicReads,
    ...(unreadableCall ? { unreadableRead: { file: path.resolve(filePath), line: lineAt(unreadableCall.start) } } : {}),
    hasDynamicCreates: facts ? factCreatesDynamicWidget(facts) : scanCreatesDynamicWidget(views.python),
    hasUnresolvedRuns: false,
    runReadNames: [],
    importedReadNames: [],
    unsetRunReads: [],
    runFiles: [],
  };

  // Local modules this file imports (#956): their literal widget reads count as reads here.
  // Only for the file the task runs, not for notebooks it runs with %run.
  if (visited.size === 1 && facts?.imports?.length) {
    const imported = await importedModuleReads(filePath, facts.imports, walk);
    usage.importedReadNames.push(...imported.names);
    if (imported.files.length > 0) usage.importFiles = imported.files;
  }

  const removedReads = facts && views.cellStarts ? readsRemovedInCell(facts, views) : undefined;
  for (const [read, offset] of removedReads?.size ? readOffsets : []) {
    if (read.language === "python" && removedReads!.has(offset)) read.removedInCell = true;
  }

  const runCreates: Array<{ line: number; creates: ReadonlySet<string> }> = [];
  for (const run of views.runs) {
    const written = unquote(run.target);
    if (written.startsWith("./") || written.startsWith("../")) usage.runFiles.push(path.resolve(path.dirname(filePath), written));
    const target = resolveRunTarget(filePath, run.target, rule);
    if (target) usage.runFiles.push(target);
    // Nothing that notebook would create or read happens.
    if (run.neverRuns && !target) continue;
    if (!target || visited.size > MAX_RUN_DEPTH) {
      usage.hasUnresolvedRuns = true;
      continue;
    }
    if (visited.has(target)) continue;
    let child: WidgetUsage;
    try {
      child = await detectWidgetUsageInFile(target, undefined, new Set([...visited, target]), rule);
    } catch {
      usage.hasUnresolvedRuns = true;
      continue;
    }
    // Widgets the run notebook defines exist for this notebook too, unless text is above the
    // %run in its cell (#935). Only a .py notebook was tested, so others count as before.
    const widgetsLost = run.neverRuns === true || (run.textAbove === true && path.extname(target).toLowerCase() === ".py");
    if (widgetsLost) {
      const lost = (usage.lostDefaults ??= emptyRecord<string>());
      for (const name of child.defaults) lost[name] ??= unquote(run.target);
    } else {
      runCreates.push({ line: run.line, creates: new Set(child.defaults) });
      usage.defaults.push(...child.defaults);
    }
    if (run.neverRuns) {
      // Its reads still count, so a parameter meant for it isn't called unused.
      usage.runReadNames.push(...child.reads.map((read) => read.name), ...child.runReadNames);
      usage.hasDynamicReads ||= child.hasDynamicReads;
      continue;
    }
    usage.hasDynamicReads ||= child.hasDynamicReads;
    if (!usage.unreadableRead && child.unreadableRead) usage.unreadableRead = child.unreadableRead;
    // A widget the run notebook creates by an unknown name exists for this notebook too, unless it is lost as above.
    if (!widgetsLost) usage.hasDynamicCreates ||= child.hasDynamicCreates;
    if ((widgetsLost && child.hasDynamicCreates) || child.lostDynamicCreates) usage.lostDynamicCreates = true;
    usage.hasUnresolvedRuns ||= child.hasUnresolvedRuns;
    usage.runReadNames.push(...child.reads.map((read) => read.name), ...child.runReadNames);
    // %run shares the caller's widget state, including task parameters (checked
    // when issues are built). A creation below this call is still too late.
    const inheritedNames = new Set<string>();
    const events = [
      ...runCreates.filter((earlier) => earlier.line < run.line).map((earlier) => ({ line: earlier.line, creates: earlier.creates })),
      ...[...sql.createLines].map(([name, line]) => ({ line, creates: new Set([name]) })),
      ...(facts?.calls ?? []).filter((call) => !call.inFalseBranch && call.module === "widgets" && call.known).map((call) => ({
        line: getStartLine(views.document, call.start),
        method: call.method,
        name: argumentFact(call.args, "name", 0)?.value,
      })),
    ].filter((event) => event.line < run.line).sort((a, b) => a.line - b.line);
    for (const event of events) {
      if ("creates" in event) for (const name of event.creates) inheritedNames.add(name);
      else if (event.method === "removeAll") inheritedNames.clear();
      else if (event.name && event.method === "remove") inheritedNames.delete(event.name);
      else if (event.name && WIDGET_CREATE_METHODS.has(event.method)) inheritedNames.add(event.name);
    }
    const inherited = (name: string) => hasOwnKey(run.args, name) || inheritedNames.has(name) || (!facts && pythonDefaults.includes(name));
    usage.unsetRunReads.push(...child.unsetRunReads.filter((read) => !inherited(read.name)));
    usage.runFiles.push(...child.runFiles);
    // A notebook that itself runs one we can't see may get its widgets from there. A read
    // by a name known only at runtime doesn't set a widget, so the child's named reads are
    // still checked, as they are in the task's own notebook (#602).
    // Nor are its reads checked when it creates widgets by names we can't know (#767).
    if (child.hasUnresolvedRuns || child.hasDynamicCreates) continue;
    const childDefaults = new Set(child.defaults);
    const reported = new Set<string>();
    for (const read of child.reads) {
      // A read before the run notebook creates its widget fails too, unless this one made it before the %run.
      const createdBeforeRun = inherited(read.name);
      const early = read.beforeCreate === true && !createdBeforeRun;
      if (read.withDefault || read.guarded || createdBeforeRun || (childDefaults.has(read.name) && !early) || reported.has(read.name)) continue;
      reported.add(read.name);
      usage.unsetRunReads.push({ name: read.name, line: read.line, file: target, target: run.target, ...(early ? { beforeCreate: true as const } : {}) });
    }
  }
  // Marked after the loop, which tells what each %run creates.
  for (const early of facts ? readsBeforeCreate(facts, views.document, runCreates) : []) {
    const read = usage.reads.find((candidate) => candidate.language === "python" && readOffsets.get(candidate) === early.offset);
    if (read) read.beforeCreate = true;
  }
  // Sharing widgets between languages does not make a later cell's creation available.
  for (const read of usage.reads) {
    const readOffset = readOffsets.get(read);
    const firstCreateOffset = Math.min(pythonCreateOffsets.get(read.name) ?? Infinity, sql.createOffsets.get(read.name) ?? Infinity);
    const unconditional =
      read.language === "sql" ||
      (readOffset !== undefined && facts?.calls.some((call) => call.unconditional && call.start === readOffset));
    if (unconditional && readOffset !== undefined && firstCreateOffset !== Infinity && firstCreateOffset > readOffset) {
      read.beforeCreate = true;
    }
  }
  return usage;
}

/**
 * How a task's code uses task values
 * (https://docs.databricks.com/aws/en/jobs/task-values): the keys it sets with
 * `dbutils.jobs.taskValues.set(key=..., value=...)` and the values it reads with
 * `dbutils.jobs.taskValues.get(taskKey=..., key=..., default=..., debugValue=...)`.
 * A `null` key or task key is not a string literal.
 */
export interface TaskValueUsage {
  /** `collection`: the value is a dictionary or list written in the call (#922). */
  sets: Array<{ key: string | null; line: number; collection?: "dictionary" | "list" }>;
  /** `guarded`: in a `try` that has an `except`, so a missing value or task may be handled (#1372). */
  gets: Array<{ taskKey: string | null; key: string | null; hasDefault: boolean; line: number; guarded?: true }>;
  /** A `%run`, which can set task values in a notebook the scan doesn't cover. */
  runsOtherNotebooks: boolean;
  /** A helper receiving dbutils may set keys the scanner cannot see. */
  dynamicSets?: true;
  /** The keys the `.py` files it imports set, at any depth (#1263). See {@link importedModules}. */
  importedKeys?: string[];
  /**
   * Code it imports may set keys the scanner can't see: an imported file builds a key's name or
   * hands dbutils on, or the code changes where Python looks for modules (#1263).
   */
  importsMaySetMore?: true;
}

/**
 * `<receiver>.jobs.taskValues.<set|get>(...)`, and whether the receiver can be traced
 * to dbutils (see {@link isDbutilsReceiver}).
 */
function taskValueCalls(
  tokens: PythonToken[],
): Array<{ method: string; args: PythonArgument[]; offset: number; knownReceiver: boolean }> {
  const names = dbutilsNames(tokens);
  const calls: Array<{ method: string; args: PythonArgument[]; offset: number; knownReceiver: boolean }> = [];
  tokens.forEach((token, i) => {
    if (!isOp(token, ".") || tokens[i + 1]?.value !== "jobs" || !isOp(tokens[i + 2], ".")) return;
    if (tokens[i + 3]?.value !== "taskValues" || !isOp(tokens[i + 4], ".")) return;
    const receiver = tokens[i - 1];
    if (!receiver || !(receiver.kind === "name" || isOp(receiver, ")") || isOp(receiver, "]"))) return;
    const method = tokens[i + 5];
    if (method?.kind !== "name" || (method.value !== "set" && method.value !== "get")) return;
    if (!isOp(tokens[i + 6], "(")) return;
    const call = readArguments(tokens, i + 6);
    if (call) {
      calls.push({
        method: method.value,
        args: call.args,
        offset: receiver.start,
        knownReceiver: isDbutilsReceiver(tokens, i - 1, names),
      });
    }
  });
  return calls;
}

/** Whether a `default` argument is given and is not the literal `None`. */
function givesDefault(arg: PythonArgument | undefined): boolean {
  if (!arg || arg.tokens.length === 0) return false;
  return !(arg.tokens.length === 1 && arg.tokens[0]!.kind === "name" && arg.tokens[0]!.value === "None");
}

/** A tokenizer argument in the shape of a fact, for Scala, which is read with the tokenizer. */
function tokenArgument(arg: PythonArgument | undefined): { value: string | null; isNone: boolean } | undefined {
  return arg && arg.tokens.length > 0 ? { value: literalValue(arg), isNone: !givesDefault(arg) } : undefined;
}

export async function detectTaskValuesInFile(
  filePath: string,
  fileTypeHint?: "sql" | "python" | "notebook",
  walk: ImportWalk = {},
): Promise<TaskValueUsage> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const usage: TaskValueUsage = { sets: [], gets: [], runsOtherNotebooks: views.runs.length > 0 };
  const facts = await factsFor(filePath, views, fileTypeHint);
  if (facts?.passesTaskValues) usage.dynamicSets = true;
  const calls = facts
    ? facts.calls
        .filter((call) => call.module === "jobs.taskValues" && !call.inFalseBranch && (call.method === "set" || call.method === "get"))
        .map((call) => ({ method: call.method, offset: call.start, knownReceiver: call.known, guarded: call.guarded, collection: argumentFact(call.args, "value", 1)?.collection, arg: (keyword: string, position: number) => argumentFact(call.args, keyword, position) }))
    : taskValueCalls(tokenizePython(views.python)).map((call) => ({
        ...call,
        guarded: undefined,
        collection: undefined,
        arg: (keyword: string, position: number) => tokenArgument(argument(call.args, keyword, position)),
      }));
  for (const call of calls) {
    const line = sourceLineAt(views, call.offset);
    if (call.method === "set") {
      // A set on an unknown receiver makes the task's keys unknown, which only
      // suppresses warnings.
      const collection = call.knownReceiver ? call.collection : undefined;
      usage.sets.push({ key: call.knownReceiver ? (call.arg("key", 0)?.value ?? null) : null, line, ...(collection ? { collection } : {}) });
    } else if (call.knownReceiver) {
      const fallback = call.arg("default", 2);
      usage.gets.push({
        taskKey: call.arg("taskKey", 0)?.value ?? null,
        key: call.arg("key", 1)?.value ?? null,
        // A missing key raises ValueError unless a default is given, and `default=None`
        // still raises (tested on job runs, #586). `debugValue` only applies outside a job.
        hasDefault: fallback !== undefined && !fallback.isNone,
        line,
        ...(call.guarded ? { guarded: true as const } : {}),
      });
    }
  }
  if (facts?.imports?.length) Object.assign(usage, await importedTaskValues(filePath, facts.imports, views.document, walk));
  return usage;
}

/**
 * What the files a task's code imports set (#1263). Any `<receiver>.jobs.taskValues.set` with the
 * key written out counts, whatever the receiver: how a module gets its `dbutils` has no closed list.
 */
async function importedTaskValues(filePath: string, imports: readonly string[], document: string, walk: ImportWalk): Promise<Pick<TaskValueUsage, "importedKeys" | "importsMaySetMore">> {
  const { modules } = await (walk.modules ??= importedModules(filePath, imports));
  const keys = new Set<string>();
  let maySetMore = changesImportPath(document);
  for (const { views, facts } of modules) {
    if (facts.passesTaskValues || changesImportPath(views.document)) maySetMore = true;
    for (const call of facts.calls) {
      if (call.module !== "jobs.taskValues" || call.method !== "set" || call.inFalseBranch) continue;
      const key = argumentFact(call.args, "key", 0)?.value;
      if (key) keys.add(key);
      else maySetMore = true;
    }
  }
  return { ...(keys.size > 0 ? { importedKeys: [...keys] } : {}), ...(maySetMore ? { importsMaySetMore: true as const } : {}) };
}

export type SourceFormatNotebook = "SQLSourceNotebook" | "PythonSourceNotebook";
export type NoteBookType = "JupyterNotebook" | SourceFormatNotebook;

/**
 * Checks if a file is a Databricks Source format notebook or not
 * We only check for Python, SQL Source Notebooks or Jupyter notebooks for now
 *
 * @param filePath Absolute path to a `.py` or `.ipynb`, `sql` file.
 * @returns `JupyterNotebook` if the an ipynb notebook, `SQLNotebook` if it is a sql notebook,
 *  `PythonNotebook` if Python notebook else, undefined
 */
export async function getNotebookType(
  filePath: string,
): Promise<NoteBookType | undefined> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".ipynb") return "JupyterNotebook";
  if (ext === ".py" || ext === ".sql") {
    // TODO: Do we need entire file to be read into memory
    const content = await fs.readFile(filePath, "utf8");
    const prefix = ext === ".sql" ? "--" : "#";
    const databricksSourceMatch = content.match(
      new RegExp(`^${prefix} Databricks notebook source`),
    );

    return databricksSourceMatch
      ? ext === ".sql"
        ? "SQLSourceNotebook"
        : "PythonSourceNotebook"
      : undefined;
  }
}

/**
 * A notebook another notebook runs: `%run ./helper` (a magic line) or
 * `dbutils.notebook.run("./child", 60)`. `target` is the path as written, or `null` when
 * it isn't a string literal (built at run time).
 */
export interface RunTarget {
  kind: "run" | "notebook_run";
  target: string | null;
  line: number;
  /** The notebook containing the call. */
  file: string;
  /** The first line with text below a `%run` that starts its cell (#935). */
  textBelow?: number;
  /**
   * The widget names a `dbutils.notebook.run` call passes, when its arguments are written out
   * (#936). Not set when they are built at run time, or when a `try` handles the failure.
   */
  passes?: string[];
  /** See {@link unsetNotebookRunWidgets}. */
  unsetWidgets?: UnsetRunWidget[];
  /** The notebooks read for {@link unsetWidgets}; watched like {@link WidgetUsage.runFiles}. */
  childFiles?: string[];
}

/** A widget the notebook started by a `dbutils.notebook.run` reads, with no value from the call or the notebook. */
export interface UnsetRunWidget {
  name: string;
  beforeCreate?: true;
  /** Where that notebook reads it after removing it in the same cell, which loses even a value the call passes. */
  removedAt?: { file: string; line: number };
}

/**
 * The widgets a notebook started with `dbutils.notebook.run` reads that the call doesn't pass
 * and that notebook gives no default (#936). It is a run of its own: it gets no widget or
 * parameter from the caller. The reads follow the same rules as the task's own notebook.
 */
export async function unsetNotebookRunWidgets(
  run: RunTarget,
  rule: NotebookHeaderRule = "contains",
): Promise<Pick<RunTarget, "unsetWidgets" | "childFiles">> {
  if (run.kind !== "notebook_run" || run.target === null || !run.passes) return {};
  const target = resolveRunTarget(run.file, run.target, rule);
  if (!target) return {};
  const usage = await detectWidgetUsageInFile(target, undefined, undefined, rule);
  const passed = new Set(run.passes);
  const unset = new Map<string, UnsetRunWidget>();
  const add = (read: { name: string; beforeCreate?: true }) => {
    if (passed.has(read.name) || unset.has(read.name)) return;
    unset.set(read.name, { name: read.name, ...(read.beforeCreate ? { beforeCreate: true as const } : {}) });
  };
  usage.unsetRunReads.forEach(add);
  // Widgets may come from a %run that can't be followed, or be created by a name we can't know (#767).
  if (!usage.hasUnresolvedRuns && !usage.hasDynamicCreates) {
    const defaults = new Set(usage.defaults);
    for (const read of usage.reads) {
      if (read.withDefault || read.guarded) continue;
      if (read.removedInCell) unset.set(read.name, { name: read.name, removedAt: { file: target, line: read.line } });
      else if (!defaults.has(read.name) || read.beforeCreate) add(read);
    }
  }
  return { childFiles: [target, ...usage.runFiles], ...(unset.size > 0 ? { unsetWidgets: [...unset.values()] } : {}) };
}

/** See {@link RunTarget.passes}. No arguments at all passes nothing; after a `*args` or `**kwargs` it isn't known. */
function passedWidgets(call: PythonFacts["calls"][number]): Pick<RunTarget, "passes"> {
  if (call.guarded || call.inFalseBranch || call.args.some((arg) => arg.splat)) return {};
  const passed = argumentFact(call.args, "arguments", 2);
  if (!passed) return { passes: [] };
  return passed.keys ? { passes: passed.keys } : {};
}

/** The first cell a SQL warehouse can't run, in a Python, SQL or Jupyter notebook. */
export interface NonSqlCellFound {
  file: string;
  line: number;
  what: "Python" | "%sh" | "%pip";
}

export async function detectNonSqlCellInFile(filePath: string, fileTypeHint?: "sql" | "python" | "notebook"): Promise<NonSqlCellFound | undefined> {
  // Other languages weren't tested, and an R notebook's header reads as a Python one.
  if (![".py", ".sql", ".ipynb"].includes(path.extname(filePath).toLowerCase())) return undefined;
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const cell = views.nonSqlCell;
  return cell ? { file: path.resolve(filePath), line: sourceLine(views, cell.line), what: cell.what } : undefined;
}

/**
 * The notebooks a notebook pulls in with `%run`, and the ones those pull in, nearest first.
 * Their code runs as part of the notebook, so what it reads counts for the task (#605).
 * Followed the same way as for widgets; `dbutils.notebook.run` starts a run of its own.
 */
export async function runIncludedFiles(
  filePath: string,
  fileTypeHint: "sql" | "python" | "notebook" | undefined,
  rule: NotebookHeaderRule,
  failed: (file: string) => void,
): Promise<string[]> {
  const found: string[] = [];
  const visited = new Set([path.resolve(filePath)]);
  let level = [filePath];
  for (let depth = 0; depth < MAX_RUN_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const file of level) {
      const runs = await detectRunTargetsInFile(file, depth === 0 ? fileTypeHint : undefined).catch(() => {
        // The notebook's own failure is recorded where its calls are read.
        if (depth > 0) failed(file);
        return [];
      });
      for (const run of runs) {
        const child = run.kind === "run" && run.target ? resolveRunTarget(file, run.target, rule) : undefined;
        if (!child || visited.has(path.resolve(child))) continue;
        visited.add(path.resolve(child));
        next.push(child);
      }
    }
    found.push(...next);
    level = next;
  }
  return found;
}

/**
 * Every `%run` and `dbutils.notebook.run` in this notebook, not in the notebooks it runs:
 * collectFileFacts adds those. Calls on something that isn't traceable to dbutils are
 * left out, as for secrets.
 */
export async function detectRunTargetsInFile(
  filePath: string,
  fileTypeHint?: "sql" | "python" | "notebook",
): Promise<RunTarget[]> {
  const views = viewsFor(filePath, await fs.readFile(filePath, "utf8"), fileTypeHint);
  const file = path.resolve(filePath);
  const found: RunTarget[] = views.runs.filter((run) => !run.neverRuns).map((run) => ({
    kind: "run", target: run.target, line: sourceLine(views, run.line), file,
    ...(run.textBelow ? { textBelow: sourceLine(views, run.textBelow) } : {}),
  }));
  const facts = await factsFor(filePath, views, fileTypeHint);
  const runs: Array<{ target: string | null; offset: number; passes?: string[] }> = facts
    ? facts.calls
        .filter((call) => call.known && call.module === "notebook" && call.method === "run")
        .map((call) => ({ target: argumentFact(call.args, "path", 0)?.value ?? null, offset: call.start, ...passedWidgets(call) }))
    : dbutilsCalls(tokenizePython(views.python), "notebook", ["run"])
        .filter((c) => c.knownReceiver)
        .map((call) => ({ target: literalValue(argument(call.args, "path", 0)), offset: call.offset }));
  for (const run of runs) {
    const { target, offset, passes } = run;
    found.push({ kind: "notebook_run", target, line: sourceLineAt(views, offset), file, ...(passes ? { passes } : {}) });
  }
  return found.sort((a, b) => a.line - b.line);
}
