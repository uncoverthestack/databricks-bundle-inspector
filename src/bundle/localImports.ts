/**
 * The local modules code imports (#480), to tell which of them `bundle deploy` doesn't upload:
 * see importUploadChecks.ts.
 *
 * Only what the files settle is read. The import is at the top level of the task's notebook or
 * Python file, a pipeline's source, or a local module one of them loads, so it always runs and
 * nothing catches its failure. It finds a file where Python looks: beside the task's file, and
 * for a pipeline beside the source or in its `root_path` (live, serverless, CLI v1.33.0,
 * 2026-12-24; not in the bundle's folder, nor beside another source). Code that may get a
 * module from somewhere else is told apart: see {@link LocalImports.otherSources}.
 */
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { firstOtherCode } from "./code/codeBeforeImport.js";
import { changesImportPath } from "./code/importPath.js";
import { pythonFacts } from "./code/pythonFacts.js";
import { sourceLineAt, viewsFor } from "./taskFileDetections.js";

/** One import, and the local files it needs on the workspace, in the order Python looks for them. */
export interface LocalImport {
  /** The file with the import. */
  file: string;
  line: number;
  needs: LocalImportNeed[];
  /** Code that ran before it may have brought the module: see codeBeforeImport.ts. */
  afterOtherCode?: true;
}

/** A module's own file, or a package's folder, which is there when any file in it is. */
export type LocalImportNeed = { file: string } | { folder: string; init: string };

export interface LocalImports {
  imports: LocalImport[];
  /** Where the code may get a module from instead, in words: what it installs, or another place where Python looks. */
  otherSources: string[];
  /** Every local module read, to check again when one changes. */
  modules: string[];
}

/** Python's own modules (3.10 to 3.15): `import secrets` doesn't need the `secrets.py` next to it. */
export const STANDARD_LIBRARY = new Set((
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

/** Code that installs packages, with pip also as `[sys.executable, "-m", "pip", "install", name]` or `pip.main(["install", name])`. */
const INSTALLS = /\bpip3?\s+install\b|\bpip3?\b[^#]{0,40}?["']install["']|\binstallPyPI\b|\bdbutils\.library\.install\b/;
/** A notebook's own `%pip install` line. */
const PIP_LINE = /^\s*(?:# MAGIC\s+)?%\s*(?:uv\s+)?pip3?\s+install\s+(.*)$/gm;

/** What a module may come from when its name isn't known. */
export const SOMETHING_INSTALLED = "something the run installs";
export const ANOTHER_PLACE = "another folder or file";
export const CODE_BEFORE = "code that runs before the import";

/**
 * A dependency in words: a package without its version, or a file without its folder. Anything
 * else isn't repeated, as it may be a variable, or an address with a password in it.
 */
export function installedName(dependency: unknown): string {
  if (typeof dependency !== "string" || dependency.includes("://") || dependency.includes("${")) {
    const named = typeof dependency === "string" ? /^\s*([A-Za-z][\w.-]*)(?:\[[\w, -]*\])?\s+@\s/.exec(dependency)?.[1] : undefined;
    return named ?? SOMETHING_INSTALLED;
  }
  return /^\s*([A-Za-z][\w.-]*)\s*(?:\[[\w, -]*\])?\s*(?:$|[=<>!~;(])/.exec(dependency)?.[1]
    ?? /(?:^|[/\\\s])([\w.-]+\.(?:whl|txt))\s*$/.exec(dependency)?.[1]
    ?? SOMETHING_INSTALLED;
}

/** What the code may get a module from, besides the files next to it. */
function sourcesIn(document: string): string[] {
  const lines = [...document.matchAll(PIP_LINE)].map(([line, packages = ""]) => ({ line, packages: packages.replace(/\s#.*$/, "").split(/\s+/).filter(Boolean) }));
  // With an option other than these, a word may be its value.
  const isPlain = ({ packages }: (typeof lines)[number]) => packages.every((word) => !word.startsWith("-") || /^(?:-q+|-U|-qU|--quiet|--upgrade)$/.test(word));
  const named = lines.flatMap((line) => (isPlain(line) ? line.packages.filter((word) => !word.startsWith("-")).map((word) => installedName(word.replace(/^["']+|["']+$/g, ""))) : [SOMETHING_INSTALLED]));
  const others = lines.reduce((text, { line }) => text.replace(line, ""), document);
  return [...named, ...(INSTALLS.test(others) ? [SOMETHING_INSTALLED] : []), ...(changesImportPath(document) ? [ANOTHER_PLACE] : [])];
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
 * The local modules a notebook or Python file imports, at any depth, in the order Python loads
 * them. `undefined` when there are none.
 *
 * @param alsoRuns Notebooks it loads with `%run`, which may change that too.
 * @param rootPath A pipeline's `root_path`, where its modules may be as well.
 */
export async function findLocalImports(taskFile: string, alsoRuns: readonly string[] = [], rootPath?: string): Promise<LocalImports | undefined> {
  const roots = [...new Set([path.dirname(path.resolve(taskFile)), ...(rootPath ? [path.resolve(rootPath)] : [])])];
  const imports: LocalImport[] = [];
  const otherSources: string[] = [];
  const main = path.resolve(taskFile);
  const seen = new Set([main]);
  /** Whether code that may bring a module has run by now. */
  let otherCodeRan = false;

  const isLocal = (module: string) => {
    const top = module.split(".")[0]!;
    return top === "" || (!STANDARD_LIBRARY.has(top) && roots.some((root) => isFile(path.join(root, `${top}.py`)) || isFolder(path.join(root, top))));
  };
  const otherCodeIn = (file: string, text: string) => {
    const views = viewsFor(file, text);
    return firstOtherCode(views.document, views.python, isLocal);
  };

  /** Reads one file as Python runs it, each module it loads at its import. `false` when there are too many. */
  const visit = async (file: string): Promise<boolean> => {
    const text = await readFile(file, "utf8");
    const views = viewsFor(file, text);
    otherSources.push(...sourcesIn(views.document), ...(views.runsOtherNotebooks && alsoRuns.length === 0 ? [ANOTHER_PLACE] : []));
    let otherCode: Promise<number | undefined> | undefined;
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
      if (another) otherCodeRan = true;
      if (!local || another) continue;
      // A file with the notebook header can't be imported, uploaded or not.
      const texts = await Promise.all(local.runs.map((run) => readFile(run, "utf8")));
      if (texts.some((run) => /^\s*# Databricks notebook source/.test(run))) continue;
      otherCodeRan ||= ((await (otherCode ??= otherCodeIn(file, text))) ?? Infinity) < start;
      imports.push({ file, line: sourceLineAt(views, start), needs: local.needs, ...(otherCodeRan ? { afterOtherCode: true as const } : {}) });
      for (const run of local.runs) {
        if (seen.has(run)) continue;
        seen.add(run);
        if (seen.size > MAX_MODULES || !(await visit(run))) return false;
      }
    }
    // All of a module runs before what follows its import.
    if (file !== main) otherCodeRan ||= (await (otherCode ?? otherCodeIn(file, text))) !== undefined;
    return true;
  };

  for (const file of alsoRuns) {
    const text = await readFile(file, "utf8");
    otherSources.push(...sourcesIn(text));
    // The modules it loads aren't followed.
    otherCodeRan ||= (await otherCodeIn(file, text)) !== undefined ||
      ((await pythonFacts(viewsFor(file, text).python)).topImports ?? []).some(({ module }) => isLocal(module));
  }
  if (!(await visit(main))) return undefined;
  return imports.length > 0 ? { imports, otherSources, modules: [...seen].slice(1) } : undefined;
}
