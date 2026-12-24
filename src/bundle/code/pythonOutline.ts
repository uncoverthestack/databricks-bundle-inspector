/**
 * A Python file as a plain outline (#437): its functions, classes, calls, imports and the names
 * it sets, copied out of the syntax tree so files that import each other can be read together.
 * The tree itself lives in WebAssembly memory and is freed at once (see {@link withPythonTree}).
 *
 * Only what the pipeline reader needs is kept; everything else is an `other` node with its
 * children, so a call inside it is still found.
 */
import { decodedString } from "./pythonTokenizer.js";
import { withPythonTree, type SyntaxNode } from "./pythonParser.js";

/** How a name is used: `dp` in `dp.table` is an object, `table` in `table()` is called. */
export type PyUse = "object" | "called" | "decorator" | "value";

interface PyBase {
  /** Offsets in the outline's text. */
  start: number;
  end: number;
  children: PyNode[];
  /** The function, lambda or class the code is in; none at the top of the file. */
  scope?: PyScope;
}

export interface PyArgument {
  keyword?: string;
  /** `*args` or `**kwargs`. */
  splat?: true;
  value: PyNode;
}

export type PyName = PyBase & { kind: "name"; id: string; use: PyUse };
export type PyAttribute = PyBase & { kind: "attribute"; object: PyNode; attr: string; use: PyUse };
export type PyCall = PyBase & {
  kind: "call";
  func: PyNode;
  args: PyArgument[];
  decorator?: true;
  /** What the call's result is called with at once: `f` in `dp.table(name="a")(f)`. */
  appliedTo?: PyNode;
};
export type PyFunction = PyBase & { kind: "function"; name: string; params: string[]; decorators: PyNode[] };
export type PyLambda = PyBase & { kind: "lambda"; params: string[] };
export type PyClass = PyBase & { kind: "class"; name: string; bases: PyNode[]; decorators: PyNode[] };
export type PyScope = PyFunction | PyLambda | PyClass;
export type PyNode =
  | PyName
  | PyAttribute
  | PyCall
  | PyFunction
  | PyLambda
  | PyClass
  | (PyBase & { kind: "string"; value: string })
  /** Texts joined into one: an f-string, `"a" "b"` or `a + b`. */
  | (PyBase & { kind: "joined" })
  | (PyBase & { kind: "other" });

export interface PyImport {
  /** Leading dots of a relative import. */
  dots: number;
  module: string;
  /** The name after `from ... import`; `*` for all of them. */
  item?: string;
  as?: string;
  start: number;
}

/** How often a scope sets a name, and its value when that is a plain `name = value`. */
export interface PyBinding {
  times: number;
  value?: PyNode;
}

export interface PythonOutline {
  text: string;
  imports: PyImport[];
  functions: PyFunction[];
  classes: PyClass[];
  calls: PyCall[];
  /** Every name and attribute that is read. */
  uses: Array<PyName | PyAttribute>;
  /** Names set in each scope; `undefined` is the top of the file. */
  bindings: Map<PyScope | undefined, Map<string, PyBinding>>;
  /** Where the first syntax error is. */
  errorAt?: number;
}

const named = (node: SyntaxNode): SyntaxNode[] => node.namedChildren.filter((c): c is SyntaxNode => c !== null && c.type !== "comment");
const field = (node: SyntaxNode, name: string): SyntaxNode | null => node.childForFieldName(name);

/** The name in a parameter, a loop or `as` target such as `a, (b, *c)`. */
function targetNames(node: SyntaxNode | null): string[] {
  if (!node) return [];
  if (node.type === "identifier") return [node.text];
  if (node.type === "attribute" || node.type === "subscript" || node.type === "type") return [];
  const name = field(node, "name");
  return name && node.type.endsWith("parameter") ? targetNames(name) : named(node).flatMap(targetNames);
}

function firstError(root: SyntaxNode): number | undefined {
  if (!root.hasError) return undefined;
  let node = root;
  for (;;) {
    const next = node.children.find((c): c is SyntaxNode => c !== null && (c.hasError || c.isMissing));
    if (!next || node.type === "ERROR") return node.startIndex;
    node = next;
  }
}

function outlineOf(text: string, root: SyntaxNode): PythonOutline {
  const outline: PythonOutline = { text, imports: [], functions: [], classes: [], calls: [], uses: [], bindings: new Map() };

  const bind = (scope: PyScope | undefined, name: string, value?: PyNode) => {
    let names = outline.bindings.get(scope);
    if (!names) outline.bindings.set(scope, (names = new Map()));
    const known = names.get(name);
    names.set(name, known ? { times: known.times + 1 } : { times: 1, ...(value ? { value } : {}) });
  };
  const base = (node: SyntaxNode, scope: PyScope | undefined, children: PyNode[] = []): PyBase =>
    ({ start: node.startIndex, end: node.endIndex, children, ...(scope ? { scope } : {}) });
  const all = (nodes: readonly SyntaxNode[], scope: PyScope | undefined): PyNode[] => nodes.flatMap((node) => {
    const converted = convert(node, scope);
    return converted ? [converted] : [];
  });

  function stringNode(node: SyntaxNode, scope: PyScope | undefined): PyNode {
    const prefix = /^[A-Za-z]*/.exec(node.text)![0];
    if (node.hasError || /b/i.test(prefix)) return { kind: "other", ...base(node, scope) };
    const parts: PyNode[] = [];
    for (const part of named(node)) {
      if (part.type === "string_content") {
        const written = /f/i.test(prefix) ? part.text.replace(/\{\{/g, "{").replace(/\}\}/g, "}") : part.text;
        parts.push({ kind: "string", value: decodedString(written, prefix) ?? "", ...base(part, scope) });
      } else if (part.type === "interpolation") {
        const expression = field(part, "expression");
        const inner = expression && convert(expression, scope);
        // `{x!r}` and `{x:>3}` change the text, so its value isn't x's.
        const plain = inner && !field(part, "type_conversion") && !field(part, "format_specifier");
        parts.push(plain ? inner : { kind: "other", ...base(expression ?? part, scope, inner ? [inner] : []) });
      }
    }
    if (parts.every((part) => part.kind === "string")) {
      return { kind: "string", value: parts.map((part) => (part.kind === "string" ? part.value : "")).join(""), ...base(node, scope) };
    }
    return { kind: "joined", ...base(node, scope, parts) };
  }

  function argumentsOf(node: SyntaxNode | null, scope: PyScope | undefined): PyArgument[] {
    if (!node) return [];
    if (node.type !== "argument_list") return all([node], scope).map((value) => ({ value }));
    return named(node).flatMap((argument): PyArgument[] => {
      const written = argument.type === "keyword_argument" ? field(argument, "value")
        : argument.type === "list_splat" || argument.type === "dictionary_splat" ? named(argument)[0] : argument;
      const value = written && convert(written, scope);
      if (!value) return [];
      if (argument.type === "keyword_argument") return [{ keyword: field(argument, "name")?.text ?? "", value }];
      return [argument === written ? { value } : { splat: true, value }];
    });
  }

  /** A function, lambda or class: its defaults, bases and decorators belong to the code around it. */
  function definition(node: SyntaxNode, scope: PyScope | undefined, decorators: PyNode[]): PyNode {
    const name = field(node, "name")?.text ?? "";
    const parameters = field(node, "parameters");
    const params = (parameters ? named(parameters) : []).flatMap(targetNames);
    let made: PyScope;
    if (node.type === "class_definition") {
      const bases = argumentsOf(field(node, "superclasses"), scope).map((argument) => argument.value);
      made = { kind: "class", name, bases, decorators, ...base(node, scope) };
      outline.classes.push(made);
    } else if (node.type === "lambda") {
      made = { kind: "lambda", params, ...base(node, scope) };
    } else {
      made = { kind: "function", name, params, decorators, ...base(node, scope) };
      outline.functions.push(made);
    }
    if (name) bind(scope, name);
    for (const parameter of params) bind(made, parameter);
    for (const parameter of parameters ? named(parameters) : []) {
      const value = field(parameter, "value");
      if (value) convert(value, scope);
    }
    const body = field(node, "body");
    if (body) made.children = all([body], made);
    return made;
  }

  function importNames(node: SyntaxNode, scope: PyScope | undefined): void {
    const from = field(node, "module_name");
    const written = from?.text.replace(/\s+/g, "") ?? "";
    const dots = /^\.*/.exec(written)![0].length;
    const start = node.startIndex;
    if (named(node).some((c) => c.type === "wildcard_import")) outline.imports.push({ dots, module: written.slice(dots), item: "*", start });
    for (const name of node.childrenForFieldName("name")) {
      if (!name) continue;
      const aliased = name.type === "aliased_import";
      const imported = (aliased ? field(name, "name")?.text : name.text) ?? "";
      const as = aliased ? field(name, "alias")?.text : undefined;
      bind(scope, as ?? (from ? imported : imported.split(".")[0]!));
      outline.imports.push({ dots, module: from ? written.slice(dots) : imported, ...(from ? { item: imported } : {}), ...(as ? { as } : {}), start });
    }
  }

  function convert(node: SyntaxNode, scope: PyScope | undefined, use: PyUse = "value"): PyNode | undefined {
    switch (node.type) {
      case "comment":
      case "type":
        return undefined;
      case "identifier": {
        const made: PyName = { kind: "name", id: node.text, use, ...base(node, scope) };
        outline.uses.push(made);
        return made;
      }
      case "attribute": {
        const object = field(node, "object");
        const inner = object && convert(object, scope, "object");
        if (!inner) return { kind: "other", ...base(node, scope) };
        const made: PyAttribute = { kind: "attribute", object: inner, attr: field(node, "attribute")?.text ?? "", use, ...base(node, scope, [inner]) };
        outline.uses.push(made);
        return made;
      }
      case "call": {
        const written = field(node, "function");
        const func = written && convert(written, scope, "called");
        if (!func) return { kind: "other", ...base(node, scope) };
        const args = argumentsOf(field(node, "arguments"), scope);
        const made: PyCall = { kind: "call", func, args, ...(use === "decorator" ? { decorator: true } : {}), ...base(node, scope, [func, ...args.map((argument) => argument.value)]) };
        const [first] = args;
        if (func.kind === "call" && first) func.appliedTo = first.value;
        outline.calls.push(made);
        return made;
      }
      case "string":
        return stringNode(node, scope);
      case "concatenated_string":
        return { kind: "joined", ...base(node, scope, all(named(node), scope)) };
      case "binary_operator": {
        const sides = [field(node, "left"), field(node, "right")].filter((side) => side !== null);
        return { kind: field(node, "operator")?.text === "+" ? "joined" : "other", ...base(node, scope, all(sides, scope)) };
      }
      case "parenthesized_expression": {
        const inner = named(node);
        return inner.length === 1 ? convert(inner[0]!, scope, use) : { kind: "other", ...base(node, scope, all(inner, scope)) };
      }
      case "decorated_definition": {
        const decorators = named(node).filter((c) => c.type === "decorator").flatMap((c) => {
          const expression = named(c)[0];
          const made = expression && convert(expression, scope, "decorator");
          return made ? [made] : [];
        });
        const defined = field(node, "definition");
        return defined ? definition(defined, scope, decorators) : undefined;
      }
      case "function_definition":
      case "class_definition":
      case "lambda":
        return definition(node, scope, []);
      case "assignment": {
        const left = field(node, "left");
        const right = field(node, "right");
        const value = right && convert(right, scope);
        if (left?.type === "identifier" && right?.type !== "assignment") {
          if (value) bind(scope, left.text, value);
          return value ?? undefined;
        }
        for (const name of targetNames(left)) bind(scope, name);
        // `self.reader = dp`: the target is code too.
        const target = left && left.type !== "identifier" ? convert(left, scope, "object") : undefined;
        return { kind: "other", ...base(node, scope, [...(target ? [target] : []), ...(value ? [value] : [])]) };
      }
      case "import_statement":
      case "import_from_statement":
        importNames(node, scope);
        return undefined;
      case "augmented_assignment":
      case "for_statement":
      case "for_in_clause":
        for (const name of targetNames(field(node, "left"))) bind(scope, name);
        break;
      case "named_expression":
        for (const name of targetNames(field(node, "name"))) bind(scope, name);
        break;
      case "as_pattern_target":
        for (const name of targetNames(node)) bind(scope, name);
        return undefined;
      case "global_statement":
      case "nonlocal_statement":
        // Set from inside a function, so its value at the top isn't its only one.
        for (const name of targetNames(node)) { bind(undefined, name); bind(undefined, name); }
        return undefined;
    }
    return { kind: "other", ...base(node, scope, all(named(node), scope)) };
  }

  all(named(root), undefined);
  const errorAt = firstError(root);
  return { ...outline, ...(errorAt === undefined ? {} : { errorAt }) };
}

/** Outlines by text, so the check after a save only reads the files that changed. */
const cache = new Map<string, Promise<PythonOutline>>();
const CACHE_FILES = 400;

/** The outline of a Python view (see `notebookViews`). Shared: callers must not change it. */
export function pythonOutline(text: string): Promise<PythonOutline> {
  const known = cache.get(text);
  if (known) {
    cache.delete(text);
    cache.set(text, known);
    return known;
  }
  const outline = withPythonTree(text, (root) => outlineOf(text, root));
  cache.set(text, outline);
  // A failed read isn't kept, so the next check tries again. The callers still get the error.
  outline.catch(() => { if (cache.get(text) === outline) cache.delete(text); });
  if (cache.size > CACHE_FILES) cache.delete(cache.keys().next().value!);
  return outline;
}

/** Every node in some code, itself included. A nested function's decorators and defaults are not in it. */
export function* walk(node: PyNode): Generator<PyNode> {
  const waiting = [node];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    yield next;
    for (let i = next.children.length - 1; i >= 0; i--) waiting.push(next.children[i]!);
  }
}

/** `a.b.c` as text, when the code is only that. */
export function dottedName(node: PyNode): string | undefined {
  if (node.kind === "name") return node.id;
  if (node.kind !== "attribute") return undefined;
  const object = dottedName(node.object);
  return object === undefined ? undefined : `${object}.${node.attr}`;
}
