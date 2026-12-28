import { collectFileFacts, type CollectedFileScan, type FileScanTarget } from "../analysis/collectFileFacts.js";
import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { detectSecretInNotebook, viewsFor } from "../taskFileDetections.js";
import { matchSecretScope } from "../resources/secretScope.js";
import { bundleSecretScopes, type BundleGraph, type BundleGraphNode } from "./bundleGraph.js";
import { buildPipelineDataFlow, createdNames, withoutNearNames, type DataFlowFile } from "../pipelineDataFlow.js";
import { findLocalImports } from "../localImports.js";
import { pipelineParameterReads } from "../pipelineParameters.js";
import { pipelineSettingUse } from "../pipelineSettings.js";
import { readPipelinePython } from "../pipelinePython.js";
import { readPipelineSql } from "../pipelineSql.js";
import type { BundleEdge } from "./edges.js";
import { createSyncExclusion, type SyncExclusion } from "../syncRules.js";

/**
 * Enriches a bundle graph with secret scope and widget nodes found in the contents of local
 * files already in the graph.
 *
 * Every local `file` node whose `data.exists` is true is read by `collectFileFacts`, the one
 * task-file scan (#887). Pass `scans` when they were already collected; otherwise they are
 * collected here. The results are added as new nodes connected back to the file node via
 * `references` / `uses` edges.
 *
 * Safe to call in parallel. Failed scans are recorded so an unread file cannot look clean.
 */
export interface EnrichGraphOptions {
  /** Scans from `collectFileFacts` for this graph's `fileScanTargetsOf` (#815). */
  scans?: ReadonlyMap<string, CollectedFileScan>;
}

/** The local task files of a graph that `collectFileFacts` reads. */
export function fileScanTargetsOf(graph: BundleGraph): FileScanTarget[] {
  return graph.nodes
    .filter(
      (n) =>
        n.nodeType === "file" &&
        n.location === "local" &&
        n.data.exists === true &&
        typeof n.data.resolvedPath === "string",
    )
    .map((n) => ({
      id: n.id,
      resolvedPath: n.data.resolvedPath as string,
      ...(typeof n.data.referenceType === "string" ? { referenceType: n.data.referenceType } : {}),
    }));
}

export async function enrichGraphWithFileContent(
  graph: BundleGraph,
  options: EnrichGraphOptions = {},
): Promise<BundleGraph> {
  const scans = options.scans
    ?? await collectFileFacts(fileScanTargetsOf(graph), graph.notebookRule ? { notebookRule: graph.notebookRule } : {});
  const nodeMap = new Map<string, BundleGraphNode>(graph.nodes.map((n) => [n.id, n]));
  const edgeIds = new Set<string>(graph.edges.map((e) => e.id));
  const newNodes: BundleGraphNode[] = [];
  const newEdges: BundleEdge[] = [];

  function addNode(node: BundleGraphNode): void {
    if (!nodeMap.has(node.id)) {
      nodeMap.set(node.id, node);
      newNodes.push(node);
    }
  }

  function addEdge(edge: BundleEdge): void {
    if (!edgeIds.has(edge.id)) {
      edgeIds.add(edge.id);
      newEdges.push(edge);
    }
  }

  const failures = new Map<string, Map<string, { checks: Set<string>; directory: boolean }>>();
  const failed = (nodeId: string, file: string, check: string, directory = false) => {
    const byFile = failures.get(nodeId) ?? new Map<string, { checks: Set<string>; directory: boolean }>();
    const entry = byFile.get(file) ?? { checks: new Set<string>(), directory };
    entry.checks.add(check);
    entry.directory ||= directory;
    byFile.set(file, entry);
    failures.set(nodeId, byFile);
  };

  const bundleScopes = bundleSecretScopes(graph.nodes);

  /** Adds (or reuses) the node for the scope a secret call names, matched on the scope's real name. */
  function secretScopeNode(scope: string): string {
    const match = matchSecretScope(scope, bundleScopes);
    addNode({
      id: match.nodeId,
      kind: "secret_scope",
      nodeType: "secret_scope",
      displayName: scope,
      data: {
        scope,
        ...(match.resourceKeyMisuse ? { resourceKeyMisuse: match.resourceKeyMisuse } : {}),
      },
    });
    return match.nodeId;
  }

  for (const fileNode of graph.nodes) {
    const scan = scans.get(fileNode.id);
    const resolvedPath = fileNode.data.resolvedPath;
    if (!scan || fileNode.nodeType !== "file" || typeof resolvedPath !== "string") continue;
    for (const failure of scan.failures ?? []) {
      for (const check of failure.checks) failed(fileNode.id, failure.file, check, failure.directory);
    }
    if (scan.code && Object.keys(scan.code).length > 0) {
      nodeMap.set(fileNode.id, { ...fileNode, codeFacts: scan.code });
    }
    const secrets = scan.secrets;
    const included = scan.includedSecrets;
    const widgets = scan.widgets;

    // One link per scope and file, so the graph shows it once, holding every line that names it,
    // so each line gets its own finding (#463).
    for (const source of [{ file: resolvedPath, secrets }, ...included]) {
      const scopeLinks = new Map<string, { line: number; key: string | undefined; lines: number[]; scopeByLine: Record<number, string> }>();
      for (const detection of source.secrets) {
        if (!detection.scope) continue;
        const nodeId = secretScopeNode(detection.scope);
        const link = scopeLinks.get(nodeId);
        if (link) {
          if (!link.lines.includes(detection.line)) link.lines.push(detection.line);
          // Scope names ignore case, so one link may hold several spellings: each as written.
          link.scopeByLine[detection.line] ??= detection.scope;
          continue;
        }
        scopeLinks.set(nodeId, {
          line: detection.line,
          key: detection.key ?? undefined,
          lines: [detection.line],
          scopeByLine: { [detection.line]: detection.scope },
        });
      }
      for (const [nodeId, link] of scopeLinks) {
        addEdge({
          id: `${fileNode.id}->references->${nodeId}${source.file === resolvedPath ? "" : `@${source.file}`}`,
          source: fileNode.id,
          target: nodeId,
          kind: "references",
          data: { ...link, file: source.file },
        });
      }
    }

    for (const detection of widgets) {
      if (!detection.name) continue;
      const nodeId = `widget:${detection.name}`;
      addNode({
        id: nodeId,
        kind: "widget",
        nodeType: "widget",
        displayName: detection.name,
        data: { name: detection.name, method: detection.method },
      });
      addEdge({
        id: `${fileNode.id}->uses->${nodeId}`,
        source: fileNode.id,
        target: nodeId,
        kind: "uses",
        data: { line: detection.line },
      });
    }
  }

  // Enumerate each pipeline once. Secrets and lineage must use the same uploaded source set.
  const exclusionOf = graph.sourceUpload
    ? createSyncExclusion(graph.sourceUpload.root, graph.sourceUpload.sync, undefined, {
      ...(graph.syncPathFolders ? { syncPathFolders: graph.syncPathFolders } : {}),
    }) : () => undefined;
  const pipelineSources = new Map<string, PipelineSources>();
  for (const pipeline of graph.nodes.filter((node) => node.pipelineLibraries?.length)) {
    const sources = pipelineSourceFiles(pipeline, exclusionOf, !!graph.sourceUpload?.sync?.include?.length);
    pipelineSources.set(pipeline.id, sources);
    for (const failure of sources.failures) failed(pipeline.id, failure.file, "pipeline source discovery", !!failure.directory);
  }

  // Pipeline sources are not file nodes, so scan them here and link secrets to the pipeline.
  await Promise.all(
    graph.nodes
      .filter((node) => node.pipelineLibraries?.length)
      .flatMap((pipeline) =>
        pipelineSources.get(pipeline.id)!.files.map(async (filePath) => {
          const secrets = await detectSecretInNotebook(filePath).catch(() => { failed(pipeline.id, filePath, "secrets"); return []; });
          for (const detection of secrets) {
            if (!detection.scope) {
              // A pipeline has no notebook parameters, so its scope is only known at run time.
              const current = nodeMap.get(pipeline.id)!;
              nodeMap.set(pipeline.id, { ...current, pipelineRuntimeSecrets: [...(current.pipelineRuntimeSecrets ?? []), { file: filePath, line: detection.line }] });
              continue;
            }
            const nodeId = secretScopeNode(detection.scope);
            addEdge({
              id: `${pipeline.id}->secret->${nodeId}@${filePath}:${detection.line}`,
              source: pipeline.id,
              target: nodeId,
              kind: "references",
              data: { line: detection.line, key: detection.key ?? undefined, file: filePath, scope: detection.scope },
            });
          }
        }),
      ),
  );

  // Each pipeline's data flow from its SQL (issue 398) and Python (#437), read without running anything.
  await Promise.all(
    [...nodeMap.values()]
      .filter((node) => node.pipelineLibraries?.length)
      .map(async (pipeline) => {
        const flow = await pipelineDataFlowOf(pipeline, pipelineSources.get(pipeline.id)!, graph.sourceUpload?.root, (file) => failed(pipeline.id, file, "data flow"));
        const settings = await settingUseOf(pipeline, pipelineSources.get(pipeline.id)!, graph.sourceUpload?.root, (file) => failed(pipeline.id, file, "pipeline settings"));
        const imports = await localImportsOf(pipeline, pipelineSources.get(pipeline.id)!, (file) => failed(pipeline.id, file, "imports"));
        const parameters = await pipelineParameterReads(pipelineSources.get(pipeline.id)!.files, (file) => failed(pipeline.id, file, "SQL parameters"));
        if (flow || settings || parameters.length > 0 || imports.length > 0) {
          nodeMap.set(pipeline.id, {
            ...pipeline,
            ...(flow ? { pipelineDataFlow: flow } : {}),
            ...(settings ? { pipelineSettingUse: settings } : {}),
            ...(parameters.length > 0 ? { pipelineParameterReads: parameters } : {}),
            ...(imports.length > 0 ? { pipelineLocalImports: imports } : {}),
          });
        }
      }),
  );

  // A name another pipeline of the bundle creates is that pipeline's table, not a slip (#1240).
  const flows = [...nodeMap.values()].flatMap((node) => (node.pipelineDataFlow ? [{ node, flow: node.pipelineDataFlow, names: createdNames(node.pipelineDataFlow) }] : []));
  for (const { node, flow } of flows) {
    if (!flow.nodes.some((item) => item.mayMean)) continue;
    const elsewhere = new Set(flows.flatMap((other) => (other.node === node ? [] : other.names)));
    const pipelineDataFlow = withoutNearNames(flow, elsewhere);
    if (pipelineDataFlow !== flow) nodeMap.set(node.id, { ...node, pipelineDataFlow });
  }

  return {
    ...graph,
    nodes: [...nodeMap.values()].map((node) => {
      const byFile = failures.get(node.id);
      return byFile ? { ...node, scanFailures: [...byFile].map(([file, entry]) => ({ file, checks: [...entry.checks], ...(entry.directory ? { directory: true as const } : {}) })) } : node;
    }),
    edges: [...graph.edges, ...newEdges],
  };
}

/**
 * The settings a pipeline's sources read and don't set (#1125). Nothing when a source wasn't
 * read, such as a workspace path or one from a variable: it may set any of them.
 */
async function settingUseOf(pipeline: BundleGraphNode, sources: PipelineSources, bundleRoot: string | undefined, failed: (file: string) => void) {
  const { files, truncated, failures } = sources;
  const refs = pipeline.pipelineLibraries ?? [];
  const written = Array.isArray(pipeline.data.libraries) ? (pipeline.data.libraries as unknown[]) : [];
  const everyLibraryRead = written.length === refs.length && refs.every((ref) =>
    ref.checked && ref.exists && ref.resolvedPath && (/\/\*\*?$/.test(ref.path) || !isDirectory(ref.resolvedPath)));
  if (truncated || failures.length > 0 || files.length === 0 || !everyLibraryRead) return undefined;
  return pipelineSettingUse(files, moduleRoots(pipeline, bundleRoot), failed);
}

/** The local modules a pipeline's Python sources import (#480). */
async function localImportsOf(pipeline: BundleGraphNode, sources: PipelineSources, failed: (file: string) => void) {
  const rootPath = pipeline.data.root_path;
  if (typeof rootPath === "string" && (rootPath.includes("${") || !pipeline.sourceFile)) return [];
  const root = typeof rootPath === "string" ? resolve(dirname(pipeline.sourceFile!), rootPath) : undefined;
  const found = await Promise.all(sources.files
    .filter((file) => [".py", ".ipynb"].includes(extname(file).toLowerCase()))
    .map((file) => findLocalImports(file, [], root).catch(() => { failed(file); return undefined; })));
  return found.filter((imports) => imports !== undefined);
}

/** Text values of a pipeline's `configuration`, which its SQL reads as `${key}`. */
function pipelineConfiguration(pipeline: BundleGraphNode): Record<string, string> {
  const configuration = pipeline.data.configuration;
  if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) return {};
  return Object.fromEntries(
    Object.entries(configuration as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

/** Folders a pipeline's modules may be in, besides beside the file: its `root_path`, then the bundle's own. */
function moduleRoots(pipeline: BundleGraphNode, bundleRoot: string | undefined): string[] {
  const rootPath = pipeline.data.root_path;
  return [
    ...(typeof rootPath === "string" && !rootPath.includes("${") && pipeline.sourceFile ? [resolve(dirname(pipeline.sourceFile), rootPath)] : []),
    ...(bundleRoot ? [bundleRoot, join(bundleRoot, "src")] : []),
  ];
}

async function pipelineDataFlowOf(pipeline: BundleGraphNode, sourceSet: PipelineSources, bundleRoot: string | undefined, failed: (file: string) => void) {
  const { files: sources, truncated, failures } = sourceSet;
  if (sources.length === 0 && failures.length === 0) return undefined;
  let incomplete = truncated || failures.length > 0;
  const couldNotRead = (file: string) => { failed(file); incomplete = true; };
  const config = pipelineConfiguration(pipeline);
  const files: DataFlowFile[] = [];
  const notRead: { file: string; reason: string }[] = [];
  const pythonSources: string[] = [];
  for (const file of sources) {
    const kind = extname(file).toLowerCase();
    if (kind === ".py") { pythonSources.push(file); continue; }
    const content = await readFile(file, "utf8").catch(() => undefined);
    if (content === undefined) { couldNotRead(file); continue; }
    if (kind === ".sql") files.push({ file, result: readPipelineSql(content, config) });
    else if (hasPython(file, content)) pythonSources.push(file);
    else notRead.push({ file, reason: "notebook" });
  }
  const python = await readPipelinePython(pythonSources, config, moduleRoots(pipeline, bundleRoot), couldNotRead);
  files.push(...python.files.map((each) => ({ ...each, python: true as const })));
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const flow = buildPipelineDataFlow(files, notRead, {
    catalog: text(pipeline.data.catalog),
    // `target` is the older name for the schema.
    schema: text(pipeline.data.schema) ?? text(pipeline.data.target),
  });
  const everySourceRead = !incomplete && (pipeline.pipelineLibraries ?? []).every((library) => library.checked && library.exists);
  return {
    ...(everySourceRead ? flow : withoutNearNames(flow)),
    ...(python.modules.length > 0 ? { modules: python.modules } : {}),
    ...(incomplete ? { incomplete: true as const } : {}),
  };
}

/** Whether a Jupyter notebook has Python cells; one that can't be read as a notebook has none. */
function hasPython(file: string, content: string): boolean {
  try {
    return viewsFor(file, content).python.trim() !== "";
  } catch {
    return false;
  }
}

/**
 * Whether a path is a regular file, through links. Only those are read: reading a named
 * pipe waits for data that never comes, so the inspection never finished (#508).
 */
function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

const SCANNED_SOURCE_EXTENSIONS = new Set([".py", ".sql", ".ipynb"]);
/** Upper bound on files read from one pipeline's glob folders, so a huge folder can't stall inspection. */
const MAX_GLOB_FILES = 200;

interface PipelineSources {
  files: string[];
  truncated: boolean;
  failures: Array<{ file: string; directory?: true }>;
}

/** Uploaded pipeline sources; an unread folder makes the list incomplete, not empty. */
function pipelineSourceFiles(
  pipeline: BundleGraphNode,
  exclusionOf: (file: string, directory?: boolean) => SyncExclusion | undefined,
  hasSyncIncludes: boolean,
): PipelineSources {
  const files: string[] = [];
  const failures: PipelineSources["failures"] = [];
  let globFiles = 0;
  let truncated = false;

  function readableFile(file: string): boolean {
    if (exclusionOf(file)) return false;
    try { return statSync(file).isFile(); } catch {
      failures.push({ file });
      return false;
    }
  }

  function walk(dir: string, recursive: boolean): void {
    const exclusion = exclusionOf(dir, true);
    // A sync.include may restore a descendant of a gitignored folder, or of one outside
    // sync.paths. Walk it to test files individually; sync.exclude, metadata folders and
    // symlinks always win.
    if (exclusion && ((exclusion.rule !== "gitignore" && exclusion.rule !== "sync_paths") || !hasSyncIncludes)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      failures.push({ file: dir, directory: true });
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === ".databricks") continue;
        if (recursive) walk(full, true);
      } else if (SCANNED_SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase()) && readableFile(full)) {
        if (globFiles >= MAX_GLOB_FILES) {
          truncated = true;
          return;
        }
        files.push(full);
        globFiles += 1;
      }
    }
  }

  for (const ref of pipeline.pipelineLibraries ?? []) {
    if (!ref.checked || !ref.resolvedPath) continue;
    // Even when the earlier existence check could not list a folder, try discovery
    // here so permission errors are reported instead of becoming a missing-table hint.
    if (ref.kind === "glob" && /\/\*\*?$/.test(ref.path)) {
      if (ref.exists || isDirectory(ref.resolvedPath)) walk(ref.resolvedPath, ref.path.endsWith("**"));
    } else if (ref.exists && readableFile(ref.resolvedPath)) files.push(ref.resolvedPath);
  }
  return { files: [...new Set(files)], truncated, failures };
}

/** A missing glob root already has a missing-source finding. Existing folders are scanned. */
function isDirectory(file: string): boolean {
  try { return statSync(file).isDirectory(); } catch { return false; }
}
