/**
 * Imports of local modules that `bundle deploy` doesn't upload (#480). `bundle validate` and
 * deploy pass, and the task then fails with "No module named 'helpers'".
 *
 * Only what the files settle is judged. The import is at the top level of the task's notebook or
 * Python file, a pipeline's source, or a local module one of them loads, so it always runs and
 * nothing catches its failure. It finds a file where Python looks: beside the task's file, and
 * for a pipeline beside the source or in its `root_path` (live, serverless, CLI v1.33.0,
 * 2026-12-24; not in the bundle's folder, nor beside another source). And nothing else could
 * supply the module: see {@link mayInstall}.
 */
import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pythonFacts } from "./code/pythonFacts.js";
import { issueLocation } from "./issueParts.js";
import type { InspectorIssue } from "./issues.js";
import type { SyncExclusion } from "./syncRules.js";
import { sourceLineAt, viewsFor } from "./taskFileDetections.js";
import { syncExclusionIssue } from "./uploadChecks.js";

/** One import, and the local files it needs on the workspace, in the order Python looks for them. */
export interface LocalImport {
  /** The file with the import. */
  file: string;
  line: number;
  /** The first part of the module's name, which an installed package may also have. */
  topName: string;
  needs: LocalImportNeed[];
}

/** A module's own file, or a package's folder, which is there when any file in it is. */
export type LocalImportNeed = { file: string } | { folder: string; init: string };

export interface LocalImports {
  imports: LocalImport[];
  /** Packages the code installs with pip, as import names. */
  installs: string[];
  /** Every local module read, to check again when one changes. */
  modules: string[];
}

/** Python's own modules (3.10 to 3.15): `import secrets` doesn't need the `secrets.py` next to it. */
const STANDARD_LIBRARY = new Set((
  "abc aifc annotationlib antigravity argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii bisect builtins bz2 " +
  "cProfile calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall compression concurrent configparser " +
  "contextlib contextvars copy copyreg crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils doctest email " +
  "encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc genericpath getopt getpass " +
  "gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib imghdr imp importlib inspect io ipaddress itertools json " +
  "keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt multiprocessing " +
  "netrc nis nntplib nt ntpath nturl2path numbers opcode operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes pkgutil " +
  "platform plistlib poplib posix posixpath pprint profile profiling pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue " +
  "quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtplib " +
  "sndhdr socket socketserver spwd sqlite3 ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog " +
  "tabnanny tarfile telnetlib tempfile termios test textwrap this threading time timeit tkinter token tokenize tomllib trace traceback " +
  "tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg " +
  "winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo"
).split(" "));

/** Code that changes where Python looks for modules, or adds one by hand. */
const CHANGES_IMPORT_PATH = /\bsys\s*\.\s*(?:path|modules|meta_path|path_hooks)\b|\bfrom\s+sys\s+import\b|\badd(?:PyFile|Artifacts?|sitedir)\b|\bPYTHONPATH\b|\bchdir\b|%cd\b/;
const PIP_INSTALL = /\bpip3?\s+install\s+(.*)$/gm;

/**
 * The import names a pip requirement may supply; `undefined` when it can't be told: a local file
 * or folder, a requirements file, a URL or a value filled in later.
 */
export function packageNames(requirement: string): string[] | undefined {
  const names: string[] = [];
  for (const word of requirement.replace(/(^|\s)#.*$/, "").split(/\s+/).map((part) => part.replace(/^["']+|["']+$/g, "")).filter(Boolean)) {
    if (/[/\\${}@]|\.(?:whl|egg|zip|txt|toml|tar|gz)\b/i.test(word) || /^(?:-r|-e|--requirement|--editable|\.)/.test(word)) return undefined;
    if (word.startsWith("-")) continue;
    const name = /^[A-Za-z0-9][\w.-]*/.exec(word)?.[0];
    if (name) names.push(importName(name));
  }
  return names;
}

const importName = (name: string) => name.toLowerCase().replace(/[-.]+/g, "_");

/** The packages code installs; `undefined` when it may install or find a module the files don't show. */
function installsIn(document: string): string[] | undefined {
  if (CHANGES_IMPORT_PATH.test(document) || /\binstallPyPI\b|\bdbutils\.library\.install\b/.test(document)) return undefined;
  const names: string[] = [];
  for (const [, requirement] of document.matchAll(PIP_INSTALL)) {
    const found = packageNames(requirement!);
    if (!found) return undefined;
    names.push(...found);
  }
  return names;
}

const isFile = (file: string) => { try { return statSync(file).isFile(); } catch { return false; } };
const isFolder = (folder: string) => { try { return statSync(folder).isDirectory(); } catch { return false; } };

/** Enough for any real task; past it, nothing is said. */
const MAX_MODULES = 200;

interface Found {
  needs: LocalImportNeed[];
  /** The files the import runs. */
  runs: string[];
}

/**
 * What `import a.b` or `from a.b import name` finds from `base`, as Python does: a package
 * (`a/__init__.py`) before a module (`a.py`), then a folder without one, which counts only when
 * a module is found inside it, as an installed package of that name comes first.
 */
async function findModule(base: string, parts: readonly string[], names: readonly string[]): Promise<Found | undefined> {
  const needs: LocalImportNeed[] = [];
  const runs: string[] = [];
  let at = base;
  let init: string | undefined;
  for (const [index, part] of parts.entries()) {
    const folder = path.join(at, part);
    const file = `${folder}.py`;
    if (isFile(path.join(folder, "__init__.py"))) {
      init = path.join(folder, "__init__.py");
      needs.push({ folder, init });
      runs.push(init);
      at = folder;
    } else if (isFile(file)) {
      // A module has no modules of its own: anything after it fails for another reason.
      return index === parts.length - 1 ? { needs: [...needs, { file }], runs: [...runs, file] } : undefined;
    } else if (isFolder(folder)) {
      init = undefined;
      at = folder;
    } else {
      return undefined;
    }
  }
  // `from lib import helpers` loads lib/helpers.py, unless the package itself has that name.
  const ownText = init && names.length > 0 ? await readFile(init, "utf8").catch(() => undefined) : "";
  if (ownText === undefined) return undefined;
  for (const name of names) {
    if (new RegExp(`\\b${name}\\b|\\*`).test(ownText)) continue;
    const found = await findModule(at, [name], []);
    if (found) {
      needs.push(...found.needs);
      runs.push(...found.runs);
    }
  }
  return needs.length > 0 ? { needs, runs } : undefined;
}

/**
 * The local modules a notebook or Python file imports, at any depth. `undefined` when the code
 * changes where Python looks, or when there are none.
 *
 * @param alsoRuns Notebooks it loads with `%run`, which may change that too.
 * @param rootPath A pipeline's `root_path`, where its modules may be as well.
 */
export async function findLocalImports(taskFile: string, alsoRuns: readonly string[] = [], rootPath?: string): Promise<LocalImports | undefined> {
  const roots = [...new Set([path.dirname(path.resolve(taskFile)), ...(rootPath ? [path.resolve(rootPath)] : [])])];
  const imports: LocalImport[] = [];
  const installs: string[] = [];
  for (const file of alsoRuns) {
    const found = installsIn(await readFile(file, "utf8"));
    if (!found) return undefined;
    installs.push(...found);
  }
  const seen = new Set([path.resolve(taskFile)]);
  let level = [path.resolve(taskFile)];
  while (level.length > 0) {
    const next: string[] = [];
    for (const file of level) {
      const text = await readFile(file, "utf8");
      const views = viewsFor(file, text);
      const found = installsIn(views.document);
      if (!found || (views.runsOtherNotebooks && alsoRuns.length === 0)) return undefined;
      installs.push(...found);
      for (const { module, names, start } of (await pythonFacts(views.python)).topImports ?? []) {
        const dots = /^\.*/.exec(module)![0].length;
        const parts = module.slice(dots).split(".").filter(Boolean);
        // A relative import works only inside a package, so never in a folder Python looks in.
        if (dots > 0 && roots.includes(path.dirname(file))) continue;
        if (dots === 0 && STANDARD_LIBRARY.has(parts[0]!)) continue;
        const bases = dots === 0 ? roots : [path.resolve(path.dirname(file), ...Array.from({ length: dots - 1 }, () => ".."))];
        const places = await Promise.all(bases
          .filter((base) => roots.some((root) => base === root || base.startsWith(root + path.sep)))
          .map((base) => findModule(base, parts, names)));
        const [local, another] = places.filter((place) => place !== undefined);
        // Found in two folders: one may do when the other isn't uploaded.
        if (!local || another) continue;
        // A file with the notebook header can't be imported, uploaded or not.
        const texts = await Promise.all(local.runs.map((run) => readFile(run, "utf8")));
        if (texts.some((run) => /^\s*# Databricks notebook source/.test(run))) continue;
        imports.push({ file, line: sourceLineAt(views, start), topName: parts[0] ?? "", needs: local.needs });
        for (const run of local.runs) {
          if (seen.has(run)) continue;
          seen.add(run);
          next.push(run);
        }
        if (seen.size > MAX_MODULES) return undefined;
      }
    }
    level = next;
  }
  return imports.length > 0 ? { imports, installs, modules: [...seen].slice(1) } : undefined;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The packages a task's compute installs, as import names. `undefined` when something the files
 * don't show may be installed: a wheel or requirements file, which may hold the very module that
 * isn't uploaded, an existing cluster, a cluster policy, an init script or an image.
 */
export function mayInstall(rawTask: unknown, rawJob: unknown): string[] | undefined {
  const task = record(rawTask);
  const job = record(rawJob);
  if (task.existing_cluster_id !== undefined) return undefined;
  const names: string[] = [];
  const clusterKey = task.job_cluster_key;
  const cluster = clusterKey === undefined
    ? task.new_cluster
    : record(list(job.job_clusters).find((each) => record(each).job_cluster_key === clusterKey)).new_cluster;
  if (clusterKey !== undefined && cluster === undefined) return undefined;
  if (["init_scripts", "docker_image", "policy_id"].some((field) => record(cluster)[field] !== undefined)) return undefined;

  const requirements: unknown[] = [];
  for (const library of list(task.libraries)) {
    const { pypi, maven, jar, cran } = record(library);
    if (pypi !== undefined) requirements.push(record(pypi).package);
    else if (maven === undefined && jar === undefined && cran === undefined) return undefined;
  }
  if (task.environment_key !== undefined) {
    const environment = list(job.environments).map(record).find((each) => each.environment_key === task.environment_key);
    if (!environment) return undefined;
    const spec = record(environment.spec);
    if (["project_environment", "base_environment", "image_uri"].some((field) => spec[field] !== undefined)) return undefined;
    requirements.push(...list(spec.dependencies));
  }
  for (const requirement of requirements) {
    const found = typeof requirement === "string" ? packageNames(requirement) : undefined;
    if (!found) return undefined;
    names.push(...found);
  }
  return names;
}

/** {@link mayInstall} for a pipeline: its own clusters weren't tested, and a wheel may have the module. */
export function pipelineMayInstall(rawPipeline: unknown): string[] | undefined {
  const pipeline = record(rawPipeline);
  if (list(pipeline.clusters).length > 0 || list(pipeline.libraries).some((library) => ["whl", "jar", "maven"].some((kind) => record(library)[kind] !== undefined))) return undefined;
  const found = list(record(pipeline.environment).dependencies).map((dependency) => (typeof dependency === "string" ? packageNames(dependency) : undefined));
  return found.every((names) => names !== undefined) ? found.flat() : undefined;
}

const MAX_FOLDER_FILES = 2000;

/** Every file under a folder but Python's own cache; `undefined` when it can't all be read. */
function filesIn(folder: string): string[] | undefined {
  const files: string[] = [];
  const folders = [folder];
  try {
    for (let at = folders.pop(); at !== undefined; at = folders.pop()) {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        if (entry.name === "__pycache__") continue;
        if (entry.isDirectory()) folders.push(path.join(at, entry.name));
        else files.push(path.join(at, entry.name));
      }
      if (files.length > MAX_FOLDER_FILES) return undefined;
    }
  } catch {
    return undefined;
  }
  return files;
}

/** The finding for each local module a task or pipeline imports that deploy leaves out, one per file or package. */
export function importUploadIssues(
  owner: Pick<InspectorIssue, "taskId" | "taskName" | "resourceId" | "yamlPath">,
  found: LocalImports | undefined,
  installed: readonly string[] | undefined,
  exclusionOf: (file: string) => SyncExclusion | undefined,
  bundleRoot: string,
): InspectorIssue[] {
  if (!found || !installed) return [];
  const packages = new Set([...installed, ...found.installs]);
  const issues = new Map<string, InspectorIssue>();
  for (const { file, line, topName, needs } of found.imports) {
    // A module that isn't uploaded has its own finding, at the line that imports it.
    if (packages.has(importName(topName)) || exclusionOf(file)) continue;
    for (const need of needs) {
      const at = "file" in need ? need.file : need.folder;
      const missing = "file" in need ? exclusionOf(need.file) : folderExclusion(need, exclusionOf);
      if (!missing) continue;
      const shown = path.relative(bundleRoot, at).split(path.sep).join("/");
      if (!issues.has(at)) {
        issues.set(at, {
          id: `import-not-uploaded:${owner.taskId ?? owner.resourceId}:${shown}`,
          severity: "warning",
          ...syncExclusionIssue(shown, missing, bundleRoot, "file" in need ? need.file : path.join(need.folder, "**")),
          ...owner,
          ...issueLocation(file, line),
        });
      }
      // The import fails here, before it looks for anything inside.
      break;
    }
  }
  return [...issues.values()];
}

/** Why a package's folder isn't on the workspace: none of its files is uploaded. */
function folderExclusion(need: { folder: string; init: string }, exclusionOf: (file: string) => SyncExclusion | undefined): SyncExclusion | undefined {
  const own = exclusionOf(need.init);
  if (!own) return undefined;
  const files = filesIn(need.folder);
  return files?.every((file) => exclusionOf(file)) ? own : undefined;
}
