/**
 * Reads a pipeline's Python sources, without running anything, and says which tables they
 * create and which each one reads (#437), in the same shape as the SQL reader, so both draw the
 * same data flow.
 *
 * This is the best that can be seen in the code, and it says where it may be more. A name that
 * is only set when the code runs is shown as its code, `orders_{region}`; a table whose code
 * calls something the bundle doesn't have "may read more"; and code that may create tables out
 * of sight is listed with its line. Nothing is dropped silently.
 *
 * Followed: names written out, a function's own name, constants (also imported), settings with a
 * value in the pipeline's `configuration`, and texts joined from those; local modules, at any
 * depth, and the pipeline module when a local file passes it on; for what a table reads, the
 * project's own functions and methods. Not followed: values passed to a function, loops over
 * lists, and frameworks installed as packages.
 *
 * The functions are the ones in Databricks' Python reference (checked 2026-12-24), with the
 * older `dlt` names: https://docs.databricks.com/aws/en/ldp/developer/python-ref
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  DATABRICKS_PACKAGES,
  INSTALLED_PACKAGES,
  PYTHON_FUNCTIONS,
  PYTHON_METHODS,
  SPARK_METHODS,
} from "./code/pythonKnownNames.js";
import {
  dottedName,
  pythonOutline,
  walk,
  type PyCall,
  type PyFunction,
  type PyLambda,
  type PyNode,
  type PyScope,
  type PythonOutline,
} from "./code/pythonOutline.js";
import { STANDARD_LIBRARY } from "./localImports.js";
import { own } from "./ownKeys.js";
import { READS_AT_RUN_TIME } from "./pipelineDataFlow.js";
import { readPipelineSql, tokenize, type NameAtRunTime, type PipelineDatasetKind, type PipelineSqlResult } from "./pipelineSql.js";
import { sourceLineAt, viewsFor } from "./taskFileDetections.js";

export interface PipelinePythonFile {
  file: string;
  result: PipelineSqlResult;
}

export interface PipelinePython {
  files: PipelinePythonFile[];
  /** Local modules the sources import, at any depth: they are read too. */
  modules: string[];
}

const PIPELINE_MODULES = new Set(["dlt", "pyspark.pipelines"]);

/** Decorators that make a table or view from a function, and what they make. */
const TABLE_DECORATORS: Record<string, PipelineDatasetKind> = {
  table: "table",
  materialized_view: "materialized_view",
  temporary_view: "view",
  view: "view",
};
/** Calls and decorators that make something flows write to. */
const TARGETS: Record<string, PipelineDatasetKind> = {
  create_table: "table",
  create_streaming_table: "streaming_table",
  create_streaming_live_table: "streaming_table",
  create_target_table: "streaming_table",
  create_sink: "sink",
  foreach_batch_sink: "sink",
  foreach_sink: "sink",
  create_auto_router: "router",
};
const FLOW_DECORATORS = new Set(["append_flow", "update_flow", "merge_flow", "replace_flow"]);
const CDC_CALLS = new Set(["create_auto_cdc_flow", "create_auto_cdc_from_snapshot_flow", "apply_changes", "apply_changes_from_snapshot"]);
const PIPELINE_READS = new Set(["read", "read_stream", "readStream"]);
const DEFINES = (api: string) => Object.hasOwn(TABLE_DECORATORS, api) || Object.hasOwn(TARGETS, api) || FLOW_DECORATORS.has(api) || CDC_CALLS.has(api);

const FILE_READERS = new Set(["csv", "json", "parquet", "orc", "text", "textFile", "xml", "binaryFile"]);
const TEMP_VIEWS = new Set(["createOrReplaceTempView", "createTempView", "registerTempTable", "createOrReplaceGlobalTempView", "createGlobalTempView"]);
const RUNS_BY_NAME = new Set(["exec", "eval", "importlib.import_module", "import_module", "__import__", "runpy.run_path", "dbutils.notebook.run"]);

/** Spark methods that run a function on the workers, away from the tables, so it can't read one. */
const RUNS_ON_WORKERS = new Set([
  "map", "flatMap", "mapPartitions", "mapPartitionsWithIndex", "foreach", "foreachPartition", "mapInPandas", "mapInArrow",
  "applyInPandas", "applyInArrow", "applyInPandasWithState", "transformWithState", "transformWithStateInPandas", "register",
]);

/** Enough for any real pipeline; past it, the rest is reported as not followed. */
const MAX_FILES = 300;
const MAX_FUNCTIONS = 200;
/** How many files a name may be passed on through. */
const MAX_LINKS = 10;
/** How many pieces of code one name is put together from. */
const MAX_PIECES = 2_000;

const isFile = (file: string) => { try { return statSync(file).isFile(); } catch { return false; } };
const isFolder = (folder: string) => { try { return statSync(folder).isDirectory(); } catch { return false; } };

/** Python's own module, or a package Databricks compute has. */
export function isInstalled(module: string): boolean {
  const [top = "", next] = module.split(".");
  if (top === "databricks") return next === undefined || DATABRICKS_PACKAGES.has(next);
  return STANDARD_LIBRARY.has(top) || INSTALLED_PACKAGES.has(top) || top === "dbutils";
}
/** Packages that read tables; any other installed one has no `table()` or `load()` of Spark's. */
const readsTables = (module: string) => /^(?:pyspark|delta|databricks|dlt)\b/.test(module) && !/^pyspark\.sql\.(?:functions|types|window)\b/.test(module);

/** A piece of a name: text that is known, or the code that sets it at run time. */
type Piece = { text: string } | { code: string; node: PyNode };
type Text = Piece[];
const isKnown = (text: Text) => text.every((piece) => "text" in piece);
/** Whether any letter of the name is known: `{catalog}.sales.orders`, not `{catalog}.{table}`. */
const isPartlyKnown = (text: Text) => text.some((piece) => "text" in piece && /\w/.test(piece.text));

/** `F.udf`, `@pandas_udf("string")`: what it makes runs on the workers too. */
const makesUdf = (node: PyNode) => /(?:^|\.)(?:pandas_)?udf$/.test(dottedName(node.kind === "call" ? node.func : node) ?? "");
const notInBundle = (does: "calls" | "uses", module: string) => `${does} ${module}, which isn't in the bundle`;
const atRunTime = (text: Text): NameAtRunTime => (isPartlyKnown(text) ? "part" : "all");

/**
 * Whether SQL starts as a query, past its comments and brackets. Goes through the text once: a
 * single pattern for this took minutes on a run of comment marks.
 */
function isQuery(sql: string): boolean {
  const first = tokenize(sql)[0]?.find(({ text }) => text !== "(");
  return first?.kind === "word" && /^(?:SELECT|WITH|FROM|TABLE|VALUES)\b/.test(first.upper);
}

/** `LIVE.` is the older way to name the pipeline's own tables. */
function withoutLive(text: Text): Text {
  const [first, ...rest] = text;
  if (!first || !("text" in first)) return text;
  const left = first.text.trimStart().replace(/^live\./i, "");
  return left ? [{ text: left }, ...rest] : rest;
}

/** As shown: the name, `orders_{region}`, or the code alone when nothing else is there. */
function shown(text: Text): string {
  if (text.length === 1 && "code" in text[0]!) return text[0].code;
  return text.map((piece) => ("text" in piece ? piece.text : `{${piece.code}}`)).join("");
}

interface Module {
  file: string;
  outline: PythonOutline;
  lineAt: (offset: number) => number;
  runsNotebookAt?: number;
  /** A Python notebook's first SQL cell, which isn't read. */
  sqlCellAt?: number;
  /** What the pipeline module and its functions are called here. */
  aliases: Set<string>;
  functions: Map<string, string>;
  star: boolean;
  /** Names from code that isn't in the bundle or on every cluster, with the module they come from. */
  unknown: Map<string, string>;
  unknownStar?: string;
}

type LinkedName = { kind: "module" } | { kind: "function"; api: string } | { kind: "unknown"; module: string };

interface FoundRead {
  source: Text | { files: Text };
  module: Module;
  node: PyNode;
  streaming: boolean;
}

/** One of the project's own functions, with the file it is in. */
interface Found {
  module: Module;
  code: PyFunction;
}

interface Inputs {
  reads: FoundRead[];
  /** Why the table may read more than that. */
  more: string[];
}

class Reader {
  readonly modules = new Map<string, Module>();
  private readonly found = new Map<string, string[] | undefined>();

  constructor(
    private readonly configuration: Readonly<Record<string, string>>,
    private readonly roots: readonly string[],
  ) {}

  /** Reads one file's outline and the names it gives the pipeline's functions. */
  async open(file: string, content: string): Promise<Module> {
    const views = viewsFor(file, content);
    const outline = await pythonOutline(views.python);
    const sqlCell = views.sql.search(/\S/);
    const module: Module = {
      file, outline, lineAt: (offset) => sourceLineAt(views, offset),
      ...(views.runs[0] ? { runsNotebookAt: views.runs[0].line } : {}),
      ...(sqlCell >= 0 ? { sqlCellAt: sourceLineAt(views, sqlCell) } : {}),
      aliases: new Set(), functions: new Map(), star: false, unknown: new Map(),
    };
    this.modules.set(file, module);
    for (const { dots, module: from, item, as } of outline.imports) {
      const whole = item && item !== "*" ? `${from}.${item}` : from;
      if (dots === 0 && item === undefined && PIPELINE_MODULES.has(from)) module.aliases.add(as ?? from);
      else if (dots === 0 && PIPELINE_MODULES.has(whole) && item !== "*") module.aliases.add(as ?? item!);
      else if (dots === 0 && PIPELINE_MODULES.has(from)) {
        if (item === "*") module.star = true;
        else module.functions.set(as ?? item!, item!);
      }
    }
    return module;
  }

  /** The local files an import runs: beside the file, then in the pipeline's root folder, then in the bundle. */
  imported(from: string, dots: number, module: string, item?: string): string[] | undefined {
    const key = [from, dots, module, item].join("\0");
    if (this.found.has(key)) return this.found.get(key);
    const bases = dots === 0 ? [path.dirname(from), ...this.roots]
      : [path.resolve(path.dirname(from), ...Array.from({ length: dots - 1 }, () => ".."))];
    const parts = module.split(".").filter(Boolean);
    let result: string[] | undefined;
    for (const base of bases) {
      const files: string[] = [];
      let at = base;
      let ok = true;
      for (const [index, part] of parts.entries()) {
        at = path.join(at, part);
        if (isFile(path.join(at, "__init__.py"))) files.push(path.join(at, "__init__.py"));
        else if (isFile(`${at}.py`)) {
          files.push(`${at}.py`);
          ok = index === parts.length - 1;
          break;
        } else if (!isFolder(at)) {
          ok = false;
          break;
        }
      }
      if (ok && item && item !== "*" && isFolder(at)) {
        files.push(...[path.join(at, `${item}.py`), path.join(at, item, "__init__.py")].filter(isFile));
      }
      // A folder with no Python file is a local package too, but supplies nothing.
      if (ok && (files.length > 0 || (parts.length > 0 && isFolder(at) && at !== base && !isInstalled(module)))) {
        result = files;
        break;
      }
    }
    this.found.set(key, result);
    return result;
  }

  /**
   * What each file's names stand for when they come through other local files, such as
   * `from common import dp`: passed on from file to file until nothing changes.
   */
  link(modules: readonly Module[]): void {
    const namesOf = new Map(modules.map((module) => {
      const names = new Map<string, LinkedName>();
      for (const alias of module.aliases) if (!alias.includes(".")) names.set(alias, { kind: "module" });
      for (const [name, api] of module.functions) names.set(name, { kind: "function", api });
      return [module.file, names] as const;
    }));
    let changed = true;
    for (let round = 0; changed && round < MAX_LINKS; round++) {
      changed = false;
      for (const module of modules) {
        const names = namesOf.get(module.file)!;
        const add = (name: string, linked: LinkedName) => {
          if (names.has(name)) return;
          names.set(name, linked);
          changed = true;
        };
        for (const { dots, module: from, item, as } of module.outline.imports) {
          if (dots === 0 && (PIPELINE_MODULES.has(from) || PIPELINE_MODULES.has(`${from}.${item}`))) continue;
          const local = this.imported(module.file, dots, from, item);
          if (!local) {
            if (dots === 0 && isInstalled(from === "databricks" && item ? `${from}.${item}` : from)) continue;
            add(item === "*" ? "*" : as ?? item ?? from.split(".")[0]!, { kind: "unknown", module: ".".repeat(dots) + from });
            continue;
          }
          for (const [name, linked] of local.flatMap((file) => [...(namesOf.get(file) ?? [])])) {
            if (item === "*") { if (!name.startsWith("_")) add(name, linked); continue; }
            if (name === item) add(as ?? item, linked);
            if (!name.includes(".") && name !== "*") add(`${as ?? item ?? from}.${name}`, linked);
          }
        }
      }
    }
    for (const module of modules) {
      for (const [name, linked] of namesOf.get(module.file)!) {
        if (linked.kind === "module") module.aliases.add(name);
        else if (linked.kind === "function") { if (!module.functions.has(name)) module.functions.set(name, linked.api); }
        else if (name === "*") module.unknownStar = linked.module;
        else module.unknown.set(name, linked.module);
      }
    }
  }

  /** The pipeline function some code names, such as `table` for `dp.table`. */
  api(module: Module, node: PyNode): string | undefined {
    const name = dottedName(node);
    if (name === undefined) return undefined;
    const dot = name.lastIndexOf(".");
    const last = name.slice(dot + 1);
    if (dot > 0 && (module.aliases.has(name.slice(0, dot)) || PIPELINE_MODULES.has(name.slice(0, dot)))) return last;
    const direct = module.functions.get(name);
    if (direct) return direct;
    return dot < 0 && module.star && (DEFINES(last) || PIPELINE_READS.has(last)) ? last : undefined;
  }

  // ---- names

  /** Counted by {@link text}, so constants made from constants can't grow without end. */
  private pieces = 0;

  private code(module: Module, node: PyNode): Piece {
    const text = module.outline.text.slice(node.start, node.end).replace(/\s+/g, " ").trim();
    return { code: text.length > 60 ? `${text.slice(0, 57)}...` : text, node };
  }

  /** The scope that sets a name, looking outwards as Python does. */
  private binding(module: Module, name: string, from: PyScope | undefined) {
    let scope = from;
    for (;;) {
      const found = module.outline.bindings.get(scope)?.get(name);
      if (found) return { scope, ...found };
      if (!scope) return undefined;
      do scope = scope.scope; while (scope?.kind === "class");
    }
  }

  /** The text some code gives, as far as the files show it. */
  text(module: Module, node: PyNode | undefined, depth = 0): Text {
    if (!node) return [];
    if (depth === 0) this.pieces = 0;
    const unknown: Text = [this.code(module, node)];
    if (depth > 12 || ++this.pieces > MAX_PIECES) return unknown;
    // A constant's own name says more than the code that sets it.
    const through = (value: Text): Text => (isPartlyKnown(value) ? value : unknown);
    if (node.kind === "string") return [{ text: node.value }];
    if (node.kind === "joined") return node.children.flatMap((part) => this.text(module, part, depth + 1));
    if (node.kind === "call") {
      if (!/(?:^|\.)spark\.conf\.get$/.test(dottedName(node.func) ?? "") || !node.args[0]) return unknown;
      const key = this.text(module, node.args[0].value, depth + 1);
      if (!isKnown(key)) return unknown;
      const value = own(this.configuration, shown(key));
      if (value !== undefined) return [{ text: value }];
      return node.args[1] ? through(this.text(module, node.args[1].value, depth + 1)) : unknown;
    }
    if (node.kind === "name") {
      const binding = this.binding(module, node.id, node.scope);
      if (binding?.value && binding.times === 1) return through(this.text(module, binding.value, depth + 1));
      if (binding && (binding.scope || binding.times > 1)) return unknown;
      const from = module.outline.imports.find((each) => each.item !== "*" && (each.as ?? each.item) === node.id);
      if (from?.item) return through(this.constant(module, from.dots, from.module, from.item, depth) ?? unknown);
      if (binding) return unknown;
      for (const star of module.outline.imports.filter((each) => each.item === "*")) {
        const value = this.constant(module, star.dots, star.module, node.id, depth);
        if (value) return through(value);
      }
      return unknown;
    }
    if (node.kind === "attribute") {
      const object = dottedName(node.object);
      const from = object && module.outline.imports.find((each) => (each.as ?? each.item ?? each.module) === object);
      if (from) {
        const whole = from.item ? [from.module, from.item].filter(Boolean).join(".") : from.module;
        return through(this.constant(module, from.dots, whole, node.attr, depth) ?? unknown);
      }
    }
    return unknown;
  }

  /** A constant set once at the top of a local module. */
  private constant(module: Module, dots: number, from: string, name: string, depth: number): Text | undefined {
    for (const file of [...(this.imported(module.file, dots, from) ?? [])].reverse()) {
      const other = this.modules.get(file);
      const binding = other?.outline.bindings.get(undefined)?.get(name);
      if (other && binding?.value && binding.times === 1) return this.text(other, binding.value, depth + 1);
    }
    return undefined;
  }

  /**
   * What makes two uses of a name that is set at run time the same name: the same code, whose
   * variables are each set once, in the same place, and whose calls are of the project's own
   * functions. `name` in a helper's create and in its flow match, and `silver("orders")` in two
   * files; two loops that both use `t` don't.
   */
  private identity(module: Module, text: Text): string | undefined {
    const places: string[] = [];
    for (const piece of text) {
      if ("text" in piece) continue;
      for (const node of walk(piece.node)) {
        if (node.kind === "call") {
          const name = dottedName(node.func);
          const target = name === undefined ? undefined : this.functionNamed(module, name);
          if (!target) return undefined;
          places.push(`${target.module.file}:${target.code.start}`);
        } else if (node.kind === "name" && node.use !== "called") {
          const binding = this.binding(module, node.id, node.scope);
          if (!binding || binding.times > 1) return undefined;
          const from = binding.scope ? undefined : module.outline.imports.find((each) => each.item !== "*" && (each.as ?? each.item ?? each.module.split(".")[0]) === node.id);
          const file = from && (this.imported(module.file, from.dots, from.module, from.item)?.at(-1) ?? (from.dots === 0 ? from.module : undefined));
          places.push(file ? `${file}:${from.item ?? ""}` : `${module.file}:${binding.scope?.start ?? ""}`);
        }
      }
    }
    return [shown(text), ...(places.length > 0 ? places : [module.file])].join("\0");
  }

  /** The module that isn't in the bundle some code comes from, such as `acme` for `acme.flow.run`. */
  private unknownModule(module: Module, node: PyNode): string | undefined {
    const name = dottedName(node);
    if (name === undefined) return undefined;
    for (const [unknown, from] of module.unknown) if (name === unknown || name.startsWith(`${unknown}.`)) return from;
    return undefined;
  }

  // ---- what a table reads

  private argument(call: PyCall, keywords: readonly string[], position: number): PyNode | undefined {
    const byName = call.args.find((argument) => argument.keyword !== undefined && keywords.includes(argument.keyword));
    if (byName) return byName.value;
    const positional = call.args.filter((argument) => argument.keyword === undefined);
    return positional.slice(0, position + 1).some((argument) => argument.splat) ? undefined : positional[position]?.value;
  }

  /** Whether the module a name comes from is installed and has nothing to do with tables: `json.load`. */
  private isOtherPackage(module: Module, name: string): boolean {
    const from = module.outline.imports.find((each) => each.item !== "*" && (each.as ?? each.item ?? each.module.split(".")[0]) === name);
    if (!from || from.dots > 0 || this.imported(module.file, 0, from.module, from.item)) return false;
    const whole = from.item ? `${from.module}.${from.item}` : from.module;
    return isInstalled(from.module) && !readsTables(whole);
  }

  /** The reads one call makes, `undefined` when it isn't a read at all. */
  private readsOf(module: Module, call: PyCall): Inputs | undefined {
    const api = this.api(module, call.func);
    const one = (source: FoundRead["source"], streaming: boolean): Inputs => ({ reads: [{ source, module, node: call, streaming }], more: [] });
    const named = (node: PyNode | undefined, streaming: boolean, files = false): Inputs => {
      const text = withoutLive(this.text(module, node));
      // Kept as a read when it can be a table the pipeline creates by the same code.
      if (!isPartlyKnown(text) && (files || !node || !this.identity(module, text))) {
        return { reads: [], more: [`${READS_AT_RUN_TIME} ${node ? shown(text) : "an unpacked argument"}`] };
      }
      return one(files ? { files: text } : text, streaming);
    };
    if (api && PIPELINE_READS.has(api)) return named(this.argument(call, ["name"], 0), api !== "read");
    if (api || call.func.kind !== "attribute") return undefined;

    const { attr } = call.func;
    const chain: string[] = [];
    const formats: PyCall[] = [];
    let at: PyNode = call.func;
    for (;;) {
      if (at.kind === "attribute") { chain.push(at.attr); at = at.object; }
      else if (at.kind === "call") {
        if (at.func.kind === "attribute" && at.func.attr === "format") formats.push(at);
        at = at.func;
      } else break;
    }
    if (at.kind === "name" && this.isOtherPackage(module, at.id)) return undefined;
    const isReader = chain.includes("read", 1) || chain.includes("readStream", 1);
    const streaming = chain.includes("readStream", 1);
    if (attr === "table") return call.args.length > 0 ? named(this.argument(call, ["tableName", "name"], 0), streaming) : undefined;
    if (attr === "sql") return call.args.length > 0 ? this.query(module, call) : undefined;
    if (attr === "forName" || attr === "forPath") return dottedName(call.func.object)?.endsWith("DeltaTable") ? named(this.argument(call, ["tableOrViewName", "path"], 1), false, attr === "forPath") : undefined;
    if (attr === "jdbc") return one([{ text: "jdbc" }], false);
    if (attr === "load" || (isReader && FILE_READERS.has(attr))) {
      const place = this.argument(call, ["path"], 0);
      if (place) return named(place, streaming, true);
      if (call.args.some((argument) => argument.splat)) return { reads: [], more: ["reads from options set at run time"] };
      // `.format("kafka").options(...).load()`: a system, not a table.
      const format = this.text(module, formats[0] && this.argument(formats[0], ["source"], 0));
      return format.length > 0 && isKnown(format) ? one([{ text: shown(format) }], streaming) : { reads: [], more: ["reads from options set at run time"] };
    }
    return undefined;
  }

  /** `spark.sql("SELECT ...")`: the tables its query reads, found by the SQL reader. */
  private query(module: Module, call: PyCall): Inputs {
    const text = this.text(module, this.argument(call, ["sqlQuery"], 0));
    const codes: string[] = [];
    const marker = (code: string) => `\${__python_${codes.push(code) - 1}__}`;
    let sql = text.map((piece) => ("text" in piece ? piece.text : marker(piece.code))).join("");
    // `spark.sql("... {df}", df=df)`: a DataFrame, read where it is made.
    for (const { keyword } of call.args) if (keyword) sql = sql.replaceAll(`{${keyword}}`, marker(keyword));
    if (!isQuery(sql)) return { reads: [], more: ["runs SQL that is set at run time or isn't a query"] };
    const result = readPipelineSql(`CREATE MATERIALIZED VIEW query AS ${sql}`, this.configuration);
    const inputs: Inputs = { reads: [], more: [] };
    const pieces = (name: string): Text => name.split(/(\$\{__python_\d+__\})/).filter(Boolean).map((part) => {
      const index = /^\$\{__python_(\d+)__\}$/.exec(part)?.[1];
      return index === undefined ? { text: part } : { code: codes[Number(index)]!, node: call };
    });
    const add = (name: string, streaming: boolean) => {
      const files = name.startsWith("files:");
      const source = withoutLive(pieces(files ? name.slice("files:".length) : name));
      if (isPartlyKnown(source)) inputs.reads.push({ source: files ? { files: source } : source, module, node: call, streaming });
      else inputs.more.push(`${READS_AT_RUN_TIME} ${shown(source)}`);
    };
    for (const read of result.reads) add(read.source, read.streaming);
    for (const item of result.unread) {
      if (item.reason.startsWith("a read named by a setting")) add(item.text, false);
      else inputs.more.push(item.reason);
    }
    return inputs;
  }

  /** Everything a table's function reads, also through the project's own functions. */
  inputs(module: Module, start: PyFunction | PyLambda): Inputs {
    const inputs: Inputs = { reads: [], more: [] };
    const seen = new Set<PyNode>([start]);
    const waiting: Array<{ module: Module; code: PyNode }> = [{ module, code: start }];
    const onWorkers = new Set<PyNode>();
    const follow = (next: { module: Module; code: PyNode }) => {
      if (seen.has(next.code) || (next.code.kind === "function" && next.code.decorators.some(makesUdf))) return;
      seen.add(next.code);
      waiting.push(next);
    };
    let functions = 0;
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const { module: at, code } = next;
      const isFunction = code.kind === "function" || code.kind === "lambda";
      if (isFunction && ++functions > MAX_FUNCTIONS) { inputs.more.push("calls more functions than are followed"); break; }
      for (const node of isFunction ? code.children.flatMap((child) => [...walk(child)]) : walk(code)) {
        if (node.kind === "name") {
          // Something made at the top of the file and used here, such as a table that is read there.
          const top = this.binding(at, node.id, node.scope);
          if (top?.value && !top.scope) follow({ module: at, code: top.value });
        }
        if ((node.kind === "name" || node.kind === "attribute") && node.use === "value" && !onWorkers.has(node)) {
          // A function handed on by name: `.transform(add_customers)`.
          const handedOn = this.functionNamed(at, dottedName(node) ?? "");
          if (handedOn) follow(handedOn);
        }
        if (node.kind !== "call") continue;
        if (makesUdf(node) || (node.func.kind === "attribute" && RUNS_ON_WORKERS.has(node.func.attr))) {
          for (const { value } of node.args) onWorkers.add(value);
        }
        const reads = this.readsOf(at, node);
        if (reads) { inputs.reads.push(...reads.reads); inputs.more.push(...reads.more); continue; }
        const api = this.api(at, node.func);
        if (api) {
          if (!DEFINES(api) && !api.startsWith("expect")) inputs.more.push(`calls ${dottedName(node.func)}, which can't be followed`);
          continue;
        }
        if (node.func.kind === "attribute" && node.func.attr === "transform" && node.args[0]) {
          const from = this.unknownModule(at, node.args[0].value);
          if (from) inputs.more.push(notInBundle("calls", from));
        }
        const called = this.called(at, isFunction ? code.params : [], node);
        if (typeof called === "string") inputs.more.push(called);
        else called.forEach(follow);
      }
    }
    return { reads: inputs.reads, more: [...new Set(inputs.more)] };
  }

  /** The project's functions a call runs; a reason when it may read a table out of sight. */
  private called(module: Module, params: readonly string[], call: PyCall): Found[] | string {
    const { func } = call;
    const name = dottedName(func);
    // `getattr(F, name)`, with pyspark's own functions.
    const isFromPackage = (node: PyNode) => node.kind === "call" && dottedName(node.func) === "getattr"
      && node.args[0]?.value.kind === "name" && this.isOtherPackage(module, node.args[0].value.id);
    if (isFromPackage(call) || isFromPackage(func)) return [];
    const unknown = this.unknownModule(module, func);
    if (unknown) return notInBundle("calls", unknown);
    if (func.kind === "name") {
      const { id } = func;
      if (params.includes(id)) return `calls ${id}, which is passed in`;
      const target = this.functionNamed(module, id);
      if (target) return [target];
      if (this.methodsIn(module).has(id) || PYTHON_FUNCTIONS.has(id) || id === "display") return [];
      const bound = this.binding(module, id, func.scope);
      if (bound?.times === 1 && bound.value) {
        const { value } = bound;
        if (value.kind === "call" && makesUdf(value)) return [];
        // `clean = clean_orders`
        const same = value.kind === "name" || value.kind === "attribute" ? this.functionNamed(module, dottedName(value) ?? "") : undefined;
        if (same) return [same];
      }
      const from = module.outline.imports.find((each) => each.item !== undefined && (each.as ?? each.item) === id);
      if (from) return from.dots === 0 && isInstalled(from.module) ? [] : `calls ${id}, which can't be followed`;
      // `from pyspark.sql.functions import *`
      const stars = module.outline.imports.filter((each) => each.item === "*");
      if (!bound && stars.length > 0 && !module.unknownStar && stars.some((each) => each.dots === 0 && isInstalled(each.module))) return [];
      return `calls ${id}, which can't be followed`;
    }
    if (func.kind !== "attribute") return "calls code that can't be followed";
    if (name) {
      const target = this.functionNamed(module, name);
      if (target) return [target];
      const root = name.split(".")[0];
      const from = module.outline.imports.find((each) => each.item !== "*" && (each.as ?? each.item ?? each.module.split(".")[0]) === root);
      if (from && from.dots === 0 && isInstalled(from.module) && !this.imported(module.file, 0, from.module, from.item)) return [];
    }
    const methods = this.methodsNamed(module, func.attr);
    if (methods.length > 0) return methods;
    return SPARK_METHODS.has(func.attr) || PYTHON_METHODS.has(func.attr) ? [] : `calls .${func.attr}(), which can't be followed`;
  }

  private readonly methods = new Map<Module, Map<string, Found[]>>();

  /** The methods of each of the project's classes a file has or imports. */
  private methodsIn(module: Module, depth = 0): Map<string, Found[]> {
    const known = this.methods.get(module);
    if (known) return known;
    const classes = new Map<string, Found[]>();
    this.methods.set(module, classes);
    if (depth > 6) return classes;
    for (const each of module.outline.classes) {
      classes.set(each.name, module.outline.functions.filter((code) => code.scope === each).map((code) => ({ module, code })));
    }
    for (const { dots, module: from, item } of module.outline.imports) {
      for (const file of this.imported(module.file, dots, from, item) ?? []) {
        const other = this.modules.get(file);
        if (!other) continue;
        for (const [name, methods] of this.methodsIn(other, depth + 1)) if (!classes.has(name)) classes.set(name, methods);
      }
    }
    return classes;
  }

  private readonly methodNames = new Map<Module, Map<string, Found[]>>();

  /** The methods of that name in any of those classes: which class an object is isn't followed. */
  private methodsNamed(module: Module, name: string): Found[] {
    let byName = this.methodNames.get(module);
    if (!byName) {
      this.methodNames.set(module, (byName = new Map()));
      for (const method of [...this.methodsIn(module).values()].flat()) {
        const same = byName.get(method.code.name);
        if (same) same.push(method);
        else byName.set(method.code.name, [method]);
      }
    }
    return byName.get(name) ?? [];
  }

  private readonly functionNames = new Map<string, Found | undefined>();

  /** The project's own function a name calls, in this file or an imported one. */
  private functionNamed(module: Module, name: string): Found | undefined {
    const key = `${module.file}\0${name}`;
    if (!this.functionNames.has(key)) this.functionNames.set(key, this.findFunction(module, name, 0));
    return this.functionNames.get(key);
  }

  private findFunction(module: Module, name: string, depth: number): Found | undefined {
    if (depth > 6) return undefined;
    const dot = name.lastIndexOf(".");
    const last = name.slice(dot + 1);
    const inFile = (file: string, wanted: string) => {
      const other = this.modules.get(file);
      return other && this.findFunction(other, wanted, depth + 1);
    };
    if (dot < 0) {
      const here = module.outline.functions.filter((each) => each.name === name && each.scope?.kind !== "class");
      const code = here.find((each) => !each.scope) ?? here[0];
      if (code) return { module, code };
    }
    for (const { dots, module: from, item, as } of module.outline.imports) {
      const files = (submodule?: string) => [...(this.imported(module.file, dots, submodule ?? from, submodule === undefined && dot > 0 ? item : undefined) ?? [])].reverse();
      if (dot < 0) {
        if (item === undefined || (item !== "*" && (as ?? item) !== name)) continue;
        for (const file of files()) { const found = inFile(file, item === "*" ? name : item); if (found) return found; }
      } else if (item !== "*" && (as ?? item ?? from) === name.slice(0, dot)) {
        for (const file of files()) { const found = inFile(file, last); if (found) return found; }
      }
    }
    return undefined;
  }

  // ---- one file

  read(module: Module): PipelineSqlResult {
    const result: PipelineSqlResult = { datasets: [], reads: [], flowTargets: [], unread: [], ignored: 0 };
    const { outline } = module;
    const lineOf = (node: { start: number }) => module.lineAt(node.start);
    const notFollowed = (at: number, reason: string) => {
      const line = module.lineAt(at);
      result.mayCreateMore = true;
      if (!result.unread.some((item) => item.line === line && item.reason === reason)) result.unread.push({ line, reason, text: "" });
    };
    const tempViews = new Set(outline.calls.flatMap((call) => {
      const text = call.func.kind === "attribute" && TEMP_VIEWS.has(call.func.attr) ? this.text(module, call.args[0]?.value) : [];
      return text.length > 0 && isKnown(text) ? [shown(text).toLowerCase()] : [];
    }));

    /** Adds what a function reads to the table it fills; returns why it may read more. */
    const addReads = (inputs: Inputs, target: string, targetRef: string | undefined, flow?: string) => {
      for (const read of inputs.reads) {
        const files = "files" in read.source;
        const text = "files" in read.source ? read.source.files : read.source;
        const name = shown(text).trim();
        if (!name || (!files && tempViews.has(name.toLowerCase()))) continue;
        const ref = files || isKnown(text) ? undefined : this.identity(read.module, text);
        result.reads.push({
          source: files ? `files:${name}` : name,
          target,
          line: read.module.lineAt(read.node.start),
          streaming: read.streaming,
          ...(flow ? { flow } : {}),
          ...(read.module === module ? {} : { file: read.module.file }),
          ...(isKnown(text) ? {} : { nameAtRunTime: atRunTime(text) }),
          ...(ref ? { sourceRef: ref } : {}),
          ...(targetRef ? { targetRef } : {}),
        });
      }
    };
    const nothing = (reason: string): Inputs => ({ reads: [], more: [reason] });
    /** The function a decorator is on, or that a call is given. */
    const inputsOf = (body: PyNode | undefined): Inputs => {
      if (!body) return nothing("its function can't be found");
      if (body.kind === "function" || body.kind === "lambda") return this.inputs(module, body);
      const name = dottedName(body);
      const target = name && !(body.scope && "params" in body.scope && body.scope.params.includes(name)) ? this.functionNamed(module, name) : undefined;
      return target ? this.inputs(target.module, target.code) : nothing("its function can't be found");
    };

    const define = (api: string, at: PyNode, call: PyCall | undefined, decorated?: PyFunction) => {
      const splat = call?.args.some((argument) => argument.splat) ?? false;
      const isFlow = FLOW_DECORATORS.has(api) || CDC_CALLS.has(api);
      let node = call && this.argument(call, [isFlow ? "target" : "name"], 0);
      let body: PyNode | undefined = decorated ?? call?.appliedTo;
      // `dp.table(orders)`: the function itself.
      if (node && Object.hasOwn(TABLE_DECORATORS, api) && !call?.args.some((argument) => argument.keyword === "name")
        && (node.kind === "lambda" || (node.kind === "name" && this.functionNamed(module, node.id)))) {
        body ??= node;
        node = undefined;
      }
      const text: Text = node ? withoutLive(this.text(module, node))
        : splat && call ? [this.code(module, call.args.find((argument) => argument.splat)!.value)]
        : decorated && !isFlow ? [{ text: decorated.name }]
        : body && !isFlow && dottedName(body) ? [{ text: dottedName(body)!.split(".").pop()! }]
        : [this.code(module, at)];
      const name = shown(text).trim();
      const known = isKnown(text) && name !== "";
      const ref = known ? undefined : this.identity(module, text);

      if (isFlow) {
        const written = call && this.argument(call, ["name", "flow_name"], -1);
        const flowText = written ? this.text(module, written) : [];
        const flow = (flowText.length > 0 && isKnown(flowText) ? shown(flowText) : decorated?.name) || name;
        if (!known && !ref) { result.unread.push({ line: lineOf(at), reason: `a flow into a table named at run time: ${name}`, text: name }); return; }
        let inputs: Inputs;
        if (CDC_CALLS.has(api)) {
          const source = call && this.argument(call, ["source"], 1);
          const sourceText = withoutLive(this.text(module, source));
          const fn = source && (source.kind === "lambda" || (dottedName(source) && this.functionNamed(module, dottedName(source)!)));
          inputs = !source ? nothing("its source is set at run time")
            : fn ? inputsOf(source)
            : isPartlyKnown(sourceText) || this.identity(module, sourceText) ? { reads: [{ source: sourceText, module, node: call, streaming: !api.includes("snapshot") }], more: [] }
            : nothing(`${READS_AT_RUN_TIME} ${shown(sourceText)}`);
        } else inputs = inputsOf(body);
        const [more] = inputs.more;
        result.flowTargets.push({ name, flow, line: lineOf(at), ...(known ? {} : { nameAtRunTime: atRunTime(text), ref: ref! }), ...(more ? { mayReadMore: more } : {}) });
        addReads(inputs, name, known ? undefined : ref, flow);
        return;
      }

      const ownRef = `${module.file}\0${at.start}`;
      const isTable = Object.hasOwn(TABLE_DECORATORS, api);
      const inputs = isTable ? inputsOf(body) : { reads: [], more: [] };
      const kind = isTable ? TABLE_DECORATORS[api]! : TARGETS[api]!;
      const isTrue = (keyword: string) => call?.args.some((argument) => argument.keyword === keyword && outline.text.slice(argument.value.start, argument.value.end) === "True") ?? false;
      const [more] = inputs.more;
      if (!known) result.mayCreateMore = true;
      result.datasets.push({
        name,
        // The older `dlt.table` makes a materialized view of a query that isn't a stream, so only a stream says which.
        kind: kind === "table" && inputs.reads.some((read) => read.streaming) ? "streaming_table" : kind,
        line: lineOf(at),
        pipelineOnly: kind === "view" || isTrue("private") || isTrue("temporary"),
        refs: [ownRef, ...(ref ? [ref] : [])],
        ...(isTable ? {} : { filledByFlows: true as const }),
        ...(known ? {} : { nameAtRunTime: atRunTime(text) }),
        ...(more ? { mayReadMore: more } : {}),
      });
      addReads(inputs, name, ownRef);
    };

    for (const each of outline.functions) {
      for (const decorator of each.decorators) {
        const call = decorator.kind === "call" ? decorator : undefined;
        const api = this.api(module, call ? call.func : decorator);
        if (api && DEFINES(api)) define(api, decorator, call, each);
      }
    }
    for (const call of outline.calls) {
      const api = this.api(module, call.func);
      if (api && DEFINES(api) && !call.decorator) define(api, call, call);
    }

    // Code that may create tables out of sight.
    const inTable = (node: PyNode): boolean => {
      for (let scope = node.scope; scope; scope = scope.scope) {
        if (scope.kind === "function" && scope.decorators.some((each) => DEFINES(this.api(module, each.kind === "call" ? each.func : each) ?? ""))) return true;
      }
      return false;
    };
    if (outline.errorAt !== undefined) notFollowed(outline.errorAt, "a syntax error, so some of the file may be missing");
    for (const [line, reason] of [
      [module.runsNotebookAt, "runs another notebook with %run"],
      [module.sqlCellAt, "SQL cells in a Python notebook are not read"],
    ] as const) {
      if (line === undefined) continue;
      result.mayCreateMore = true;
      result.unread.push({ line, reason, text: "" });
    }
    for (const use of outline.uses) {
      if (use.use === "value" && module.aliases.has(dottedName(use) ?? "")) notFollowed(use.start, `hands ${dottedName(use)} to other code`);
      else if (use.use === "value" && DEFINES(this.api(module, use) ?? "") && (use.kind === "attribute" || module.functions.has(use.id))) notFollowed(use.start, `keeps ${dottedName(use)} to use later`);
    }
    for (const call of outline.calls) {
      const name = dottedName(call.func);
      if (name && RUNS_BY_NAME.has(name)) notFollowed(call.start, `runs code by name with ${name}`);
      const from = this.unknownModule(module, call.func);
      if (from && !inTable(call)) notFollowed(call.start, notInBundle("uses", from));
    }
    for (const each of [...outline.functions, ...outline.classes]) {
      for (const decorator of each.decorators) {
        const from = this.unknownModule(module, decorator.kind === "call" ? decorator.func : decorator);
        if (from) notFollowed(decorator.start, notInBundle("uses", from));
      }
      for (const parent of each.kind === "class" ? each.bases : []) {
        const from = this.unknownModule(module, parent);
        if (from) notFollowed(each.start, notInBundle("uses", from));
      }
    }
    for (const star of outline.imports) {
      if (star.item === "*" && !this.imported(module.file, star.dots, star.module, "*") && !(star.dots === 0 && isInstalled(star.module))) {
        notFollowed(star.start, notInBundle("uses", ".".repeat(star.dots) + star.module));
      }
    }
    return result;
  }
}

/**
 * What a pipeline's Python sources, and the local modules they import, create and read.
 *
 * @param configuration The pipeline's `configuration`, which its code reads with `spark.conf.get`.
 * @param roots Folders its modules may be in, besides the one each file is in.
 * @param failed Told of each file that couldn't be read; the others still are.
 */
export async function readPipelinePython(
  sources: readonly string[],
  configuration: Readonly<Record<string, string>> = {},
  roots: readonly string[] = [],
  failed: (file: string) => void = () => undefined,
): Promise<PipelinePython> {
  const reader = new Reader(configuration, roots);
  const order: Module[] = [];
  const files: PipelinePythonFile[] = [];
  // The file is there and isn't followed, such as an expression nested thousands deep: not an error.
  const notFollowed = (file: string) => files.push({
    file, result: { datasets: [], reads: [], flowTargets: [], unread: [{ line: 1, reason: "this file could not be followed", text: "" }], ignored: 0, mayCreateMore: true },
  });
  const seen = new Set<string>(sources);
  const waiting = [...sources];
  let left = 0;
  for (let file = waiting.shift(); file !== undefined; file = waiting.shift()) {
    if (order.length >= MAX_FILES) { left++; continue; }
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      failed(file);
      continue;
    }
    const module = await reader.open(file, content).catch(() => undefined);
    if (!module) { notFollowed(file); continue; }
    order.push(module);
    for (const { dots, module: from, item } of module.outline.imports) {
      for (const found of reader.imported(file, dots, from, item) ?? []) {
        if (seen.has(found)) continue;
        seen.add(found);
        waiting.push(found);
      }
    }
  }
  reader.link(order);
  for (const module of order) {
    try {
      files.push({ file: module.file, result: reader.read(module) });
    } catch {
      notFollowed(module.file);
    }
  }
  if (left > 0) files[0]?.result.unread.push({ line: 1, reason: `${left} more Python files are not read`, text: "" });
  const isSource = new Set(sources);
  return { files, modules: [...seen].filter((file) => !isSource.has(file)) };
}
