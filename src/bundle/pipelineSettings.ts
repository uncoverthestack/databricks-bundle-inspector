/**
 * Settings a pipeline's code reads by name and its `configuration` doesn't have (#1125).
 * `bundle validate` and `bundle deploy` pass. In Python, `spark.conf.get("name")` then fails the
 * run with SQL_CONF_NOT_FOUND. In SQL, `${name}` becomes empty text and the run can succeed with
 * wrong data (live, serverless, CLI v1.32.0 and v1.33.0, 2026-12-22 to 2026-12-24).
 *
 * The answer comes from a closed set: names written in the code against keys written in the
 * bundle. Whatever could set a name in a way the files don't show leaves the pipeline unjudged.
 */
import { promises as fs, statSync } from "node:fs";
import path from "node:path";
import type { InspectorIssue } from "./analysis/findings.js";
import { pythonFacts } from "./code/pythonFacts.js";
import { legacyReferencesInString, tokenizeSql } from "./code/sqlTokenizer.js";
import type { BundleGraph, BundleGraphNode, ParsedBundleConfig } from "./graph/bundleGraph.js";
import { issueLocation } from "./issueParts.js";
import { suggestName } from "./nameSuggestion.js";
import { hasOwnKey } from "./ownKeys.js";
import { isInstalled } from "./pipelinePython.js";
import { sourceLineAt, viewsFor } from "./taskFileDetections.js";

export interface PipelineSettingRead {
  name: string;
  language: "python" | "sql";
  file: string;
  line: number;
  /** SQL only: a `SET` above it in the same file names it, which gives it no value on serverless. */
  afterSqlSet?: true;
}

export interface PipelineSettingUse {
  /** Every read of a name that no source or module sets, in source order. */
  reads: PipelineSettingRead[];
  /** Local modules the sources import, read for the settings they set. */
  modules: string[];
}

interface SourceSettings {
  reads: Array<Omit<PipelineSettingRead, "file" | "afterSqlSet"> & { offset: number }>;
  sets: string[];
  sqlSets: Array<{ name: string; offset: number }>;
  imports: readonly string[];
  /** Something here may set any name. */
  setsUnknown: boolean;
  /** The Spark session goes to other code, which may set any name when it isn't in the bundle. */
  handsSpark: boolean;
}

/** `${name}` as a setting's name: not `${1}` in a regular expression, `${env:HOME}` or a padded `${ name }`, which weren't tested. */
const SETTING_NAME = /^[A-Za-z_][\w.-]*$/;

/** The settings one file reads and sets. A notebook's other-language cells are only read for what they set. */
async function settingsIn(file: string): Promise<SourceSettings> {
  const views = viewsFor(file, await fs.readFile(file, "utf8"));
  const line = (offset: number) => sourceLineAt(views, offset);
  const extension = path.extname(file).toLowerCase();
  const reads: SourceSettings["reads"] = [];

  const python = await pythonFacts(views.python);
  const pythonIsMain = extension === ".py" || (extension === ".ipynb" && views.sql.trim() === "");
  if (pythonIsMain) {
    for (const read of python.sparkConf?.reads ?? []) reads.push({ name: read.name, language: "python", line: line(read.start), offset: read.start });
  }

  const tokens = tokenizeSql(views.sql);
  const sqlIsMain = extension === ".sql" || (extension === ".ipynb" && views.python.trim() === "");
  if (sqlIsMain && views.sql.includes("${")) {
    const add = (name: string, offset: number) => {
      if (SETTING_NAME.test(name) && views.sql[offset - 1] !== "\\") reads.push({ name, language: "sql", line: line(offset), offset });
    };
    for (const token of tokens) {
      if (token.kind === "legacy_reference") add(token.value, token.start);
      // `$$ ... $$` is a function's body in another language.
      else if ((token.kind === "string" && views.sql[token.start] !== "$") || token.kind === "quoted_identifier") {
        for (const reference of legacyReferencesInString(token)) add(reference.name, reference.offset);
      }
    }
  }

  // `SET name = value`. The name is what stands before the `=`, so `SET VAR name = value` counts too.
  const sqlSets: SourceSettings["sqlSets"] = [];
  let setsUnknown = python.sparkConf?.setsUnknown === true || views.runsOtherNotebooks;
  tokens.forEach((token, index) => {
    if (token.kind !== "word" || token.value.toUpperCase() !== "SET") return;
    const equals = tokens.slice(index + 1, index + 40).find((next) => next.kind === "op" && (next.value === "=" || next.value === ";"));
    if (equals?.value !== "=") return;
    const written = views.sql.slice(token.end, equals.start);
    const name = /([\w.-]+)`?\s*$/.exec(written)?.[1];
    if (written.includes("${") || !name) setsUnknown = true;
    else sqlSets.push({ name, offset: token.start });
  });

  return { reads, sets: python.sparkConf?.sets ?? [], sqlSets, imports: python.imports ?? [], setsUnknown, handsSpark: python.sparkConf?.handsSpark === true };
}

function isFile(file: string): boolean {
  try { return statSync(file).isFile(); } catch { return false; }
}

/**
 * Every local file an import may run, looked for in each folder the module could be in. More
 * than Python itself would pick: a file too many only leaves a name out.
 */
function moduleFiles(from: string, module: string, roots: readonly string[]): string[] {
  const dots = /^\.*/.exec(module)![0].length;
  const names = module.slice(dots).split(".").filter(Boolean);
  const bases = dots === 0
    ? [path.dirname(from), ...roots]
    : [path.resolve(path.dirname(from), ...Array.from({ length: dots - 1 }, () => ".."))];
  return bases.flatMap((base) => names.flatMap((_, index) => {
    const at = path.join(base, ...names.slice(0, index + 1));
    return [`${at}.py`, path.join(at, "__init__.py")].filter(isFile);
  }));
}

/** Python's modules that load others by a name built at run time. */
const LOADS_BY_NAME = /^(?:importlib|runpy)\b/;

/** Whether a file imports a package that neither the bundle nor Databricks compute has: what it does isn't known. */
function importsFromOutside(file: string, imports: readonly string[], roots: readonly string[]): boolean {
  const top = (module: string) => module.split(".")[0]!;
  return imports.some((module) => !module.startsWith(".") && (LOADS_BY_NAME.test(module) || (!isInstalled(module) &&
    !imports.some((other) => top(other) === top(module) && moduleFiles(file, other, roots).length > 0))));
}

/** Enough for any real pipeline; past it, what the modules set isn't known. */
const MAX_MODULES = 200;

/**
 * What a pipeline's sources read that none of them sets. `undefined` when nothing is left to
 * judge, or when a source may set a name that can't be read from the files.
 *
 * @param files Every source the pipeline runs.
 * @param roots Folders its modules may be in: its `root_path`, the bundle's folder.
 * @param failed Told of each file that couldn't be read, which leaves the pipeline unjudged.
 */
export async function pipelineSettingUse(files: readonly string[], roots: readonly string[], failed: (file: string) => void = () => undefined): Promise<PipelineSettingUse | undefined> {
  const read = (file: string) => settingsIn(file).catch(() => { failed(file); return undefined; });
  const found = await Promise.all(files.map(async (file) => ({ file, settings: await read(file) })));
  const sources = found.flatMap(({ file, settings }) => (settings ? [{ file, ...settings }] : []));
  if (sources.length < files.length || sources.every((source) => source.reads.length === 0) || sources.some((source) => source.setsUnknown)) return undefined;

  const sets = new Set(sources.flatMap((source) => source.sets));
  let handsSpark = sources.some((source) => source.handsSpark);
  let hasOutside = sources.some(({ file, imports }) => importsFromOutside(file, imports, roots));
  const seen = new Set(files);
  const modules: string[] = [];
  let level = sources.map(({ file, imports }) => ({ file, imports }));
  while (level.length > 0) {
    const next: typeof level = [];
    for (const { file, imports } of level) {
      for (const found of imports.flatMap((module) => moduleFiles(file, module, roots))) {
        if (seen.has(found)) continue;
        seen.add(found);
        modules.push(found);
        if (modules.length > MAX_MODULES) return { reads: [], modules };
        const module = await read(found);
        if (!module || module.setsUnknown) return { reads: [], modules };
        for (const name of module.sets) sets.add(name);
        handsSpark ||= module.handsSpark;
        hasOutside ||= importsFromOutside(found, module.imports, roots);
        next.push({ file: found, imports: module.imports });
      }
    }
    level = next;
  }
  // `configure(spark)` with a package from outside the bundle: it may set any name (#1395). Which
  // code gets the session isn't followed, as it may be passed on under another name.
  if (handsSpark && hasOutside) return modules.length > 0 ? { reads: [], modules } : undefined;

  const reads = sources.flatMap((source) => source.reads.flatMap(({ offset, ...read }): PipelineSettingRead[] => {
    if (sets.has(read.name)) return [];
    const inSql = sources.flatMap((other) => other.sqlSets.filter((set) => set.name === read.name).map((set) => ({ file: other.file, offset: set.offset })));
    if (inSql.length === 0) return [{ ...read, file: source.file }];
    // Only a SET above the read in its own file was tested: it gave the read no value.
    const allAbove = read.language === "sql" && inSql.every((set) => set.file === source.file && set.offset < offset);
    return allAbove ? [{ ...read, file: source.file, afterSqlSet: true }] : [];
  }));
  // With no reads left the modules are still kept: changing one may leave a name unset.
  return reads.length > 0 || modules.length > 0 ? { reads, modules } : undefined;
}

/** The value as an object with keys, when it is one. */
export const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** The keys of a `configuration` or `parameters` map; `undefined` when the files don't settle them. */
export function settingKeys(configuration: unknown): string[] | undefined {
  if (configuration === undefined || configuration === null) return [];
  const keys = record(configuration) && Object.keys(configuration as object);
  return keys?.some((key) => key.includes("${")) ? undefined : keys;
}

/** Its own clusters may have `spark_conf`, or a policy that sets one: not tested (#1126). */
const hasClusters = (settings: Record<string, unknown>) =>
  settings.clusters !== undefined && settings.clusters !== null && !(Array.isArray(settings.clusters) && settings.clusters.length === 0);

/**
 * Every name the bundle gives the pipeline, `undefined` when it can't be told. With no target
 * picked, a name that any target sets counts, as the pipeline may only be deployed there.
 */
function givenNames(pipeline: BundleGraphNode, bundle: ParsedBundleConfig): Set<string> | undefined {
  if (hasClusters(pipeline.data)) return undefined;
  const names = settingKeys(pipeline.data.configuration);
  if (!names) return undefined;
  for (const target of Object.values(record(bundle.targets) ?? {})) {
    const group = record(record(target)?.resources)?.pipelines;
    if (group === undefined || group === null) continue;
    const written = record(group);
    if (!written) return undefined;
    const override = pipeline.resourceKey && hasOwnKey(written, pipeline.resourceKey) ? written[pipeline.resourceKey] : undefined;
    if (override === undefined || override === null) continue;
    const settings = record(override);
    // A target's own sources may set names too, and aren't read here.
    const more = settings && !hasClusters(settings) && !settings.libraries ? settingKeys(settings.configuration) : undefined;
    if (!more) return undefined;
    names.push(...more);
  }
  return new Set(names);
}

/**
 * Names a pipeline has without setting them, by their first part. A serverless pipeline had
 * 2,623 settings, all under these, `spark.` and `pipelines.` by far the most (live, CLI v1.33.0,
 * 2026-12-24). The Hadoop ones are added, as classic compute has more of them.
 */
const SET_BY_DATABRICKS = /^(spark|pipelines|databricks|fs|parquet|libraryDownload|org|runtime|safer|hive|hadoop|mapreduce|mapred|dfs|delta|io)\./;
/** A bundle's own reference, which is filled in YAML files only. */
const BUNDLE_REFERENCE = /^(var|bundle|workspace|resources|variables)\./;

/** One warning per pipeline and name, at the first place that reads it. */
export function pipelineSettingIssues(graph: BundleGraph, bundle: ParsedBundleConfig, bundleRoot: string): InspectorIssue[] {
  const issues: InspectorIssue[] = [];
  for (const pipeline of graph.nodes) {
    const use = pipeline.pipelineSettingUse;
    if (!use) continue;
    const given = givenNames(pipeline, bundle);
    if (!given) continue;
    const label = `pipeline "${pipeline.resourceKey ?? pipeline.displayName}"`;
    const byName = new Map<string, PipelineSettingRead[]>();
    for (const read of use.reads) {
      if (given.has(read.name) || SET_BY_DATABRICKS.test(read.name)) continue;
      if (read.afterSqlSet && pipeline.data.serverless !== true) continue;
      byName.set(read.name, [...(byName.get(read.name) ?? []), read]);
    }
    for (const [name, reads] of byName) {
      // The read that fails the run comes first: it is the one a person will look for.
      const first = reads.find((read) => read.language === "python") ?? reads[0]!;
      const sql = first.language === "sql";
      const reference = `\${${name}}`;
      const otherCase = [...given].find((key) => key.toLowerCase() === name.toLowerCase());
      const why = first.afterSqlSet
        ? `SET in this file may not fill ${reference} in a serverless pipeline`
        : otherCase
          ? `P${label.slice(1)} has "${otherCase}" under configuration, and letter case counts`
          : `P${label.slice(1)} doesn't have it under configuration`;
      const close = otherCase ?? suggestName(name, [...given].filter((key) => !SET_BY_DATABRICKS.test(key)));
      const others = [...new Set(reads.filter((read) => read !== first).map((read) => `${path.relative(bundleRoot, read.file).split(path.sep).join("/")}:${read.line}`))];
      issues.push({
        id: `pipeline-setting:${pipeline.id}:${name}`,
        severity: "warning",
        kind: "pipeline_setting_not_set",
        title: `"${name}" may not be set. ${why}, so ${sql ? `${first.afterSqlSet ? "it" : reference} may be read as empty text` : "the run may fail"}.`,
        ...(others.length > 0 ? { detail: `Also read at ${others.join(", ")}` } : {}),
        resourceId: pipeline.id,
        fixHint: fixHint(name, label, sql, otherCase, close),
        ...issueLocation(first.file, first.line),
      });
    }
  }
  return issues;
}

function fixHint(name: string, label: string, sql: boolean, otherCase: string | undefined, close: string | undefined): string {
  if (otherCase) return `Write the name the same way in both places: "${name}" here, "${otherCase}" in ${label}.`;
  if (BUNDLE_REFERENCE.test(name)) {
    const short = name.split(".").at(-1)!;
    return `Add ${short}: \${${name}} under configuration in ${label}, then read ${sql ? `\${${short}}` : `"${short}"`} here. Bundle variables are only filled in YAML files.`;
  }
  return `Add ${name} under configuration in ${label}${sql ? "" : `, or give the read a default: spark.conf.get("${name}", "...")`}.` +
    (close ? ` It has "${close}": if you meant that one, use the same name here.` : "");
}
