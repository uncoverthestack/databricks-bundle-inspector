import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { isAtLeastVersion } from "../databricksCli/parsing.js";
import { globSync, hasGlobCharacters } from "./goGlob.js";

/**
 * Local library files as `bundle deploy` reads them (CLI v1.27.0, bundle/libraries): task
 * `whl` and `jar` paths and job environment dependencies. Deploy expands globs and checks
 * each file after building artifacts, failing with "file doesn't exist" or "no files match
 * pattern" (#482, #525). `bundle validate` checks none of this.
 */

// PEP 440 version, as the CLI's pep440Regex (local_path.go).
const PEP440 =
  String.raw`(\d+!)?(\d+(\.\d+)*)([-_.]?(a|b|rc)\d+)?([-_.]?post\d+)?([-_.]?dev\d+)?(\+[a-zA-Z0-9]+([-_.][a-zA-Z0-9]+)*)?`;
const PACKAGE = new RegExp(String.raw`^[a-zA-Z0-9\-_]+\s?(\[.*\])?\s?((==|!=|<=|>=|~=|>|<)\s?${PEP440}(\.\*)?,?)*$`);
const PIP_FLAG = /(^|\s+)--?[a-zA-Z0-9-]+(([\s|=]+)|$)/;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
/** Before this release, a space around a package, as in `" pandas==2.0"`, made it a file (deploys on v1.31.0, v1.32.0 and v1.33.0, 2026-12-24). */
const SPACES_LEFT_OUT_SINCE = "v1.32.0";

/** The simple unquoted requirements form confirmed by the live upload probes. */
export function requirementsFile(dependency: string): string | undefined {
  return /^-r\s+([^\s"']+)$/.exec(dependency)?.[1];
}

/**
 * Whether an environment dependency is a local file to the CLI (`IsLibraryLocal`): one
 * starting with `.`, or anything that isn't a pip flag, a package name, a URL lookup
 * (`name @ url`), a URI or an absolute path. `-r` and `-e` paths are handled elsewhere by
 * the CLI; a missing requirements file already fails `bundle validate`. A local
 * `-r ./file` excluded from sync is checked separately because installation needs it.
 */
export function isLocalDependency(dependency: string, cliVersion?: string): boolean {
  if (!dependency) return false;
  if (dependency.startsWith(".")) return true;
  if (PIP_FLAG.test(dependency)) return false;
  const keepsSpaces = cliVersion !== undefined && isAtLeastVersion(cliVersion, SPACES_LEFT_OUT_SINCE) === false;
  if (PACKAGE.test(keepsSpaces ? dependency : dependency.trim()) || dependency.split(" @ ").length === 2) return false;
  const unquoted = dependency.replace(/^["']+|["']+$/g, "");
  return !unquoted.startsWith("/") && !SCHEME.test(unquoted);
}

/** `./dist/a.whl[extra]` without its extras, which the CLI strips before matching. */
export function withoutWheelExtras(dependency: string): string {
  return dependency.replace(/(\.whl)\[[^\]]*\]$/i, "$1");
}

/**
 * Where a local library path points from `baseDir`, and whether a file is there. A glob
 * (`../dist/*.whl`) exists when it matches at least one path and every match is a regular
 * file, with Go's rules, as deploy expands and uploads every match. A directory fails upload.
 * Letter case is not compared: the CLI uploads the file it finds locally.
 */
export function localLibrary(rawPath: string, baseDir: string): { resolvedPath: string; exists: boolean; notAFile?: true } {
  const resolvedPath = path.resolve(baseDir, rawPath);
  const matches = hasGlobCharacters(rawPath)
    ? (globSync(baseDir, rawPath) ?? []).map((file) => path.resolve(baseDir, file))
    : existsSync(resolvedPath) ? [resolvedPath] : [];
  // Deploy uploads every match. A folder among otherwise valid matches still fails (#612).
  const exists = matches.length > 0 && matches.every((file) => {
    try { return statSync(file).isFile(); } catch { return false; }
  });
  return { resolvedPath, exists, ...(!exists && matches.length > 0 ? { notAFile: true as const } : {}) };
}

/** Folders that deploy may write library files to before it checks them (see {@link buildOutputs}). */
export interface BuildOutputs {
  /** Folders an artifact builds into: a library missing there may be built at deploy. */
  folders: string[];
  /** A build whose output can't be told (a build script, an artifact without `files`): any library may be built. */
  anywhere: boolean;
  /**
   * The bundle root has a `pyproject.toml` but no `setup.py`, no `artifacts` and no build hook,
   * so deploy builds no wheel: the CLI only detects a `setup.py` (artifacts/prepare.go).
   */
  pyprojectNotBuilt?: true;
}

/**
 * The folders `bundle deploy` may build library files into before it checks them
 * (CLI v1.27.0, artifacts/prepare.go and phases/build.go):
 *
 * - the `files[].source` folders of an artifact with a `build`, or of a `tgz` the CLI
 *   builds from `include` or `git`; `files` without a build are already there;
 * - a `whl` artifact without `files`: `<path>/dist`, with `path` the bundle root unless set;
 * - no `artifacts` and a `setup.py` in the bundle root: `<bundle root>/dist`;
 * - a `preinit`, `prebuild` or `postbuild` hook in `experimental.scripts`, or an artifact
 *   with a build and no files, could write anything: {@link BuildOutputs.anywhere}.
 *
 * @param definedIn The folder of the YAML file that defines an artifact, for relative paths.
 *   A real target gives them absolute already.
 */
export function buildOutputs(
  config: { artifacts?: unknown; experimental?: unknown },
  bundleRoot: string,
  definedIn: (name: string) => string,
): BuildOutputs {
  const record = (value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  const folders: string[] = [];
  // Build hooks are `experimental.scripts`, plain commands. Top-level `scripts` are only
  // run by `bundle run`, never by deploy (CLI scripts.go getCommand).
  const hooks = record(record(config.experimental)?.scripts);
  let anywhere = ["preinit", "prebuild", "postbuild"].some((name) => {
    const command = hooks?.[name];
    return typeof command === "string" && command.trim() !== "";
  });
  const artifacts = record(config.artifacts);
  if (!artifacts) {
    if (existsSync(path.join(bundleRoot, "setup.py"))) folders.push(path.join(bundleRoot, "dist"));
    else if (!anywhere && existsSync(path.join(bundleRoot, "pyproject.toml"))) return { folders, anywhere, pyprojectNotBuilt: true };
    return { folders, anywhere };
  }
  for (const [name, value] of Object.entries(artifacts)) {
    const artifact = record(value);
    if (!artifact) continue;
    const dir = definedIn(name);
    const builds = typeof artifact.build === "string" && artifact.build.trim() !== "";
    // A tgz with `include` or `git` is built by the CLI itself.
    const native = artifact.type === "tgz" && ((Array.isArray(artifact.include) && artifact.include.length > 0) || artifact.git !== undefined);
    const files = Array.isArray(artifact.files) ? artifact.files : [];
    const sources = files.map((file) => record(file)?.source).filter((source): source is string => typeof source === "string");
    if (sources.length > 0) {
      // Files without a build are already there: nothing writes them at deploy.
      if (!builds && !native) continue;
      for (const source of sources) {
        const folder = path.dirname(path.resolve(dir, source));
        if (hasGlobCharacters(folder) || source.includes("${")) anywhere = true;
        else folders.push(folder);
      }
    } else if (artifact.type === "whl") {
      // Built with "setup.py bdist_wheel" unless `build` says otherwise, into <path>/dist.
      // `path` is the bundle root unless set, else read from the defining file's folder.
      const base = typeof artifact.path === "string" && artifact.path ? path.resolve(dir, artifact.path) : bundleRoot;
      if (base.includes("${")) anywhere = true;
      else folders.push(path.join(base, "dist"));
    } else if (builds) {
      anywhere = true;
    }
  }
  return { folders, anywhere };
}

/** Whether deploy may build `resolvedPath` before checking it, so a missing file there is no finding. */
export function mayBeBuilt(resolvedPath: string, outputs: BuildOutputs | undefined): boolean {
  if (!outputs) return false;
  if (outputs.anywhere) return true;
  // Windows and macOS disks ignore letter case (a drive letter too), so the CLI finds the
  // built file whatever case the path is written in.
  const ignoreCase = process.platform === "win32" || process.platform === "darwin";
  const key = (folder: string) => (ignoreCase ? path.resolve(folder).toLowerCase() : path.resolve(folder));
  const folder = key(path.dirname(resolvedPath));
  return outputs.folders.some((built) => key(built) === folder);
}

/**
 * Why a missing wheel isn't built at deploy, when the bundle looks like it expects one: a
 * `pyproject.toml` project with no `artifacts`. Seen in public bundles whose CI builds the wheel
 * before deploy; on a fresh checkout deploy fails. Empty for anything else.
 */
export function wheelBuildHint(written: string, outputs: BuildOutputs | undefined): string {
  if (!outputs?.pyprojectNotBuilt || !/\.whl$/i.test(withoutWheelExtras(written))) return "";
  // An artifact of type whl with no `build` runs "setup.py bdist_wheel" (artifacts/prepare.go), so it needs one here.
  return " Deploy builds a wheel only from an artifacts entry, or from a setup.py when there are no artifacts, and this bundle has a pyproject.toml and neither. Build the wheel before deploy (for example with uv build --wheel), or add an artifacts entry of type whl with build: uv build --wheel.";
}
