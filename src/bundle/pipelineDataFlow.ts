/**
 * One pipeline's data flow, joined from what readPipelineSql found in each of its SQL files
 * (issue 398) and readPipelinePython in its Python (#437): the datasets it creates, what each
 * one reads, and what could not be read. Shared by the panel and, later, the CLI (issue 392).
 * Nothing here guesses: a name that may or may not be one of the pipeline's own datasets says
 * "may be", and a name that is only set at run time is shown as its code.
 */
import { suggestName } from "./nameSuggestion.js";
import { splitName, type NameAtRunTime, type PipelineDatasetKind, type PipelineSqlResult, type SqlNamespace } from "./pipelineSql.js";

export { splitName };

/** Starts the reason a table may read more, when it is only a name that isn't known (#437). */
export const READS_AT_RUN_TIME = "reads a name set at run time:";

export type DataFlowNodeKind = PipelineDatasetKind | "flow_target" | "outside" | "files";

export interface DataFlowNode {
  id: string;
  /** As written: `orders`, `main.sales.orders`, or a path for files. */
  name: string;
  kind: DataFlowNodeKind;
  /** Where it is created (datasets) or first read (outside tables and files). */
  file: string;
  line: number;
  /** PRIVATE or TEMPORARY: only inside this pipeline. */
  pipelineOnly?: true;
  /** Created more than once in this pipeline's SQL. */
  definedAgain?: { file: string; line: number };
  /** An outside name whose last part matches one of this pipeline's datasets. */
  maybeSameAs?: string;
  /** An outside name one typing mistake away from a table this pipeline creates (#1240): that table's name. */
  mayMean?: string;
  /** Created after a `USE`, so its catalog or schema may not be the pipeline's (issue 539). */
  afterUse?: true;
  /** Python only (#437): `name` is code, as the name is set at run time. One box may be many tables. */
  nameAtRunTime?: NameAtRunTime;
  /** Python only: why its code may read more than the lines into it. */
  mayReadMore?: string;
}

export interface DataFlowEdge {
  from: string;
  to: string;
  streaming: boolean;
  /** Through a flow (CREATE FLOW, AUTO CDC, APPLY CHANGES): its name. */
  flow?: string;
  file: string;
  line: number;
}

export interface DataFlowUnread {
  file: string;
  line: number;
  reason: string;
  /** The dataset node it would feed, for a read that could not be read. */
  target?: string;
}

export interface PipelineDataFlow {
  nodes: DataFlowNode[];
  edges: DataFlowEdge[];
  unread: DataFlowUnread[];
  /** Source files the data flow does not read yet (notebooks in other languages), with why. */
  notRead: { file: string; reason: string }[];
  sqlFiles: number;
  /** Python files read, with the local modules they import (#437). Their view is the best the code shows. */
  pythonFiles?: number;
  /** Python only: some code may create tables that can't be named or seen. */
  mayCreateMore?: true;
  /** Local modules the Python sources import, at any depth: a change in one changes this. */
  modules?: string[];
  /** Named flows, including ones with no source read and therefore no edge (#607). */
  flows?: Array<{ name: string; namespace?: SqlNamespace }>;
  /**
   * Set when some source files were left out: past the scan's file limit, or unreadable.
   * The tables the flow lists are then not all of the pipeline's (#587).
   */
  incomplete?: true;
}

export interface DataFlowFile {
  file: string;
  result: PipelineSqlResult;
  python?: true;
}

const key = (name: string) => name.toLowerCase();
/** The last part of a name that is partly code: `orders` in `{env.catalog}.sales.orders`. */
const lastOfCode = (name: string) => key(/(?:\{[^}]*\}|[^.{}])+$/.exec(name)?.[0] ?? name);
/** Set by the pipeline or at run time. The bundle's own `${var.catalog}` has one value, so its text will do. */
const isPlaceholder = (value: string | null | undefined) => !value || /\$\{(?!(?:var|bundle)\.)/.test(value);
/** {@link splitName}, but not at the dot in `${var.catalog}`. */
const nameParts = (name: string) =>
  splitName(name.replace(/\$\{[^}]*\}/g, (placeholder) => placeholder.replaceAll(".", "\u0002"))).map((part) => key(part.replaceAll("\u0002", ".")));

const lastPart = (name: string) => nameParts(name).at(-1)!;

type Namespace = { catalog?: string | null; schema?: string | null } | undefined;

/**
 * Where a name points: its full catalog.schema.table when every part is known, from what is
 * written, the file's USE statements and the pipeline's defaults. Otherwise only the name as
 * written in its context, which matches the same name written in the same context and
 * nothing else.
 */
function resolveName(name: string, namespace: Namespace, defaults: { catalog?: string; schema?: string }): { key: string; last: string } {
  const parts = nameParts(name);
  const last = parts[parts.length - 1]!;
  const known = (value: string | null | undefined) => (value === null || isPlaceholder(value) ? undefined : key(value!));
  const catalogOf = () => (namespace && "catalog" in namespace ? known(namespace.catalog) : known(defaults.catalog));
  const schemaOf = () => (namespace && "schema" in namespace ? known(namespace.schema) : known(defaults.schema));
  const full =
    parts.length >= 3 ? parts :
    parts.length === 2 ? [catalogOf(), ...parts] :
    [catalogOf(), schemaOf(), ...parts];
  if (full.every((part) => part !== undefined)) return { key: `full:${full.join("\u0001")}`, last };
  return { key: `as-written:${JSON.stringify(namespace ?? null)}:${parts.join("\u0001")}`, last };
}

/**
 * Marks an outside table whose name is one typing mistake away from one the pipeline creates in
 * the same catalog and schema (#1240): the run fails when no table has that name, and quietly
 * reads an older one when there is (live, CLI v1.33.0, 2026-12-24). Only when every table the
 * pipeline creates is known, as one of the others may be the one meant.
 */
function addNearNames(files: DataFlowFile[], notRead: unknown[], created: Map<string, DataFlowNode>, outside: Map<string, DataFlowNode>): void {
  const allKnown = notRead.length === 0 &&
    files.every(({ python, result }) => (python ? !result.mayCreateMore : result.unread.length === 0)) &&
    [...created.values()].every((node) => !node.nameAtRunTime);
  if (!allKnown) return;
  /** A key without the table's own name: its catalog and schema, or the context it is written in. */
  const place = (full: string, name: string) => full.slice(0, full.length - lastPart(name).length);
  const createdIn = new Map<string, Map<string, string>>();
  for (const [at, { name }] of created) {
    const names = createdIn.get(place(at, name)) ?? new Map<string, string>();
    createdIn.set(place(at, name), names.set(lastPart(name), name));
  }
  for (const [at, node] of outside) {
    const names = node.nameAtRunTime || node.maybeSameAs ? undefined : createdIn.get(place(at, node.name));
    const meant = names && suggestName(lastPart(node.name), [...names.keys()]);
    if (meant !== undefined) node.mayMean = names!.get(meant)!;
  }
}

/** The names of the tables and views a data flow creates, without their catalog and schema. */
export const createdNames = (flow: PipelineDataFlow): string[] =>
  flow.nodes.filter((node) => node.kind !== "outside" && node.kind !== "files").map((node) => lastPart(node.name));

/** The data flow without the near names that are tables another pipeline creates, or without any. */
export function withoutNearNames(flow: PipelineDataFlow, only?: ReadonlySet<string>): PipelineDataFlow {
  if (!flow.nodes.some((node) => node.mayMean && (!only || only.has(lastPart(node.name))))) return flow;
  return {
    ...flow,
    nodes: flow.nodes.map((node) => {
      if (!node.mayMean || (only && !only.has(lastPart(node.name)))) return node;
      const { mayMean: _, ...rest } = node;
      return rest;
    }),
  };
}

/**
 * @param defaults The pipeline's catalog and schema, resolved when the bundle gives them. A
 *   read is this pipeline's dataset only when both point at the same catalog.schema.table,
 *   or, when those cannot be known, are written the same way in the same USE context.
 *   Otherwise it is outside, with a "may be the same as" note when its last part matches.
 */
export function buildPipelineDataFlow(
  files: DataFlowFile[],
  notRead: { file: string; reason: string }[],
  defaults: { catalog?: string | undefined; schema?: string | undefined } = {},
): PipelineDataFlow {
  const nodes = new Map<string, DataFlowNode>();
  const flows: NonNullable<PipelineDataFlow["flows"]> = [];
  const edgeByKey = new Map<string, DataFlowEdge>();
  const unread: DataFlowUnread[] = [];
  const known = { ...(defaults.catalog ? { catalog: defaults.catalog } : {}), ...(defaults.schema ? { schema: defaults.schema } : {}) };
  /** Each of this pipeline's datasets by where its name points. */
  const byKey = new Map<string, DataFlowNode>();
  const byLast = new Map<string, DataFlowNode>();
  const outsideByKey = new Map<string, DataFlowNode>();
  /** Datasets by what Python's flows and reads point at them with, as their names may be unknown. */
  const byRef = new Map<string, DataFlowNode>();
  const noFlowYet = new Set<DataFlowNode>();
  const find = (ref: string | undefined, name: string, namespace: Namespace, nameAtRunTime?: NameAtRunTime) =>
    (ref !== undefined ? byRef.get(ref) : undefined) ?? (nameAtRunTime ? undefined : datasetFor(name, namespace));
  const datasetFor = (name: string, namespace: Namespace) => byKey.get(resolveName(name, namespace, known).key);
  const nodeId = (prefix: string, name: string) => {
    // The id is the name as written; two different tables written alike get distinct ids.
    let id = `${prefix}:${key(name)}`;
    for (let n = 2; nodes.has(id); n++) id = `${prefix}:${key(name)}#${n}`;
    return id;
  };

  // The datasets first, from every file: a read in one file may name a table made in another.
  for (const { file, result } of files) {
    for (const dataset of result.datasets) {
      const resolved = dataset.nameAtRunTime
        ? { key: `run-time:${dataset.refs?.at(-1) ?? nodes.size}`, last: lastOfCode(dataset.name) }
        : resolveName(dataset.name, dataset.namespace, known);
      const existing = byKey.get(resolved.key);
      for (const ref of dataset.refs ?? []) if (existing) byRef.set(ref, existing);
      if (existing) {
        if (dataset.mayReadMore) existing.mayReadMore ??= dataset.mayReadMore;
        if (existing.kind === "flow_target") Object.assign(existing, { kind: dataset.kind, file, line: dataset.line });
        else existing.definedAgain ??= { file, line: dataset.line };
        continue;
      }
      const node: DataFlowNode = {
        id: nodeId("dataset", dataset.name),
        name: dataset.name,
        kind: dataset.kind,
        file,
        line: dataset.line,
        ...(dataset.pipelineOnly ? { pipelineOnly: true as const } : {}),
        ...(dataset.namespace ? { afterUse: true as const } : {}),
        ...(dataset.nameAtRunTime ? { nameAtRunTime: dataset.nameAtRunTime } : {}),
        ...(dataset.mayReadMore ? { mayReadMore: dataset.mayReadMore } : {}),
      };
      nodes.set(node.id, node);
      byKey.set(resolved.key, node);
      for (const ref of dataset.refs ?? []) byRef.set(ref, node);
      if (dataset.filledByFlows) noFlowYet.add(node);
      if (dataset.nameAtRunTime !== "all" && !byLast.has(resolved.last)) byLast.set(resolved.last, node);
    }
  }
  for (const { file, result } of files) {
    for (const target of result.flowTargets) {
      if (target.flow) flows.push({ name: target.flow, ...(target.namespace ? { namespace: target.namespace } : {}) });
      const existing = find(target.ref, target.name, target.namespace, target.nameAtRunTime);
      if (existing) {
        noFlowYet.delete(existing);
        if (target.mayReadMore) existing.mayReadMore ??= target.mayReadMore;
        continue;
      }
      const resolved = target.nameAtRunTime
        ? { key: `run-time:${target.ref}`, last: lastOfCode(target.name) }
        : resolveName(target.name, target.namespace, known);
      const line = target.line ?? result.reads.find((read) => key(read.target) === key(target.name))?.line ?? 0;
      const node: DataFlowNode = {
        id: nodeId("dataset", target.name), name: target.name, kind: "flow_target", file, line,
        ...(target.nameAtRunTime ? { nameAtRunTime: target.nameAtRunTime } : {}),
        ...(target.mayReadMore ? { mayReadMore: target.mayReadMore } : {}),
      };
      nodes.set(node.id, node);
      byKey.set(resolved.key, node);
      if (target.ref !== undefined) byRef.set(target.ref, node);
      if (target.nameAtRunTime !== "all" && !byLast.has(resolved.last)) byLast.set(resolved.last, node);
    }
  }

  for (const node of noFlowYet) node.mayReadMore ??= "no flow into it was found";

  for (const { file, result } of files) {
    for (const read of result.reads) {
      const target = find(read.targetRef, read.target, read.namespace);
      if (!target) continue;
      const at = { file: read.file ?? file, line: read.line };
      let source: DataFlowNode | undefined;
      if (read.source.startsWith("files:")) {
        const path = read.source.slice("files:".length);
        const id = `files:${path}`;
        source = nodes.get(id) ?? { id, name: path, kind: "files", ...at, ...(read.nameAtRunTime ? { nameAtRunTime: read.nameAtRunTime } : {}) };
        nodes.set(id, source);
      } else {
        source = find(read.sourceRef, read.source, read.namespace, read.nameAtRunTime);
        // A name with no known part, and not a table made by the same code: the box it goes into says so.
        if (!source && read.nameAtRunTime === "all") {
          target.mayReadMore ??= `${READS_AT_RUN_TIME} ${read.source}`;
          continue;
        }
        if (!source) {
          const resolved = read.nameAtRunTime
            ? { key: `run-time:${read.source}`, last: lastOfCode(read.source) }
            : resolveName(read.source, read.namespace, known);
          source = outsideByKey.get(resolved.key);
          if (!source) {
            const maybe = byLast.get(resolved.last);
            source = {
              id: nodeId("outside", read.source),
              name: read.source,
              kind: "outside",
              ...at,
              ...(read.nameAtRunTime ? { nameAtRunTime: read.nameAtRunTime } : {}),
              ...(maybe ? { maybeSameAs: maybe.name } : {}),
            };
            nodes.set(source.id, source);
            outsideByKey.set(resolved.key, source);
          }
        }
      }
      const edgeKey = `${source.id}->${target.id}:${read.flow ?? ""}`;
      const existingEdge = edgeByKey.get(edgeKey);
      if (existingEdge) {
        existingEdge.streaming ||= read.streaming;
        continue;
      }
      edgeByKey.set(edgeKey, {
        from: source.id,
        to: target.id,
        streaming: read.streaming,
        ...(read.flow ? { flow: read.flow } : {}),
        ...at,
      });
    }
    for (const item of result.unread) {
      const target = item.target
        ? [...byKey.values()].find((node) => key(node.name) === key(item.target!))?.id
        : undefined;
      unread.push({ file, line: item.line, reason: item.reason, ...(target ? { target } : {}) });
    }
  }

  addNearNames(files, notRead, byKey, outsideByKey);

  const pythonFiles = files.filter((each) => each.python).length;
  return {
    nodes: [...nodes.values()], edges: [...edgeByKey.values()], unread, notRead,
    sqlFiles: files.length - pythonFiles,
    ...(pythonFiles > 0 ? { pythonFiles } : {}),
    ...(files.some(({ result }) => result.mayCreateMore) ? { mayCreateMore: true as const } : {}),
    ...(flows.length ? { flows } : {}),
  };
}

/**
 * Columns for drawing, left to right. Each dataset sits one column after the furthest thing
 * it reads; each outside table or file source sits just before the first dataset it feeds,
 * so no line runs behind a box in a column it skips. Within a column, boxes follow the
 * order of what they read, so lines stay as straight as they can. A loop (a reads b reads a)
 * keeps its first column instead of growing forever.
 */
export function dataFlowColumns(flow: PipelineDataFlow): DataFlowNode[][] {
  const column = new Map<string, number>();
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const edge of flow.edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    incoming.get(edge.to)!.push(edge.from);
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from)!.push(edge.to);
  }
  const isSource = (node: DataFlowNode) => node.kind === "outside" || node.kind === "files";
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  // Longest path from the sources, without recursion, so a chain of thousands of datasets
  // cannot overflow the call stack (Kahn's order over the datasets).
  const datasets = flow.nodes.filter((n) => !isSource(n));
  const waiting = new Map<string, number>();
  for (const node of datasets) {
    waiting.set(node.id, (incoming.get(node.id) ?? []).filter((id) => byId.get(id) && !isSource(byId.get(id)!)).length);
  }
  const ready = datasets.filter((node) => waiting.get(node.id) === 0).map((node) => node.id);
  for (const id of ready) column.set(id, 1);
  for (let next = 0; next < ready.length; next++) {
    const id = ready[next]!;
    for (const to of outgoing.get(id) ?? []) {
      if (!waiting.has(to)) continue;
      column.set(to, Math.max(column.get(to) ?? 1, column.get(id)! + 1));
      const left = waiting.get(to)! - 1;
      waiting.set(to, left);
      if (left === 0) ready.push(to);
    }
  }
  // Datasets in a loop (a reads b reads a) never become ready: they sit one column after
  // the furthest placed dataset they read, or in column 1.
  for (const node of datasets) {
    if (column.has(node.id)) continue;
    const placed = (incoming.get(node.id) ?? []).map((id) => column.get(id)).filter((c): c is number => c !== undefined);
    column.set(node.id, placed.length ? Math.max(...placed) + 1 : 1);
  }
  for (const node of flow.nodes.filter(isSource)) {
    const targets = (outgoing.get(node.id) ?? []).map((id) => column.get(id) ?? 1);
    column.set(node.id, Math.max(0, Math.min(...(targets.length ? targets : [1])) - 1));
  }
  const columns: DataFlowNode[][] = [];
  for (const node of flow.nodes) (columns[column.get(node.id) ?? 1] ??= []).push(node);
  const filled = columns.filter((nodes) => nodes && nodes.length > 0);
  // Order each column by the rows of what its boxes read (or, for sources, what they feed);
  // boxes linked to nothing go last.
  const row = new Map<string, number>();
  filled.forEach((nodes, index) => {
    const score = (node: DataFlowNode) => {
      const linked = [...(incoming.get(node.id) ?? []), ...(index === 0 ? outgoing.get(node.id) ?? [] : [])]
        .map((id) => row.get(id))
        .filter((r): r is number => r !== undefined);
      if (linked.length) return linked.reduce((sum, r) => sum + r, 0) / linked.length;
      return (incoming.get(node.id)?.length ?? 0) + (outgoing.get(node.id)?.length ?? 0) > 0 ? 1e6 : 2e6;
    };
    const order = nodes.map((node, i) => ({ node, i, s: score(node) })).sort((a, b) => a.s - b.s || a.i - b.i);
    nodes.splice(0, nodes.length, ...order.map((entry) => entry.node));
    nodes.forEach((node, i) => row.set(node.id, i));
  });
  return filled;
}

const isOutside = (node: DataFlowNode) => node.kind === "outside" || node.kind === "files";

/**
 * A heading for each column of dataFlowColumns (issue 883): "Outside sources" over a column of
 * only outside sources, else "Step 1", "Step 2", and so on. A source sits just before the first
 * table that reads it, so it can share a later column; that column keeps its step.
 */
export function dataFlowColumnHeadings(columns: DataFlowNode[][]): string[] {
  let step = 0;
  return columns.map((nodes) => (nodes.every(isOutside) ? "Outside sources" : `Step ${++step}`));
}

/** Said wherever a data flow from Python is shown (#437): Python can name its tables while it runs. */
export const BEST_VIEW = ["This is the best we can see from the code.", "Some tables or links may be missing."] as const;

/** What the data flow was read from: "SQL", "Python" or "SQL and Python". */
export function dataFlowLanguages(flow: PipelineDataFlow): string {
  return [flow.sqlFiles > 0 || !flow.pythonFiles ? "SQL" : "", flow.pythonFiles ? "Python" : ""].filter(Boolean).join(" and ");
}

/**
 * The tables and views the pipeline creates that have a name: not its sinks and routers, nor a
 * box named at run time, which may be any number of tables.
 */
export function createdCount(flow: PipelineDataFlow): number {
  return flow.nodes.filter((node) => !isOutside(node) && node.kind !== "sink" && node.kind !== "router" && !node.nameAtRunTime).length;
}

/** The one line above the data flow (issue 883): `4 tables and views · 2 outside sources · 3 SQL files · 3 steps`. */
export function dataFlowSummary(flow: PipelineDataFlow, columns: DataFlowNode[][]): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const outside = flow.nodes.filter(isOutside).length;
  const created = createdCount(flow);
  const steps = dataFlowColumnHeadings(columns).filter((heading) => heading !== "Outside sources").length;
  return [
    created === 0 && flow.mayCreateMore
      ? "tables and views named at run time"
      : `${count(created, "table or view", "tables and views")}${flow.mayCreateMore ? ", may create more" : ""}`,
    outside > 0 ? count(outside, "outside source", "outside sources") : "",
    flow.sqlFiles > 0 || !flow.pythonFiles ? count(flow.sqlFiles, "SQL file", "SQL files") : "",
    flow.pythonFiles ? count(flow.pythonFiles, "Python file", "Python files") : "",
    steps > 1 ? `${steps} steps` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
