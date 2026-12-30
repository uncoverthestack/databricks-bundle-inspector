/**
 * The Spark settings a Python file reads and sets by name (#1125), from its syntax tree.
 *
 * A read counts only when the file shows it runs and nothing catches its failure:
 * `spark.conf.get("name")` with one argument, at the top of the file, in a function that
 * defines a table or view, or in a function one of those calls. A read in a branch, a loop,
 * a `try`, a `with`, a class, a lambda or a function nobody calls is left out, as it may
 * never run or may be handled.
 *
 * Settings the file sets are read loosely, the other way around: any call that may set a name
 * counts, wherever it is, and one whose name is built at run time makes them unknown.
 */
import type { SyntaxNode } from "./pythonParser.js";

export interface SparkConfRead {
  name: string;
  /** Offset of the call in the text. */
  start: number;
}

export interface SparkConfFacts {
  reads: SparkConfRead[];
  /** Names given to `spark.conf.set`, a session builder's `config`, or `SET` in SQL text. */
  sets: string[];
  /** A name set here is only known at run time, so any name may be set. */
  setsUnknown?: true;
  /** The Spark session itself goes to other code, such as `configure(spark)`: see {@link handsSpark}. */
  handsSpark?: true;
}

/** How a name gets its value, as pythonFacts.ts collects it. */
interface NameBinding {
  how: string;
  value?: SyntaxNode;
}

export interface SparkConfTools {
  /** A plain string literal's text, else `null`. */
  literalOf: (node: SyntaxNode | null) => string | null;
  bindings: ReadonlyMap<string, readonly NameBinding[]>;
}

const field = (node: SyntaxNode, name: string) => node.childForFieldName(name);
const parts = (node: SyntaxNode) => node.namedChildren.filter((c): c is SyntaxNode => c !== null && c.type !== "comment");
const compact = (node: SyntaxNode | null) => node?.text.replace(/\s+/g, "") ?? "";

/** Parents under which a part always runs once they do. */
const ALWAYS_RUN = new Set([
  "block", "expression_statement", "assignment", "augmented_assignment", "named_expression", "return_statement",
  "call", "argument_list", "keyword_argument", "attribute", "subscript", "parenthesized_expression",
  "string", "interpolation", "concatenated_string", "binary_operator", "unary_operator", "not_operator",
  "list", "tuple", "set", "dictionary", "pair", "expression_list", "list_splat", "dictionary_splat",
  "decorator", "decorated_definition",
]);

/** Decorators whose function a pipeline calls to define a table or view, each time it starts. */
const DATASET_DECORATORS = new Set(["table", "view", "materialized_view", "temporary_view", "append_flow"]);
const PIPELINE_MODULES = new Set(["dlt", "pyspark.pipelines"]);

/** The names a file gives the pipelines module: `import dlt`, `from pyspark import pipelines as dp`. */
function pipelineModuleNames(root: SyntaxNode): Set<string> {
  const names = new Set<string>();
  for (const node of root.descendantsOfType(["import_statement", "import_from_statement"])) {
    if (!node) continue;
    const from = node.type === "import_from_statement" ? `${compact(field(node, "module_name"))}.` : "";
    for (const name of node.childrenForFieldName("name")) {
      if (!name) continue;
      const aliased = name.type === "aliased_import";
      const module = compact(aliased ? field(name, "name") : name);
      if (PIPELINE_MODULES.has(`${from}${module}`)) names.add(aliased ? compact(field(name, "alias")) : module);
    }
  }
  return names;
}

/** `SET name = value` in SQL text. An `UPDATE ... SET column = ...` counts too, which only leaves a name out. */
const SQL_SET = /\bSET\s+`?([\w.-]+)`?\s*=/gi;
const SQL_SET_UNKNOWN = /\bSET\s+[`"']?\$?\{/i;

export function namesSetInSql(text: string): { names: string[]; unknown: boolean } {
  return { names: [...text.matchAll(SQL_SET)].map((match) => match[1]!), unknown: SQL_SET_UNKNOWN.test(text) };
}

/** The module each imported name comes from: `delta.tables` for `DeltaTable`. */
function importedFrom(root: SyntaxNode): Map<string, string> {
  const modules = new Map<string, string>();
  for (const node of root.descendantsOfType(["import_statement", "import_from_statement"])) {
    if (!node) continue;
    const from = compact(field(node, "module_name"));
    for (const name of node.childrenForFieldName("name")) {
      if (!name) continue;
      const written = compact(name.type === "aliased_import" ? field(name, "name") : name);
      const local = name.type === "aliased_import" ? compact(field(name, "alias")) : written.split(".")[0]!;
      modules.set(local, from || written);
    }
  }
  return modules;
}

/** Python's own functions that only look at what they are given. */
const ONLY_LOOKS = new Set(["print", "isinstance", "issubclass", "type", "id", "str", "repr", "bool", "hasattr", "callable"]);
/** Parts that pass a value on to what they are in: `[spark]`, `session or spark`, `spark=spark`. */
const PASSES_ON = new Set([
  "parenthesized_expression", "conditional_expression", "boolean_operator", "list", "tuple", "set", "dictionary", "pair",
  "expression_list", "list_splat", "dictionary_splat", "keyword_argument", "named_expression",
]);
/** Places that use a value or give it a name, and hand it to nothing. */
const KEEPS = new Set([
  "module", "block", "expression_statement", "if_statement", "elif_clause", "while_statement", "assert_statement", "comparison_operator",
  "not_operator", "parameters", "lambda_parameters", "typed_parameter", "dotted_name", "aliased_import", "import_statement", "import_from_statement",
  "global_statement", "nonlocal_statement", "delete_statement", "type", "pattern_list", "tuple_pattern", "as_pattern_target",
]);
/** `SparkSession.getActiveSession()` and the other ways to get one. */
const GETS_SESSION = new Set(["getActiveSession", "active", "getOrCreate", "create", "newSession"]);

/**
 * Whether the file gives the Spark session to code that may set any name with it. What that code
 * does isn't followed: anything but Python's own functions, PySpark and Delta counts, and so does
 * a use that isn't listed here.
 */
function handsSpark(root: SyntaxNode, bindings: SparkConfTools["bindings"]): boolean {
  // Most files only have `spark.table(...)` and the like: skip the walk.
  if (!/\bspark\b(?!\s*\.)|\.\s*spark\b|\b(?:Spark|Databricks)Session\b/.test(root.text)) return false;
  const modules = importedFrom(root);
  const onlyUses = (callee: SyntaxNode | null): boolean => {
    const name = /^\w+/.exec(callee?.text ?? "")?.[0] ?? "";
    const given = bindings.get(name) ?? [];
    if (given.length === 0) return callee?.type === "identifier" && ONLY_LOOKS.has(name);
    return given.length === 1 && /^(?:pyspark|delta)\b/.test(modules.get(name) ?? "");
  };

  /** Names the session goes by, also as an attribute: `self.spark`. */
  const names = new Set(["spark"]);
  /** Every name in the file, and every call that gets a session. */
  const uses = root.descendantsOfType(["identifier", "call"]).flatMap((node) => {
    if (!node) return [];
    if (node.type === "call") {
      const callee = field(node, "function");
      const gets = callee?.type === "attribute" && GETS_SESSION.has(field(callee, "attribute")?.text ?? "") && /\b(?:Spark|Databricks)Session\b/.test(callee.text);
      return gets ? [{ node, name: "spark" }] : [];
    }
    return [{ node, name: node.text }];
  });
  /** The whole of `self.spark` for its last part; nothing for the name in `f(spark=x)`. */
  const sessionAt = (node: SyntaxNode): SyntaxNode | undefined => {
    const parent = node.parent;
    if (parent?.type === "attribute" && field(parent, "attribute")?.id === node.id) return parent;
    return parent?.type === "keyword_argument" && field(parent, "name")?.id === node.id ? undefined : node;
  };

  /** Whether one use hands the session on. A new name for it is added to `names`. */
  const isHanded = (session: SyntaxNode): boolean => {
    for (let node = session, parent = node.parent; parent; node = parent, parent = parent.parent) {
      if (parent.type === "named_expression") names.add(field(parent, "name")?.text ?? "");
      if (PASSES_ON.has(parent.type)) continue;
      if (KEEPS.has(parent.type)) return false;
      const is = (name: string) => field(parent!, name)?.id === node.id;
      switch (parent.type) {
        case "attribute": return !is("object");
        case "call": return !is("function");
        case "argument_list": return !onlyUses(parent.parent && field(parent.parent, "function"));
        case "function_definition":
        case "class_definition": return !is("name");
        case "for_statement": return !is("left");
        case "assignment": {
          if (!is("right")) return false;
          const target = field(parent, "left");
          // `mylib.session = spark` gives it to that module.
          if (target?.type !== "identifier" && modules.has(/^\w+/.exec(target?.text ?? "")?.[0] ?? "")) return true;
          const name = target?.type === "attribute" ? field(target, "attribute")?.text : /^\w+$/.exec(target?.text ?? "")?.[0];
          if (!name) return true;
          names.add(name);
          // `s = session = spark` gives it two names.
          if (parent.parent?.type === "assignment") continue;
          return false;
        }
        case "default_parameter":
        case "typed_default_parameter":
          if (is("value")) names.add(field(parent, "name")?.text ?? "");
          return false;
        default: return true;
      }
    }
    return false;
  };

  for (let known = 0; known < names.size;) {
    known = names.size;
    if (uses.some(({ node, name }) => {
      const session = names.has(name) ? sessionAt(node) : undefined;
      return session !== undefined && isHanded(session);
    })) return true;
  }
  return false;
}

/** `undefined` when the file neither reads nor sets one, nor hands the session on. */
export function sparkConfOf(root: SyntaxNode, tools: SparkConfTools): SparkConfFacts | undefined {
  const own = settingsOf(root, tools);
  return handsSpark(root, tools.bindings) ? { reads: [], sets: [], ...own, handsSpark: true } : own;
}

function settingsOf(root: SyntaxNode, { literalOf, bindings }: SparkConfTools): SparkConfFacts | undefined {
  // Most files have none: skip the walk.
  const text = root.text;
  if (!/\bconf\b|\bsetConf\b|\bbuilder\b/.test(text) && !(/\.\s*sql\s*\(/.test(text) && /\bSET\b/i.test(text))) return undefined;

  const calls = root.descendantsOfType("call").filter((node): node is SyntaxNode => node !== null);
  const pipelineNames = pipelineModuleNames(root);

  /** `spark` is the notebook's own session, or one the file gets from Spark itself. */
  const sparkIsKnown = (bindings.get("spark") ?? []).every((binding) =>
    binding.how === "import" || binding.how === "parameter" ||
    (binding.how === "assign" && /\b(SparkSession|DatabricksSession)\b/.test(binding.value?.text ?? "")));

  /** `spark.conf`, or a name assigned from one. */
  const isConf = (node: SyntaxNode | null): boolean => {
    if (!node) return false;
    if (/(^|\.)conf$/.test(compact(node))) return true;
    return node.type === "identifier" &&
      (bindings.get(node.text) ?? []).some((binding) => binding.how === "assign" && /(^|\.)conf$/.test(compact(binding.value ?? null)));
  };

  const runs = (start: SyntaxNode, seen: ReadonlySet<number>): boolean => {
    for (let node = start, parent = node.parent; parent; node = parent, parent = parent.parent) {
      if (parent.type === "module") return true;
      if (ALWAYS_RUN.has(parent.type)) continue;
      switch (parent.type) {
        // The condition is always worked out; the branches may not run.
        case "if_statement":
        case "while_statement":
          if (field(parent, "condition")?.id === node.id) continue;
          return false;
        case "for_statement":
          if (field(parent, "right")?.id === node.id) continue;
          return false;
        case "conditional_expression":
          if (parts(parent)[1]?.id === node.id) continue;
          return false;
        case "boolean_operator":
          if (field(parent, "left")?.id === node.id) continue;
          return false;
        case "comparison_operator":
          // `a < b < c` may stop before `c`.
          if (parts(parent).slice(0, 2).some((part) => part.id === node.id)) continue;
          return false;
        case "function_definition":
          if (field(parent, "body")?.id === node.id && functionRuns(parent, seen)) return true;
          return false;
        default:
          return false;
      }
    }
    return false;
  };

  const functionRuns = (definition: SyntaxNode, seen: ReadonlySet<number>): boolean => {
    if (seen.has(definition.id) || seen.size >= 8) return false;
    // An async function or a generator runs its body later, if at all.
    if (definition.children.some((c) => c?.type === "async") || definition.descendantsOfType("yield").length > 0) return false;
    const next = new Set(seen).add(definition.id);
    const outer = definition.parent;
    if (outer?.type === "decorated_definition") {
      const decorators = parts(outer).filter((c) => c.type === "decorator").map((decorator) => /^@(\w+)\.(\w+)/.exec(compact(decorator)));
      // Another decorator may catch the failure or never call the function.
      if (!decorators.every((match) => match && pipelineNames.has(match[1]!))) return false;
      return decorators.some((match) => DATASET_DECORATORS.has(match![2]!)) && runs(outer, next);
    }
    const name = field(definition, "name")?.text ?? "";
    if ((bindings.get(name) ?? []).length !== 1) return false;
    return calls.some((call) => {
      const callee = field(call, "function");
      return callee?.type === "identifier" && callee.text === name && runs(call, next);
    });
  };

  const reads: SparkConfRead[] = [];
  const sets = new Set<string>();
  let setsUnknown = false;

  for (const call of calls) {
    const callee = field(call, "function");
    if (callee?.type !== "attribute") continue;
    const method = field(callee, "attribute")?.text;
    const owner = field(callee, "object");
    const list = field(call, "arguments");
    const args = list?.type === "argument_list" ? parts(list) : [];
    const first = args[0] ?? null;
    const keyword = first?.type === "keyword_argument" ? field(first, "name")?.text : undefined;
    const literal = literalOf(keyword ? field(first!, "value") : first);

    if (method === "get" && compact(owner) === "spark.conf") {
      if (!sparkIsKnown || call.hasError || args.length !== 1 || literal === null) continue;
      if (keyword !== undefined && keyword !== "key") continue;
      if (runs(call, new Set())) reads.push({ name: literal, start: call.startIndex });
    } else if (method === "set" || method === "setConf") {
      const key = args.find((arg) => arg.type === "keyword_argument" && field(arg, "name")?.text === "key");
      const name = key ? literalOf(field(key, "value")) : literal;
      if (name !== null) sets.add(name);
      else if (method === "setConf" || isConf(owner)) setsUnknown = true;
    } else if (method === "config" && compact(owner).includes("builder")) {
      if (literal !== null && keyword === undefined) sets.add(literal);
      else setsUnknown = true;
    } else if (method === "sql" && first) {
      const set = namesSetInSql(first.text);
      for (const name of set.names) sets.add(name);
      if (set.unknown) setsUnknown = true;
    }
  }

  // `spark.conf` or its `set` handed to other code, which may set any name.
  for (const node of root.descendantsOfType("attribute")) {
    if (!node || !/^\w+\.conf(\.set)?$/.test(compact(node))) continue;
    const parent = node.parent;
    if (!parent) continue;
    const handedOn = parent.type === "argument_list" || (parent.type === "keyword_argument" && field(parent, "value")?.id === node.id) ||
      parent.type === "return_statement";
    const setAlone = node.text.endsWith("set") && !(parent.type === "call" && field(parent, "function")?.id === node.id);
    if (handedOn || setAlone) setsUnknown = true;
  }

  if (reads.length === 0 && sets.size === 0 && !setsUnknown) return undefined;
  return { reads, sets: [...sets], ...(setsUnknown ? { setsUnknown: true as const } : {}) };
}
