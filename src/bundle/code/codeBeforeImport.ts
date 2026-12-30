/**
 * Where a file first runs code that may bring a module along: one it writes, copies, downloads or
 * installs itself. There are more ways to do that than can be listed, so it works the other way
 * around: what is listed here can't, and anything else counts (#1397).
 */
import { withPythonTree, type SyntaxNode } from "./pythonParser.js";

const field = (node: SyntaxNode, name: string) => node.childForFieldName(name);
const parts = (node: SyntaxNode) => node.namedChildren.filter((c): c is SyntaxNode => c !== null && c.type !== "comment");
const compact = (node: SyntaxNode | null) => node?.text.replace(/\s+/g, "") ?? "";

/** Python's own functions that only work out a value, or print one. */
const PLAIN_FUNCTIONS = new Set([
  "abs", "all", "any", "bool", "bytes", "dict", "enumerate", "float", "format", "frozenset", "hasattr", "id", "int", "isinstance", "issubclass",
  "len", "list", "max", "min", "print", "range", "repr", "reversed", "round", "set", "sorted", "str", "sum", "tuple", "type", "zip",
  "classmethod", "property", "staticmethod",
]);
/** Modules whose functions and classes do no more than that. */
const PLAIN_MODULES = new Set([
  "argparse", "collections", "dataclasses", "datetime", "decimal", "enum", "json", "logging", "math", "re", "string", "time", "typing", "uuid", "warnings",
  "dlt", "pyspark.pipelines", "pyspark.sql.functions", "pyspark.sql.types", "pyspark.sql.window",
]);
/** Calls written in full, whatever the names in them are bound to. */
const PLAIN_CALLS = /^(?:dbutils\.widgets\.\w+|spark\.conf\.[gs]et|os\.getenv|os\.environ\.get|os\.path\.\w+)$/;
/** The parts of `SparkSession.builder.appName("x").getOrCreate()`. */
const BUILDS_SESSION = new Set(["builder", "appName", "config", "master", "serverless", "profile", "enableHiveSupport"]);
const GETS_SESSION = new Set(["getOrCreate", "getActiveSession", "active"]);

/** Magics that show text, change the language or set up the notebook's display. The caller reads `%pip` and `%run`. */
const MAGIC = /^[ \t]*(?:(?:#|--)[ \t]*MAGIC[ \t]+)?(?:%{1,2}[ \t]*([\w-]+)([^\r\n]*)|!)/gm;
const PLAIN_MAGICS = new Set(["md", "md-sandbox", "sql", "python", "pip", "run", "autoreload", "matplotlib"]);

/** The name an import gives, and the module and name it stands for: `F` for `pyspark.sql.functions`. */
function addImported(node: SyntaxNode, imported: Map<string, string>): void {
  const from = compact(field(node, "module_name"));
  for (const name of node.childrenForFieldName("name")) {
    if (!name) continue;
    const written = compact(name.type === "aliased_import" ? field(name, "name") : name);
    const isAliased = name.type === "aliased_import";
    if (from) imported.set(isAliased ? compact(field(name, "alias")) : written, `${from}.${written}`);
    else imported.set(isAliased ? compact(field(name, "alias")) : written.split(".")[0]!, isAliased ? written : written.split(".")[0]!);
  }
}

/** Whether `logging.getLogger` or `F.col`, by what its first name stands for, is in one of {@link PLAIN_MODULES}. */
function isInPlainModule(callee: string, imported: ReadonlyMap<string, string>): boolean {
  const [first = "", ...rest] = callee.split(".");
  const module = imported.get(first);
  if (module === undefined || !/^[\w.]+$/.test(callee)) return false;
  const names = [...module.split("."), ...rest];
  return names.some((_, index) => PLAIN_MODULES.has(names.slice(0, index + 1).join(".")));
}

/** Whether a call only gets a Spark session. Something done with the session, such as `.addArtifact("x.py")`, doesn't. */
function getsSession(callee: SyntaxNode | null): boolean {
  let part = callee;
  for (let isLast = true; part?.type === "attribute" || part?.type === "call"; part = part.type === "call" ? field(part, "function") : field(part, "object")) {
    if (part.type === "call") continue;
    const name = field(part, "attribute")?.text ?? "";
    if (!BUILDS_SESSION.has(name) && !(isLast && GETS_SESSION.has(name))) return false;
    isLast = false;
  }
  return part?.type === "identifier" && /^(?:Spark|Databricks)Session$/.test(part.text) && callee?.type === "attribute";
}

function firstOtherStatement(root: SyntaxNode, isLocal: (module: string) => boolean): number | undefined {
  const imported = new Map<string, string>();
  /** Names the file gives a function or class of its own, or another value: a call to one runs anything. */
  const own = new Set<string>();

  const isPlainCall = (callee: SyntaxNode | null): boolean => {
    const name = compact(callee);
    if (PLAIN_CALLS.test(name) || getsSession(callee)) return true;
    const first = /^\w+/.exec(name)?.[0] ?? "";
    if (own.has(first)) return false;
    return imported.has(first) ? isInPlainModule(name, imported) : callee?.type === "identifier" && PLAIN_FUNCTIONS.has(name);
  };

  /** Whether running this part does more than work out values. Functions are only defined here, not run. */
  const doesMore = (node: SyntaxNode): boolean => {
    switch (node.type) {
      case "ERROR":
      case "delete_statement":
      case "exec_statement":
        return true;
      case "import_statement":
      case "import_from_statement": {
        addImported(node, imported);
        // At the top of the file the caller follows it. Below that, a module of the bundle may do anything.
        if (node.parent?.type === "module") return false;
        const from = compact(field(node, "module_name"));
        return (from ? [from] : node.childrenForFieldName("name").map((name) => compact(name?.type === "aliased_import" ? field(name, "name") : name))).some(isLocal);
      }
      case "function_definition": {
        own.add(field(node, "name")?.text ?? "");
        const parameters = field(node, "parameters");
        return parameters !== null && doesMore(parameters);
      }
      case "lambda":
        return false;
      case "class_definition":
        own.add(field(node, "name")?.text ?? "");
        break;
      case "decorator": {
        const [what] = parts(node);
        if (what && what.type !== "call" && !isPlainCall(what)) return true;
        break;
      }
      case "assignment":
      case "augmented_assignment": {
        const left = field(node, "left");
        // `sys.path[:0] = ...` and `module.name = ...` change something outside the file.
        if (left && (left.type !== "identifier" && left.descendantsOfType(["attribute", "subscript"]).length > 0)) return true;
        for (const name of left?.type === "identifier" ? [left] : left?.descendantsOfType("identifier") ?? []) if (name) own.add(name.text);
        break;
      }
      case "call":
        if (!isPlainCall(field(node, "function"))) return true;
        break;
    }
    return parts(node).some(doesMore);
  };

  return parts(root).find((statement) => statement.hasError || doesMore(statement))?.startIndex;
}

/**
 * The offset of the first code in a file that may bring a module along, `undefined` when there is none.
 *
 * @param document The whole text, for a notebook's magics. `python` is its Python alone, with the same offsets.
 * @param isLocal Whether a module is one of the bundle's own.
 */
export async function firstOtherCode(document: string, python: string, isLocal: (module: string) => boolean): Promise<number | undefined> {
  const magic = [...document.matchAll(MAGIC)].find(([, name, rest]) =>
    !(name && (PLAIN_MAGICS.has(name.toLowerCase()) || (name === "load_ext" && rest?.trim() === "autoreload"))))?.index;
  const statement = await withPythonTree(python, (root) => firstOtherStatement(root, isLocal));
  return magic === undefined ? statement : Math.min(magic, statement ?? magic);
}
