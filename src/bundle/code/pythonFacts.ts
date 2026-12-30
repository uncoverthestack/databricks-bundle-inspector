/**
 * What a Python file does with `dbutils`, read once from its syntax tree (#649), for every
 * check that reads code: widget, secret, task value and notebook run calls, each with its
 * arguments and whether its receiver is known to be `dbutils`.
 *
 * Names are followed through the file in order. `w = dbutils.widgets` makes `w.get("a")` a
 * widget read until `w` is assigned something else; `read = dbutils.widgets.get` makes
 * `read("a")` one too. A name used before any assignment (in a function defined above, say)
 * takes the value of its first assignment. Scopes are not told apart: a function's local
 * name counts as the file's.
 *
 * A receiver that can't be traced to `dbutils` is unknown, never assumed: an unknown
 * object's `.widgets.text("a")` doesn't create a default (#602).
 */
import { decodedString } from "./pythonTokenizer.js";
import { withPythonTree, type SyntaxNode } from "./pythonParser.js";
import { sparkConfOf, type SparkConfFacts } from "./sparkConf.js";

/** The parts of `dbutils` the checks read. `jobs.taskValues` is reached through `jobs`. */
export type DbutilsModule = "widgets" | "secrets" | "notebook" | "jobs.taskValues";

/** A call argument: `name=value`, a positional value, or `*args` / `**kwargs`. */
export interface PythonArgumentFact {
  keyword?: string;
  /** The string the value is when it is a plain string literal (not empty, not an f-string); else `null`. */
  value: string | null;
  /** The value is the literal `None`. */
  isNone: boolean;
  /** The value is a dictionary or list written in the call, `{...}` or `[...]` (#922). Set for `taskValues.set` only. */
  collection?: "dictionary" | "list";
  /** `*args` or `**kwargs`: the positions of later arguments are not known. */
  splat?: true;
  /**
   * The widget whose value this argument is, when the file shows it plainly (#535): the
   * argument is `dbutils.widgets.get("x")` itself, or a name assigned from such a read once
   * in the file and never bound any other way.
   */
  widgetRead?: string;
  /** The keys of a dictionary written out in full, each a plain string literal: `{"x": "1"}` gives `["x"]` (#936). */
  keys?: string[];
}

export interface PythonCallFact {
  /** `sdk.secrets` is the Databricks SDK's `WorkspaceClient().secrets`. */
  module: DbutilsModule | "sdk.secrets";
  method: string;
  args: PythonArgumentFact[];
  /** Offsets of the whole call in the text, `start` at its first character. */
  start: number;
  end: number;
  /** Whether the receiver is known to be `dbutils` (or, for `sdk.secrets`, a `WorkspaceClient`). */
  known: boolean;
  /** A widget read, `remove` or `removeAll` that runs whenever the file gets there: no function, branch, loop or `try` around it. */
  unconditional?: true;
  /** Latest direct invocation of a locally defined helper containing this read. */
  executedAt?: number;
  /** The call is in the body of an if or elif with a literal False condition. */
  inFalseBranch?: true;
  /** The receiver was made by `DBUtils(...)` (from `pyspark.dbutils`), not the global `dbutils` (#1004). */
  viaDBUtils?: true;
  /**
   * A widget read guarded by a `try/except` fallback or `"<name>" in dbutils.widgets.getAll()`,
   * or a `dbutils.notebook.run` (#936) or `taskValues.get` (#1372) guarded by a `try/except` fallback.
   */
  guarded?: true;
  /**
   * A widget read whose own call doesn't parse, such as `get("name)` with the quote never
   * closed (#1020). Tree-sitter's `hasError` on the call node; any name in it is a guess.
   */
  unreadable?: true;
  /** A `getAll()` call used only on the right side of `"<literal>" in ...` or `"<literal>" not in ...`. */
  literalMembershipOnly?: true;
}

export interface PythonFacts {
  /** In the order they appear. */
  calls: PythonCallFact[];
  /**
   * `dbutils`, `dbutils.widgets` or one of its methods is handed to other code (a call's
   * argument, a list, a `return`), which may read widgets by names the inspector can't see.
   */
  passesWidgets: boolean;
  /**
   * Offsets of calls that may create widgets out of sight, in a file that removes some: a helper
   * that creates one or that this file only imports, and `spark.sql("CREATE WIDGET ...")`.
   */
  mayCreateWidgets?: number[];
  /** dbutils or its task-values API handed to code this file cannot inspect. */
  passesTaskValues?: true;
  /** Offset in the Python view of the first expression counted by `passesWidgets`. */
  passesWidgetsOffset?: number;
  /**
   * Modules the file imports, as dotted names, each a module it may load (#956): `import a.b`
   * gives `a.b`; `from a import b` gives `a` and `a.b`, as `b` may be a submodule. A relative
   * import keeps its leading dots: `from .x import y` gives `.x` and `.x.y`. An import under
   * `if False:` is left out, as it never runs.
   */
  imports?: string[];
  /**
   * The imports at the top level of the file, which always run and whose failure nothing
   * catches (#480): `from a.b import c` is module `a.b` with the name `c`.
   */
  topImports?: Array<{ module: string; names: string[]; start: number }>;
  /** Spark settings read and set by name (#1125). */
  sparkConf?: SparkConfFacts;
}

/** The argument called `keyword`, or else the positional one at `position`. After a `*args`, positions aren't known. */
export function argumentFact(args: readonly PythonArgumentFact[], keyword: string, position: number): PythonArgumentFact | undefined {
  const named = args.find((arg) => arg.keyword === keyword);
  if (named) return named;
  const positional = args.filter((arg) => arg.keyword === undefined);
  const splat = positional.findIndex((arg) => arg.splat);
  if (splat !== -1 && splat <= position) return undefined;
  return positional[position];
}

type Value =
  /** `viaDBUtils`: made by calling `DBUtils(...)`, not the notebook's global `dbutils` (#1004). */
  | { kind: "dbutils"; viaDBUtils?: true }
  | { kind: "module"; module: DbutilsModule | "jobs"; viaDBUtils?: true }
  | { kind: "method"; module: DbutilsModule; method: string; viaDBUtils?: true }
  /** `DBUtils`, `get_dbutils`: called, they return dbutils. */
  | { kind: "factory"; name: "DBUtils" | "get_dbutils" }
  | { kind: "clientClass" }
  | { kind: "client" }
  | { kind: "sdkSecrets" }
  | { kind: "sdkMethod"; method: string }
  | { kind: "unknown" };

const UNKNOWN: Value = { kind: "unknown" };
const DBUTILS: Value = { kind: "dbutils" };

/**
 * What a name is when nothing in the file assigns it. `DBUtils` is the class in
 * `pyspark.dbutils`; `get_dbutils` is not an API but the helper name Databricks examples use
 * to build one, so it is matched by convention.
 */
function builtin(name: string): Value {
  if (name === "dbutils") return DBUTILS;
  if (name === "DBUtils" || name === "get_dbutils") return { kind: "factory", name };
  if (name === "WorkspaceClient") return { kind: "clientClass" };
  return UNKNOWN;
}

const DBUTILS_MODULES = new Set(["widgets", "secrets", "notebook", "jobs"]);

/**
 * How a name gets a value at one place in the file:
 * - `assign`: `name = value`, followed;
 * - `import`: `from x import y as name`, which is `y`'s builtin meaning;
 * - `other`: anything else (a loop, `as`, `+=`, a tuple target, `def`, `class`), unknown after it;
 * - `parameter`: a function's parameter. It doesn't change what the name is (a helper's
 *   `dbutils` parameter is still dbutils) but makes its value unknowable for #535.
 */
type Binding =
  | { how: "assign"; at: number; value: SyntaxNode }
  | { how: "import"; at: number; imported: string }
  | { how: "other"; at: number }
  | { how: "parameter"; at: number };

function child(node: SyntaxNode, field: string): SyntaxNode | null {
  return node.childForFieldName(field);
}

function namedChildren(node: SyntaxNode): SyntaxNode[] {
  return node.namedChildren.filter((c): c is SyntaxNode => c !== null);
}

/** Every identifier in a target such as `a, (b, c)` or `*rest`. */
function identifiersIn(node: SyntaxNode): SyntaxNode[] {
  if (node.type === "identifier") return [node];
  if (node.type === "attribute" || node.type === "subscript") return [];
  return namedChildren(node).flatMap(identifiersIn);
}

/** The names a parameter list binds, not names inside default values or types. */
function parameterNames(parameters: SyntaxNode): SyntaxNode[] {
  return namedChildren(parameters).flatMap((parameter) => {
    if (parameter.type === "identifier") return [parameter];
    if (parameter.type === "default_parameter" || parameter.type === "typed_default_parameter") {
      const name = child(parameter, "name");
      return name ? identifiersIn(name) : [];
    }
    if (parameter.type === "typed_parameter" || parameter.type === "list_splat_pattern" || parameter.type === "dictionary_splat_pattern") {
      return namedChildren(parameter).filter((c) => c.type === "identifier").slice(0, 1);
    }
    return identifiersIn(parameter);
  });
}

function collectBindings(root: SyntaxNode): Map<string, Binding[]> {
  const bindings = new Map<string, Binding[]>();
  const add = (name: string, binding: Binding) => {
    const list = bindings.get(name) ?? [];
    list.push(binding);
    bindings.set(name, list);
  };
  const other = (target: SyntaxNode | null, at: number) => {
    for (const id of target ? identifiersIn(target) : []) add(id.text, { how: "other", at });
  };
  const visit = (node: SyntaxNode) => {
    switch (node.type) {
      case "assignment": {
        const left = child(node, "left");
        const right = child(node, "right");
        if (left?.type === "identifier" && right && right.type !== "assignment") {
          add(left.text, { how: "assign", at: node.endIndex, value: right });
        } else if (right) {
          // `a, b = ...`, `a = b = ...`: not followed.
          other(left, node.endIndex);
        }
        break;
      }
      case "augmented_assignment":
        other(child(node, "left"), node.endIndex);
        break;
      case "for_statement":
      case "for_in_clause":
        other(child(node, "left"), node.startIndex);
        break;
      case "named_expression":
        other(child(node, "name"), node.endIndex);
        break;
      case "as_pattern_target":
        other(node, node.endIndex);
        break;
      case "function_definition":
      case "class_definition":
        other(child(node, "name"), node.startIndex);
        break;
      case "parameters":
      case "lambda_parameters":
        for (const id of parameterNames(node)) add(id.text, { how: "parameter", at: node.startIndex });
        break;
      case "global_statement":
      case "nonlocal_statement":
        for (const id of namedChildren(node)) add(id.text, { how: "parameter", at: node.startIndex });
        break;
      case "import_from_statement":
      case "import_statement":
        for (const name of node.childrenForFieldName("name")) {
          if (!name) continue;
          if (name.type === "aliased_import") {
            const imported = child(name, "name")?.text ?? "";
            const alias = child(name, "alias");
            if (alias) add(alias.text, node.type === "import_from_statement" ? { how: "import", at: node.endIndex, imported } : { how: "other", at: node.endIndex });
          } else if (node.type === "import_from_statement") {
            add(name.text, { how: "import", at: node.endIndex, imported: name.text });
          } else {
            // `import a.b` binds `a`, a module.
            const first = name.type === "dotted_name" ? namedChildren(name)[0] : name;
            if (first) add(first.text, { how: "other", at: node.endIndex });
          }
        }
        break;
    }
    for (const c of namedChildren(node)) visit(c);
  };
  visit(root);
  for (const list of bindings.values()) list.sort((a, b) => a.at - b.at);
  return bindings;
}

/** A string literal's value, or `null` for anything else (an f-string, a variable, an empty string). */
function literalOf(node: SyntaxNode | null): string | null {
  if (!node) return null;
  let value: string | null;
  if (node.type === "string") value = stringValue(node);
  else if (node.type === "concatenated_string") {
    const parts = namedChildren(node).map(stringValue);
    value = parts.every((part): part is string => part !== null) ? parts.join("") : null;
  } else if (node.type === "parenthesized_expression") {
    const inner = namedChildren(node);
    return inner.length === 1 ? literalOf(inner[0]!) : null;
  } else return null;
  return value === "" ? null : value;
}

function stringValue(node: SyntaxNode): string | null {
  if (node.type !== "string" || node.hasError || namedChildren(node).some((c) => c.type === "interpolation")) return null;
  const match = /^([A-Za-z]*)('''|"""|'|")/.exec(node.text);
  if (!match) return null;
  const [, prefix = "", quote = ""] = match;
  // An f-string with no `{}` is still not read as a literal, as before.
  if (/f/i.test(prefix)) return null;
  const text = node.text;
  if (!text.endsWith(quote) || text.length < prefix.length + quote.length * 2) return null;
  return decodedString(text.slice(prefix.length + quote.length, text.length - quote.length), prefix);
}

const WIDGET_REMOVALS = new Set(["remove", "removeAll"]);
const WIDGET_CREATES = new Set(["text", "dropdown", "combobox", "multiselect"]);

/** Functions every notebook has that create no widget. Any other name the file doesn't define can come from a `%run`. */
const HARMLESS_FUNCTIONS = new Set(
  `abs all any bool bytes dict dir display displayHTML enumerate filter float format frozenset getArgument getattr hasattr hash id input int isinstance issubclass iter
len list map max min next object open ord pow print range repr reversed round set setattr slice sorted str sum super tuple type vars zip`.split(/\s+/),
);
/** Modules that know nothing of widgets. A helper of one's own is in any other. */
const HARMLESS_MODULES = new Set("collections datetime decimal delta functools itertools json logging math numpy os pandas pathlib pyspark random re requests string sys time typing uuid".split(" "));

/** Whether a query may create a widget: it says so, or its first words are only known at run time. */
function queryMayCreateWidget(query: SyntaxNode | null, bindings: ReadonlyMap<string, Binding[]>, depth = 0): boolean {
  if (!query) return false;
  if (query.type === "identifier") {
    const [binding, ...others] = bindings.get(query.text) ?? [];
    return binding?.how !== "assign" || others.length > 0 || depth > 5 || queryMayCreateWidget(binding.value, bindings, depth + 1);
  }
  return /\bcreate\s+(?:widget\b|["'{])/i.test(query.text) || !/^\(*\s*[a-z]*(?:"{3}|'{3}|"|')\s*[^\s{"']/i.test(query.text);
}

/** See {@link PythonFacts.mayCreateWidgets}. */
function widgetCreatingCalls(root: SyntaxNode, bindings: ReadonlyMap<string, Binding[]>, resolve: (node: SyntaxNode) => Value): number[] {
  const callsIn = (node: SyntaxNode) => node.descendantsOfType("call").filter((call): call is SyntaxNode => call !== null && !inFalseBranch(call));
  const definitions = new Map<string, SyntaxNode[]>();
  for (const node of root.descendantsOfType(["function_definition", "class_definition"])) {
    const name = node && child(node, "name")?.text;
    if (name) definitions.set(name, [...(definitions.get(name) ?? []), node]);
  }
  const harmlessImports = new Set<string>();
  for (const node of root.descendantsOfType(["import_from_statement", "import_statement"])) {
    if (!node) continue;
    const from = child(node, "module_name")?.text;
    for (const name of node.childrenForFieldName("name")) {
      if (!name) continue;
      const imported = name.type === "aliased_import" ? (child(name, "name")?.text ?? "") : name.text;
      if (!HARMLESS_MODULES.has((from ?? imported).split(".")[0]!)) continue;
      harmlessImports.add(name.type === "aliased_import" ? (child(name, "alias")?.text ?? "") : from === undefined ? imported.split(".")[0]! : imported);
    }
  }
  const known = new Map<string, boolean>();
  const definitionMayCreate = (name: string): boolean => {
    const answer = known.get(name);
    if (answer !== undefined) return answer;
    // Until it is known, for one that calls itself.
    known.set(name, false);
    const creates = definitions.get(name)!.some((definition) => callsIn(definition).some((call) => mayCreate(call)));
    known.set(name, creates);
    return creates;
  };
  const mayCreate = (call: SyntaxNode): boolean => {
    const callee = child(call, "function");
    if (!callee) return false;
    const value = resolve(callee);
    if (value.kind === "method") return value.module === "widgets" && WIDGET_CREATES.has(value.method);
    if (value.kind !== "unknown") return false;
    if (callee.type === "identifier") {
      if (definitions.has(callee.text)) return definitionMayCreate(callee.text);
      return !harmlessImports.has(callee.text) && (bindings.has(callee.text) || !HARMLESS_FUNCTIONS.has(callee.text));
    }
    if (callee.type !== "attribute") return true;
    const method = child(callee, "attribute")?.text ?? "";
    const args = child(call, "arguments");
    const given = args ? namedChildren(args).filter(({ type }) => type !== "comment").map((arg) => (arg.type === "keyword_argument" ? child(arg, "value") : arg)) : [];
    if (method === "sql") return queryMayCreateWidget(given[0] ?? null, bindings);
    if (given.some((arg) => arg && resolve(arg).kind !== "unknown")) return true;
    if (definitions.has(method) && definitionMayCreate(method)) return true;
    // `helpers.setup()`, on a module the file imports.
    const owner = callee.text.split(".")[0]!;
    return importedModules.has(owner) && !harmlessImports.has(owner);
  };
  const importedModules = new Set(
    root.descendantsOfType(["import_from_statement", "import_statement"]).flatMap((node) =>
      node ? node.childrenForFieldName("name").flatMap((name) => (name ? [name.type === "aliased_import" ? (child(name, "alias")?.text ?? "") : name.text.split(".")[0]!] : [])) : [],
    ),
  );
  return callsIn(root).filter((call) => {
    // What a function does happens where it is called.
    for (let scope = call.parent; scope; scope = scope.parent) if (scope.type === "function_definition") return false;
    const value = resolve(child(call, "function") ?? call);
    // One written out is a call the file shows, with its name.
    return value.kind !== "method" && mayCreate(call);
  }).map(({ startIndex }) => startIndex);
}
const WIDGET_READS = new Set(["get", "getArgument"]);

/** Parents under which a call still runs as soon as the file reaches it. */
const ALWAYS_RUN = new Set([
  "expression_statement", "assignment", "call", "argument_list", "keyword_argument", "attribute",
  "parenthesized_expression", "string", "interpolation", "binary_operator", "list", "tuple", "dictionary", "pair", "subscript",
]);

function runsWhenReached(node: SyntaxNode): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === "module") return true;
    if (!ALWAYS_RUN.has(parent.type)) return false;
  }
  return false;
}

function unwrapParens(node: SyntaxNode | null): SyntaxNode | null {
  let current = node;
  while (current?.type === "parenthesized_expression") {
    const parts = namedChildren(current).filter((item) => item.type !== "comment");
    current = parts.length === 1 ? parts[0]! : null;
  }
  return current;
}

function hasNoArgs(callNode: SyntaxNode): boolean {
  const args = child(callNode, "arguments");
  if (!args) return false;
  return namedChildren(args).every((item) => item.type === "comment");
}

function parseInComparison(node: SyntaxNode): { left: SyntaxNode; negated: boolean; right: SyntaxNode } | null {
  if (node.type !== "comparison_operator") return null;
  const parts = node.children.filter((item): item is SyntaxNode => item !== null && item.type !== "comment");
  if (parts.length !== 3) return null;
  const [left, op, right] = parts;
  if (!left || !op || !right || !left.isNamed || !right.isNamed) return null;
  if (op.type === "in") return { left, negated: false, right };
  if (op.type === "not in") return { left, negated: true, right };
  return null;
}

function isLiteralMembershipOnly(node: SyntaxNode): boolean {
  let expr = node;
  while (expr.parent?.type === "parenthesized_expression") expr = expr.parent;
  const attr = expr.parent;
  if (
    attr?.type === "attribute" &&
    child(attr, "object")?.id === expr.id &&
    child(attr, "attribute")?.text === "keys" &&
    attr.parent?.type === "call" &&
    child(attr.parent, "function")?.id === attr.id &&
    hasNoArgs(attr.parent)
  ) {
    expr = attr.parent;
    while (expr.parent?.type === "parenthesized_expression") expr = expr.parent;
  }
  const comp = expr.parent;
  if (comp?.type !== "comparison_operator") return false;
  const parsed = parseInComparison(comp);
  return parsed !== null && parsed.right.id === expr.id && literalOf(parsed.left) !== null;
}

/** A literal False skips the body only. Its else and later elif clauses can still run. */
function inFalseBranch(node: SyntaxNode): boolean {
  for (let part = node, parent = node.parent; parent; part = parent, parent = parent.parent) {
    if (parent.type !== "if_statement" && parent.type !== "elif_clause") continue;
    if (child(parent, "consequence")?.id !== part.id) continue;
    const condition = unwrapParens(child(parent, "condition"));
    if (condition?.type === "false") return true;
  }
  return false;
}

/**
 * Exception names that catch a missing widget. On serverless job runs (CLI v1.30.0,
 * 2026-12-06) the read raises `py4j.protocol.Py4JJavaError`, a `Py4JError` and an
 * `Exception`; `AnalysisException` and `ValueError` don't catch it. Builtins count only when
 * the file doesn't bind the name itself.
 */
const CATCHES_MISSING_WIDGET = new Set(["Exception", "BaseException", "Py4JJavaError", "Py4JError"]);
/**
 * Exception names that catch a missing task value. On serverless job runs (CLI v1.34.0,
 * 2026-12-30, #1372) `taskValues.get` raises `ValueError` for a key that was never set and for a
 * task that isn't in the job.
 */
const CATCHES_MISSING_TASK_VALUE = new Set(["Exception", "BaseException", "ValueError"]);
const BUILTIN_EXCEPTIONS = new Set(["Exception", "BaseException", "ValueError"]);

/** What a guard must catch: the exceptions a read raises, and how this file binds its names. */
interface Guard {
  catching: ReadonlySet<string>;
  bindings: ReadonlyMap<string, Binding[]>;
  suppress: ReadonlySet<string>;
}

/** Whether an `except` header catches the read's exception: bare, one name, or a tuple naming one. */
function headerCatches(clause: SyntaxNode, block: SyntaxNode, guard: Guard): boolean {
  const header = clause.text.slice(0, block.startIndex - clause.startIndex);
  const match = /^except\s*([\s\S]*?)\s*:\s*$/.exec(header);
  if (!match) return false;
  const caught = match[1]!.replace(/\s+as\s+\w+\s*$/, "").trim();
  if (caught === "") return true;
  const names = caught.replace(/^\(|\)$/g, "").split(",").map((name) => name.trim()).filter(Boolean);
  return namesCatch(names, guard);
}

/** Whether any of these written exception names catches the read's exception. */
function namesCatch(names: readonly string[], { catching, bindings }: Guard): boolean {
  return names.some((written) => {
    if (!/^[A-Za-z_][\w.]*$/.test(written)) return false;
    const name = written.split(".").at(-1)!;
    if (!catching.has(name)) return false;
    return !BUILTIN_EXCEPTIONS.has(written) || !bindings.has(written);
  });
}

/** A block that always ends in `raise`: a `raise` statement, or an `if True:` or if/else whose branches all do. */
function alwaysRaises(block: SyntaxNode | null | undefined): boolean {
  if (!block) return false;
  return namedChildren(block).filter((c) => c.type !== "comment").some((statement) => {
    if (statement.type === "raise_statement") return true;
    if (statement.type !== "if_statement") return false;
    const condition = unwrapParens(child(statement, "condition"));
    if (condition?.type === "true" && alwaysRaises(child(statement, "consequence"))) return true;
    const alternatives = namedChildren(statement).filter((c) => c.type === "elif_clause" || c.type === "else_clause");
    const elseClause = alternatives.find((c) => c.type === "else_clause");
    return elseClause !== undefined &&
      alwaysRaises(child(statement, "consequence")) &&
      alternatives.every((c) => alwaysRaises(child(c, c.type === "else_clause" ? "body" : "consequence")));
  });
}

/**
 * The names that mean `contextlib.suppress` in this file: `contextlib.suppress` after
 * `import contextlib` (or its alias), and `suppress` (or its alias) after `from contextlib import suppress`.
 */
function suppressNames(root: SyntaxNode): Set<string> {
  const names = new Set<string>();
  const visit = (node: SyntaxNode): void => {
    if (node.type === "import_statement") {
      for (const name of node.childrenForFieldName("name")) {
        if (!name) continue;
        if (name.type === "aliased_import" && child(name, "name")?.text === "contextlib") {
          const alias = child(name, "alias");
          if (alias) names.add(`${alias.text}.suppress`);
        } else if (name.text === "contextlib") {
          names.add("contextlib.suppress");
        }
      }
    } else if (node.type === "import_from_statement" && child(node, "module_name")?.text === "contextlib") {
      for (const name of node.childrenForFieldName("name")) {
        if (!name) continue;
        if (name.type === "aliased_import") {
          const alias = child(name, "alias");
          if (child(name, "name")?.text === "suppress" && alias) names.add(alias.text);
        } else if (name.text === "suppress") {
          names.add("suppress");
        }
      }
    }
    for (const c of namedChildren(node)) visit(c);
  };
  visit(root);
  return names;
}

/** A `with` whose items include `contextlib.suppress(...)` naming an exception that catches the read's. */
function withSuppresses(statement: SyntaxNode, guard: Guard): boolean {
  const { bindings, suppress } = guard;
  const items = namedChildren(statement).filter((c) => c.type === "with_clause").flatMap((clause) => namedChildren(clause));
  return items.some((item) => {
    let value = item.type === "with_item" ? child(item, "value") : null;
    // `with suppress(E) as s:` and `with (suppress(E)):` wrap the call.
    while (value?.type === "as_pattern" || value?.type === "parenthesized_expression") {
      value = namedChildren(value).filter((c) => c.type !== "comment")[0] ?? null;
    }
    if (value?.type !== "call") return false;
    const callee = child(value, "function")?.text.replace(/\s+/g, "");
    if (!callee || !suppress.has(callee)) return false;
    // Only a name bound once in the file, by its contextlib import, is trusted: a later
    // import or `def` of the same name may replace it.
    if ((bindings.get(callee.split(".")[0]!) ?? []).length !== 1) return false;
    // `suppress((A, B))` is a tuple of exceptions, which suppress also accepts.
    const args = namedChildren(child(value, "arguments") ?? value)
      .filter((c) => c.type !== "comment")
      .flatMap((arg) => (arg.type === "tuple" ? namedChildren(arg).filter((c) => c.type !== "comment") : [arg]));
    if (args.some((arg) => arg.type !== "identifier" && arg.type !== "attribute")) return false;
    return namesCatch(args.map((arg) => arg.text.replace(/\s+/g, "")), guard);
  });
}

/**
 * Inside a `try` body with an `except` that catches what the read raises and doesn't always re-raise,
 * or inside a `with contextlib.suppress(...)` body that suppresses such an exception.
 */
function inTryFallback(
  node: SyntaxNode,
  guard: Guard,
  root: SyntaxNode,
  seen: ReadonlySet<number> = new Set(),
): boolean {
  for (let part = node, parent = node.parent; parent; part = parent, parent = parent.parent) {
    if (parent.type === "function_definition") {
      return everyCallGuarded(parent, guard, root, seen);
    }
    if (parent.type === "class_definition" || parent.type === "lambda") {
      return false;
    }
    if (parent.type === "with_statement" && child(parent, "body")?.id === part.id && guard.suppress.size > 0 &&
      withSuppresses(parent, guard)) {
      return true;
    }
    if (parent.type !== "try_statement") continue;
    if (child(parent, "body")?.id !== part.id) continue;
    const hasFallback = namedChildren(parent).some((clause) => {
      if (clause.type !== "except_clause") return false;
      const block = namedChildren(clause).find((c) => c.type === "block");
      return block !== undefined && headerCatches(clause, block, guard) && !alwaysRaises(block);
    });
    if (hasFallback) return true;
  }
  return false;
}

/** A `yield` in this function's own body, not in a nested def, class or lambda. */
function containsOwnYield(definition: SyntaxNode): boolean {
  const visit = (node: SyntaxNode): boolean => {
    if (node.type === "yield") return true;
    if (node.id !== definition.id && (node.type === "function_definition" || node.type === "class_definition" || node.type === "lambda")) return false;
    return namedChildren(node).some(visit);
  };
  return visit(definition);
}

const IDENTIFIER_USES = new WeakMap<SyntaxNode, Map<string, SyntaxNode[]>>();

/** Every identifier in the file by its text, read once per tree. */
function identifierUses(root: SyntaxNode): Map<string, SyntaxNode[]> {
  let uses = IDENTIFIER_USES.get(root);
  if (uses) return uses;
  const found = new Map<string, SyntaxNode[]>();
  const visit = (node: SyntaxNode): void => {
    if (node.type === "identifier") {
      const list = found.get(node.text) ?? [];
      list.push(node);
      found.set(node.text, list);
    }
    for (const c of namedChildren(node)) visit(c);
  };
  visit(root);
  uses = found;
  IDENTIFIER_USES.set(root, uses);
  return uses;
}

/**
 * A function whose every use in this file is a call inside a guarded spot (#1002). Only a plain,
 * undecorated `def` outside a class whose name is bound once in the file is followed, and it
 * must be called at least once. Any other use of the name (passed, stored, a keyword or an
 * attribute of the same spelling) keeps the read unguarded. Calls from other files can't be
 * seen: a notebook that `%run`s this one may still call it unguarded.
 */
function everyCallGuarded(
  definition: SyntaxNode,
  guard: Guard,
  root: SyntaxNode,
  seen: ReadonlySet<number>,
): boolean {
  if (seen.has(definition.id) || seen.size >= 8) return false;
  if (definition.parent?.type === "decorated_definition") return false;
  // An async def or a generator runs its body later, when awaited or iterated, maybe outside the try.
  if (definition.children.some((c) => c?.type === "async") || containsOwnYield(definition)) return false;
  for (let up = definition.parent; up; up = up.parent) if (up.type === "class_definition") return false;
  const nameNode = child(definition, "name");
  if (!nameNode) return false;
  const name = nameNode.text;
  if ((guard.bindings.get(name) ?? []).length !== 1) return false;
  const uses = identifierUses(root).get(name)?.filter((use) => use.id !== nameNode.id) ?? [];
  if (uses.length === 0) return false;
  const next = new Set(seen).add(definition.id);
  return uses.every((use) => {
    const call = use.parent;
    if (call?.type !== "call" || child(call, "function")?.id !== use.id) return false;
    return inTryFallback(call, guard, root, next);
  });
}

/** See {@link PythonArgumentFact.keys}. Nothing for `{**other}`, a key from a variable, or any other value. */
function keysOf(node: SyntaxNode | null): Pick<PythonArgumentFact, "keys"> {
  if (node?.type !== "dictionary" || node.hasError) return {};
  const keys: string[] = [];
  for (const entry of namedChildren(node)) {
    if (entry.type === "comment") continue;
    const key = entry.type === "pair" ? literalOf(child(entry, "key")) : null;
    if (key === null) return {};
    keys.push(key);
  }
  return { keys };
}

/** Reads the facts of one Python view. Synchronous: it runs while the tree exists. */
function readFacts(root: SyntaxNode): PythonFacts {
  const bindings = collectBindings(root);
  const suppress = suppressNames(root);
  const memo = new Map<string, Value>();
  const keyOf = (node: SyntaxNode) => `${node.startIndex}:${node.endIndex}:${node.type}`;

  const nameAt = (name: string, at: number, depth: number): Value => {
    const list = (bindings.get(name) ?? []).filter((binding) => binding.how !== "parameter");
    let binding: Binding | undefined;
    for (const candidate of list) if (candidate.at <= at) binding = candidate;
    if (!binding) {
      const fallback = builtin(name);
      if (fallback.kind !== "unknown" || list.length === 0) return fallback;
      binding = list[0];
    }
    if (!binding || binding.how === "other" || binding.how === "parameter") return UNKNOWN;
    if (binding.how === "import") return builtin(binding.imported);
    return resolve(binding.value, depth + 1);
  };

  const resolve = (node: SyntaxNode, depth = 0): Value => {
    // Deep enough for any real alias chain; also stops `a = b`, `b = a`.
    if (depth > 25) return UNKNOWN;
    const key = keyOf(node);
    const known = memo.get(key);
    if (known) return known;
    const value = resolveUncached(node, depth);
    memo.set(key, value);
    return value;
  };

  const resolveUncached = (node: SyntaxNode, depth: number): Value => {
    switch (node.type) {
      case "identifier":
        return nameAt(node.text, node.startIndex, depth);
      case "parenthesized_expression": {
        const inner = namedChildren(node);
        return inner.length === 1 ? resolve(inner[0]!, depth + 1) : UNKNOWN;
      }
      case "call": {
        const callee = child(node, "function");
        const value = callee ? resolve(callee, depth + 1) : UNKNOWN;
        if (value.kind === "factory") return value.name === "DBUtils" ? { kind: "dbutils", viaDBUtils: true } : DBUTILS;
        if (value.kind === "clientClass") return { kind: "client" };
        return UNKNOWN;
      }
      case "attribute": {
        const attribute = child(node, "attribute")?.text ?? "";
        // `w.dbutils`, `self.dbutils`, `WorkspaceClient().dbutils`.
        if (attribute === "dbutils") return DBUTILS;
        const object = child(node, "object");
        const owner = object ? resolve(object, depth + 1) : UNKNOWN;
        if (owner.kind === "dbutils") {
          if (!DBUTILS_MODULES.has(attribute)) return UNKNOWN;
          return { kind: "module", module: attribute as DbutilsModule | "jobs", ...(owner.viaDBUtils ? { viaDBUtils: true as const } : {}) };
        }
        if (owner.kind === "module") {
          if (owner.module === "jobs") return attribute === "taskValues" ? { kind: "module", module: "jobs.taskValues" } : UNKNOWN;
          return { kind: "method", module: owner.module, method: attribute, ...(owner.viaDBUtils ? { viaDBUtils: true as const } : {}) };
        }
        // `dbutils.notebook.entry_point.getCurrentBindings()` returns every parameter of the
        // run, task and job ones alike, as `dbutils.widgets.getAll()` does, and `"x" in` it
        // (or its `.keys()`) guards a read the same way (live, serverless, CLI v1.31.0,
        // 2026-12-11, 2 runs each, #1003), so it is read as that.
        if (owner.kind === "method" && owner.module === "notebook" && owner.method === "entry_point") {
          return attribute === "getCurrentBindings"
            ? { kind: "method", module: "widgets", method: "getAll", ...(owner.viaDBUtils ? { viaDBUtils: true as const } : {}) }
            : UNKNOWN;
        }
        if (owner.kind === "client" && attribute === "secrets") return { kind: "sdkSecrets" };
        if (owner.kind === "sdkSecrets") return { kind: "sdkMethod", method: attribute };
        return UNKNOWN;
      }
      default:
        return UNKNOWN;
    }
  };

  // A bare `getArgument(...)` is the notebook's own, unless the file binds the name itself.
  const getArgumentShadowed = (bindings.get("getArgument") ?? []).length > 0;

  // These mutations invalidate a membership snapshot or an earlier widget guard.
  const stateChanges = root.descendantsOfType(["assignment", "augmented_assignment", "delete_statement", "call"])
    .filter((node): node is SyntaxNode => node !== null)
    .filter((node) => {
      if (inFalseBranch(node)) return false;
      for (let scope = node.parent; scope; scope = scope.parent) {
        if (["function_definition", "class_definition", "lambda"].includes(scope.type)) return false;
      }
      if (node.type === "delete_statement") return true;
      if (node.type !== "call") return child(node, "left")?.type === "subscript";
      const fn = child(node, "function");
      return fn?.type === "attribute" && /^(remove|removeAll|clear|pop|popitem|update|setdefault|__setitem__)$/.test(child(fn, "attribute")?.text ?? "");
    });
  const changedBetween = (start: number, end: number) => stateChanges.some((node) => node.startIndex >= start && node.startIndex < end);

  const isGetAllExpr = (node: SyntaxNode, depth = 0): boolean => {
    if (depth > 25) return false;
    const target = unwrapParens(node);
    if (!target) return false;
    if (target.type === "identifier") {
      const list = bindings.get(target.text) ?? [];
      let binding: Binding | undefined;
      for (const candidate of list) if (candidate.at <= target.startIndex) binding = candidate;
      if (!binding || binding.how !== "assign" || changedBetween(binding.at, target.startIndex)) return false;
      return isGetAllExpr(binding.value, depth + 1);
    }
    if (target.type === "call") {
      const callee = child(target, "function");
      if (!callee) return false;
      const value = resolve(callee);
      if (value.kind === "method" && value.module === "widgets" && value.method === "getAll") return true;
      const unwrappedCallee = unwrapParens(callee);
      if (
        unwrappedCallee?.type === "attribute" &&
        child(unwrappedCallee, "attribute")?.text === "keys" &&
        hasNoArgs(target)
      ) {
        const obj = child(unwrappedCallee, "object");
        return obj ? isGetAllExpr(obj, depth + 1) : false;
      }
    }
    return false;
  };

  const guardedWidgetsInCondition = (cond: SyntaxNode | null, wantNegated: boolean): Set<string> => {
    const target = unwrapParens(cond);
    if (!target) return new Set();
    if (target.type === "comparison_operator") {
      const parsed = parseInComparison(target);
      if (!parsed || parsed.negated !== wantNegated) return new Set();
      const name = literalOf(parsed.left);
      if (name === null || !isGetAllExpr(parsed.right)) return new Set();
      return new Set([name]);
    }
    if (target.type === "not_operator") {
      return guardedWidgetsInCondition(child(target, "argument"), !wantNegated);
    }
    if (target.type === "boolean_operator") {
      const op = child(target, "operator")?.type;
      if ((!wantNegated && op === "and") || (wantNegated && op === "or")) {
        const result = guardedWidgetsInCondition(child(target, "left"), wantNegated);
        for (const name of guardedWidgetsInCondition(child(target, "right"), wantNegated)) result.add(name);
        return result;
      }
    }
    return new Set();
  };

  const isGuardedByGetAll = (node: SyntaxNode, widgetName: string): boolean => {
    for (let part = node, parent = node.parent; parent; part = parent, parent = parent.parent) {
      if (parent.type === "function_definition" || parent.type === "class_definition" || parent.type === "lambda") return false;
      const condition = child(parent, "condition");
      if (condition && changedBetween(condition.endIndex, node.startIndex)) return false;
      if (parent.type === "if_statement") {
        if (child(parent, "consequence")?.id === part.id) {
          if (guardedWidgetsInCondition(child(parent, "condition"), false).has(widgetName)) return true;
        } else {
          const alternatives = parent.childrenForFieldName("alternative").filter((c): c is SyntaxNode => c !== null);
          const altIndex = alternatives.findIndex((c) => c.id === part.id);
          if (altIndex !== -1) {
            if (guardedWidgetsInCondition(child(parent, "condition"), true).has(widgetName)) return true;
            for (let i = 0; i < altIndex; i++) {
              const earlier = alternatives[i]!;
              if (earlier.type === "elif_clause" && guardedWidgetsInCondition(child(earlier, "condition"), true).has(widgetName)) {
                return true;
              }
            }
          }
        }
      } else if (parent.type === "elif_clause") {
        if (child(parent, "consequence")?.id === part.id) {
          if (guardedWidgetsInCondition(child(parent, "condition"), false).has(widgetName)) return true;
        }
      } else if (parent.type === "conditional_expression") {
        const exprs = namedChildren(parent).filter((c) => c.type !== "comment");
        if (exprs.length === 3) {
          if (exprs[0]!.id === part.id && guardedWidgetsInCondition(exprs[1]!, false).has(widgetName)) return true;
          if (exprs[2]!.id === part.id && guardedWidgetsInCondition(exprs[1]!, true).has(widgetName)) return true;
        }
      } else if (parent.type === "boolean_operator") {
        const op = child(parent, "operator")?.type;
        if (child(parent, "right")?.id === part.id) {
          if (op === "and" && guardedWidgetsInCondition(child(parent, "left"), false).has(widgetName)) return true;
          if (op === "or" && guardedWidgetsInCondition(child(parent, "left"), true).has(widgetName)) return true;
        }
      }
    }
    return false;
  };

  /** For `<unknown>.widgets.get(...)`: the module the call's shape names, though its receiver is unknown. */
  const shapeModule = (callee: SyntaxNode): DbutilsModule | undefined => {
    if (callee.type !== "attribute") return undefined;
    const object = child(callee, "object");
    if (object?.type !== "attribute") return undefined;
    const name = child(object, "attribute")?.text;
    if (name === "widgets" || name === "secrets" || name === "notebook") return name;
    const owner = child(object, "object");
    if (name === "taskValues" && owner?.type === "attribute" && child(owner, "attribute")?.text === "jobs") return "jobs.taskValues";
    return undefined;
  };

  const calls: Array<PythonCallFact & { node: SyntaxNode; argNodes: Array<SyntaxNode | null> }> = [];
  const callNodes = root.descendantsOfType("call").filter((node): node is SyntaxNode => node !== null);
  for (const node of callNodes) {
    const callee = child(node, "function");
    if (!callee) continue;
    const value = resolve(callee);
    let fact: { module: PythonCallFact["module"]; method: string; known: boolean } | undefined;
    if (value.kind === "method") fact = { module: value.module, method: value.method, known: true };
    else if (value.kind === "sdkMethod" && value.method === "get_secret") fact = { module: "sdk.secrets", method: "get_secret", known: true };
    else if (callee.type === "identifier" && callee.text === "getArgument" && !getArgumentShadowed) {
      // Reads a widget like dbutils.widgets.getArgument (live, serverless job, 2026-11-25).
      fact = { module: "widgets", method: "getArgument", known: true };
    } else {
      const module = shapeModule(callee);
      const method = child(callee, "attribute")?.text;
      if (module && method) fact = { module, method, known: false };
    }
    if (!fact) continue;
    const argumentList = child(node, "arguments");
    const argNodes: Array<SyntaxNode | null> = [];
    const args: PythonArgumentFact[] = [];
    for (const arg of argumentList?.type === "argument_list" ? namedChildren(argumentList) : argumentList ? [argumentList] : []) {
      if (arg.type === "comment") continue;
      if (arg.type === "keyword_argument") {
        const valueNode = child(arg, "value");
        args.push({ keyword: child(arg, "name")?.text ?? "", value: literalOf(valueNode), isNone: valueNode?.type === "none", ...keysOf(valueNode) });
        argNodes.push(valueNode);
      } else if (arg.type === "list_splat" || arg.type === "dictionary_splat") {
        args.push({ value: null, isNone: false, splat: true });
        argNodes.push(null);
      } else {
        args.push({ value: literalOf(arg), isNone: arg.type === "none", ...keysOf(arg) });
        argNodes.push(arg);
      }
    }
    const isWidgetRead = fact.module === "widgets" && WIDGET_READS.has(fact.method);
    let executedAt: number | undefined;
    let enclosing = node.parent;
    while (enclosing && enclosing.type !== "function_definition" && enclosing.type !== "lambda" && enclosing.type !== "class_definition") enclosing = enclosing.parent;
    const helperName = enclosing?.type === "function_definition" ? child(enclosing, "name")?.text : undefined;
    if (isWidgetRead && helperName && bindings.get(helperName)?.length === 1) {
      for (const invocation of root.descendantsOfType("call")) {
        if (!invocation || invocation.startIndex <= enclosing!.endIndex || child(invocation, "function")?.type !== "identifier" || child(invocation, "function")?.text !== helperName) continue;
        let scope = invocation.parent;
        while (scope && !["function_definition", "lambda", "class_definition"].includes(scope.type)) scope = scope.parent;
        if (!scope) executedAt = Math.max(executedAt ?? 0, invocation.startIndex);
      }
    }

    const widgetName = isWidgetRead ? (argumentFact(args, "name", 0)?.value ?? null) : null;
    const isNotebookRun = fact.module === "notebook" && fact.method === "run";
    const isTaskValueRead = fact.module === "jobs.taskValues" && fact.method === "get";
    const guarded = isTaskValueRead
      ? inTryFallback(node, { catching: CATCHES_MISSING_TASK_VALUE, bindings, suppress }, root)
      : (isWidgetRead || isNotebookRun) &&
        (inTryFallback(node, { catching: CATCHES_MISSING_WIDGET, bindings, suppress }, root) || (widgetName !== null && isGuardedByGetAll(node, widgetName)));
    const literalMembershipOnly =
      fact.known && fact.module === "widgets" && fact.method === "getAll" && isLiteralMembershipOnly(node);
    calls.push({
      ...fact, args, start: node.startIndex, end: node.endIndex, node, argNodes,
      ...(executedAt !== undefined ? { executedAt } : {}),
      ...((isWidgetRead || (fact.module === "widgets" && WIDGET_REMOVALS.has(fact.method))) && runsWhenReached(node) ? { unconditional: true } : {}),
      ...(inFalseBranch(node) ? { inFalseBranch: true } : {}),
      ...(guarded ? { guarded: true } : {}),
      ...(literalMembershipOnly ? { literalMembershipOnly: true } : {}),
      ...(isWidgetRead && node.hasError ? { unreadable: true } : {}),
      ...(value.kind === "method" && value.viaDBUtils ? { viaDBUtils: true } : {}),
    });
  }

  // #535: the widget an argument's value comes from, when the file shows it plainly.
  const widgetReadAt = new Map<string, string | undefined>();
  for (const call of calls) {
    if (call.module !== "widgets" || !call.known || !WIDGET_READS.has(call.method)) continue;
    widgetReadAt.set(keyOf(call.node), argumentFact(call.args, "name", 0)?.value ?? undefined);
  }
  const widgetReadOf = (node: SyntaxNode | null): string | undefined => {
    if (!node) return undefined;
    if (node.type === "call") return widgetReadAt.get(keyOf(node));
    if (node.type !== "identifier") return undefined;
    const list = bindings.get(node.text) ?? [];
    if (list.length !== 1 || list[0]!.how !== "assign") return undefined;
    const value = list[0]!.value;
    return value.type === "call" ? widgetReadAt.get(keyOf(value)) : undefined;
  };
  for (const call of calls) {
    call.args.forEach((arg, index) => {
      const type = call.argNodes[index]?.type;
      if (call.module === "jobs.taskValues" && (type === "dictionary" || type === "list")) arg.collection = type;
      const read = widgetReadOf(call.argNodes[index] ?? null);
      if (read) arg.widgetRead = read;
    });
  }

  const removesWidgets = calls.some((call) => call.module === "widgets" && WIDGET_REMOVALS.has(call.method));
  const mayCreateWidgets = removesWidgets ? widgetCreatingCalls(root, bindings, resolve) : [];
  const widgetPassOffset = passesWidgetsOffset(root, resolve);
  const taskValuePassOffset = passesWidgetsOffset(root, resolve, "jobs.taskValues");
  const sparkConf = sparkConfOf(root, { literalOf, bindings });
  return {
    calls: calls.map(({ node: _node, argNodes: _argNodes, ...fact }) => fact),
    passesWidgets: widgetPassOffset !== undefined,
    ...(mayCreateWidgets.length > 0 ? { mayCreateWidgets } : {}),
    ...(taskValuePassOffset !== undefined ? { passesTaskValues: true as const } : {}),
    ...(widgetPassOffset !== undefined ? { passesWidgetsOffset: widgetPassOffset } : {}),
    ...importsOf(root),
    ...topImportsOf(root),
    ...(sparkConf ? { sparkConf } : {}),
  };
}

/** See {@link PythonFacts.topImports}. */
function topImportsOf(root: SyntaxNode): Pick<PythonFacts, "topImports"> {
  const found: NonNullable<PythonFacts["topImports"]> = [];
  const written = (name: SyntaxNode | null) => (name?.type === "aliased_import" ? child(name, "name") : name)?.text.replace(/\s+/g, "");
  for (const node of namedChildren(root)) {
    if (node.hasError) continue;
    const names = node.childrenForFieldName("name").map(written).filter((name): name is string => !!name);
    if (node.type === "import_statement") {
      found.push(...names.map((module) => ({ module, names: [], start: node.startIndex })));
    } else if (node.type === "import_from_statement") {
      const module = child(node, "module_name")?.text.replace(/\s+/g, "");
      if (module) found.push({ module, names, start: node.startIndex });
    }
  }
  return found.length > 0 ? { topImports: found } : {};
}

/** See {@link PythonFacts.imports}. */
function importsOf(root: SyntaxNode): Pick<PythonFacts, "imports"> {
  const modules = new Set<string>();
  const visit = (node: SyntaxNode): void => {
    // `if False: import helper` never runs, so it loads nothing (live, serverless, CLI v1.31.0,
    // 2026-12-11, two runs, #1043).
    if ((node.type === "import_statement" || node.type === "import_from_statement") && inFalseBranch(node)) return;
    if (node.type === "import_statement") {
      for (const name of node.childrenForFieldName("name")) {
        const dotted = name?.type === "aliased_import" ? child(name, "name") : name;
        if (dotted) modules.add(dotted.text);
      }
      return;
    }
    if (node.type === "import_from_statement") {
      const from = child(node, "module_name")?.text.replace(/\s+/g, "");
      if (!from) return;
      modules.add(from);
      for (const name of node.childrenForFieldName("name")) {
        const imported = name?.type === "aliased_import" ? child(name, "name") : name;
        if (imported) modules.add(from.endsWith(".") ? `${from}${imported.text}` : `${from}.${imported.text}`);
      }
      return;
    }
    for (const c of namedChildren(node)) visit(c);
  };
  visit(root);
  return modules.size > 0 ? { imports: [...modules] } : {};
}

/** Where a value goes when its parent is one of these: into other code. */
const HANDED_ON = new Set(["argument_list", "keyword_argument", "return_statement", "list", "tuple", "set", "pair", "yield"]);

function passesWidgetsOffset(root: SyntaxNode, resolve: (node: SyntaxNode) => Value, module = "widgets"): number | undefined {
  const candidates = root.descendantsOfType(["identifier", "attribute", "call"]).filter((node): node is SyntaxNode => node !== null);
  for (const node of candidates) {
    const parent = node.parent;
    if (!parent || !HANDED_ON.has(parent.type)) continue;
    // `f(name=value)`: the value, not the keyword.
    if (parent.type === "keyword_argument" && child(parent, "value")?.id !== node.id) continue;
    if (parent.type === "pair" && child(parent, "value")?.id !== node.id) continue;
    // Last of the skips: it walks every ancestor, which is slow on large files (#857).
    if (inFalseBranch(node)) continue;
    const value = resolve(node);
    if (value.kind === "dbutils" || (value.kind === "module" && (value.module === module || (module === "jobs.taskValues" && value.module === "jobs"))) || (value.kind === "method" && value.module === module)) {
      return node.startIndex;
    }
  }
  return undefined;
}

/**
 * The last views read, by text. Each file's checks start together (see collectFileFacts), so the
 * read is kept while it runs: the other checks wait for it instead of each parsing the whole
 * file again (#716). Never fewer than CACHE_MIN, which is larger than the number of files
 * checked at once (FILE_FACT_SCAN_LIMIT), so a read still running is never dropped. Up to
 * CACHE_CHARACTERS of text, so the check after a save reads a bundle's unchanged files from
 * here instead of parsing them all again (#858).
 */
const cache = new Map<string, Promise<PythonFacts>>();
const CACHE_MIN = 32;
const CACHE_CHARACTERS = 20_000_000;
let cachedCharacters = 0;

function forget(text: string): void {
  if (cache.delete(text)) cachedCharacters -= text.length;
}

/** The facts of a Python view (see {@link notebookViews}): offsets are the view's, which are the document's. */
export function pythonFacts(text: string): Promise<PythonFacts> {
  const cached = cache.get(text);
  if (cached) {
    // Used again: last to go.
    cache.delete(text);
    cache.set(text, cached);
    return cached;
  }
  const facts = text.trim() === "" ? Promise.resolve({ calls: [], passesWidgets: false }) : withPythonTree(text, readFacts);
  cache.set(text, facts);
  cachedCharacters += text.length;
  // A failed read isn't kept, so the next check tries again. The callers still get the error.
  facts.catch(() => {
    if (cache.get(text) === facts) forget(text);
  });
  while (cache.size > CACHE_MIN && cachedCharacters > CACHE_CHARACTERS) forget(cache.keys().next().value!);
  return facts;
}
