/** Looks for the local file or folder each setting in `pathChecks.ts` names (#1524). */
import { statSync } from "node:fs";
import path from "node:path";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import type { SourceFile } from "./jobStructure.js";
import { hasGlobCharacters } from "./goGlob.js";
import { isLocalDependency, localLibrary, mayBeBuilt, withoutWheelExtras, type BuildOutputs } from "./localLibraries.js";
import { PATH_CHECKS, type PathSetting, type PathTarget } from "./pathChecks.js";
import { findWritten, writtenPaths, type Path } from "./settingVariables.js";
import { resolveExpressionForTarget, valueAtPath } from "./targetResolution.js";

export interface SettingPathFinding {
  problem: "missing" | "wrong_kind" | "not_checked";
  /** What should be there. */
  expects: PathTarget;
  /** The path with its variables filled in, or as written when it can't be. */
  path: string;
  /** A wildcard that matches no file. */
  glob?: true;
  /** `tasks[0].libraries[0].requirements`, from the resource. */
  setting: string;
  resourceId: string;
  taskKey?: string;
  file?: string;
  line?: number;
  column?: number;
}

export interface SettingPaths {
  findings: SettingPathFinding[];
  /** The files looked for, so the check runs again when one of them appears. */
  lookedFor: string[];
}

type Block = Record<string, unknown>;
const isBlock = (value: unknown): value is Block => typeof value === "object" && value !== null && !Array.isArray(value);

/** Every text a pattern reaches, with its path. */
export function* textsAt(value: unknown, parts: readonly string[], at: Path): Generator<{ at: Path; text: string }> {
  const [part, ...rest] = parts;
  if (part === undefined) {
    if (typeof value === "string" && value !== "") yield { at, text: value };
  } else if (part === "[]") {
    if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* textsAt(item, rest, [...at, index]);
  } else if (isBlock(value) && Object.hasOwn(value, part)) {
    yield* textsAt(value[part], rest, [...at, part]);
  }
}

/** The path in `-r ./requirements.txt`, which the CLI reads for these options only (`PipFlagsWithLocalPaths`). */
const INSTALL_OPTION = /^(-r|-e|--editable) +(.*)$/;
/** A full path in the workspace, or one with a scheme such as `dbfs:` or `https:`: never looked for here. */
const isElsewhere = (value: string) => /^["']?(?:\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(value);
const REFERENCE = /(^|[^$])\$\{/;
/** The folder the bundle itself is uploaded to, as `--editable ${workspace.file_path}` in Databricks' own templates: always there. */
const OWN_FOLDER = /^(?:(?:-e|--editable) +)?\$\{workspace\.(?:file|root)_path\}\/?$/;
/** Filled in at deploy with a name or a folder in the workspace, so it isn't a file here. */
const RESOURCE_REFERENCE = /(^|[^$])\$\{resources\./;

/** Whether a dependency with an unknown variable is surely a file and not a package, such as `pandas==${var.version}`. */
function looksLikeFile(dependency: string): boolean {
  const around = dependency.replace(/\$\{[^}]*\}/g, "x");
  return INSTALL_OPTION.test(dependency) || around.startsWith(".") || around.startsWith("/") || /\.(whl|txt|toml)$/i.test(around) || dependency.startsWith("${workspace.");
}

/**
 * The files the settings in {@link PATH_CHECKS} name that aren't there, and the paths that can't be known.
 *
 * @param config The configuration, with a target's own settings in it when there is one.
 * @param target The target it is for.
 * @param byCli The CLI resolved it for that target, so it has looked for everything but libraries.
 */
export function findSettingPaths(
  config: ParsedBundleConfig,
  files: SourceFile[],
  bundleRoot: string,
  { target, byCli, outputs, cliVersion }: { target?: string | undefined; byCli: boolean; outputs?: BuildOutputs | undefined; cliVersion?: string | undefined },
): SettingPaths {
  const findings: SettingPathFinding[] = [];
  const lookedFor: string[] = [];
  const filled = (text: string) => resolveExpressionForTarget(text, config, target).value;

  const check = (group: string, key: string, resource: Block, entry: PathSetting, inResource: Path, text: string) => {
    const expects: PathTarget = typeof entry.missing === "string" && entry.missing !== "elsewhere" ? entry.missing : "file";
    const at: Path = ["resources", group, key, ...inResource];
    const value = filled(text);
    if (RESOURCE_REFERENCE.test(value) || OWN_FOLDER.test(value)) return;
    // With a target the CLI prints a library's path from another folder, so the file name has to do.
    const same = (written: string) => {
      const own = filled(written);
      return own === value || (byCli && path.posix.basename(own) === path.posix.basename(value));
    };
    const written = findWritten(files, writtenPaths(at, target), same);
    const report = (problem: SettingPathFinding["problem"], shown: string, glob = false) => {
      const task = inResource[0] === "tasks" ? valueAtPath(resource, inResource.slice(0, 2)).value : undefined;
      const taskKey = isBlock(task) && typeof task.task_key === "string" ? task.task_key : undefined;
      // Written somewhere else, such as in a variable that holds the whole block: the resource's own line.
      const place = written?.location ?? files.map((file) => file.locations?.get(`resources.${group}.${key}`)).find(Boolean);
      findings.push({
        problem, expects: INSTALL_OPTION.test(shown) ? "file" : expects, path: shown, ...(glob ? { glob: true as const } : {}),
        setting: inResource.reduce<string>((all, part) => (typeof part === "number" ? `${all}[${part}]` : all ? `${all}.${part}` : part), ""),
        resourceId: `resources.${group}.${key}`, ...(taskKey === undefined ? {} : { taskKey }),
        ...(place ? { file: place.file, line: place.line, ...(place.column === undefined ? {} : { column: place.column }) } : {}),
      });
    };

    if (REFERENCE.test(value)) {
      if (entry.unknown === "here" && !byCli && !isElsewhere(value) && (!entry.dependency || looksLikeFile(value))) report("not_checked", value);
      return;
    }
    const option = entry.dependency ? INSTALL_OPTION.exec(value) : null;
    // With a target, the CLI has looked for everything but the libraries.
    if (byCli && (option || entry.missing !== "library")) return;
    if (!option && (typeof entry.missing !== "string" || entry.missing === "elsewhere")) return;
    const local = byCli && written ? filled(written.text) : value;
    if (entry.dependency && !option && !isLocalDependency(local, cliVersion)) return;
    const name = option ? option[2]!.trim() : entry.dependency ? withoutWheelExtras(local) : local;
    if (!name || isElsewhere(name)) return;

    // Where it isn't clear which folder a path is counted from, a file in any of them will do.
    const folders = [...new Set([
      ...(written ? [path.dirname(written.location.file)] : files.map(({ file }) => path.dirname(file))),
      ...(entry.fromBundleRoot || !written ? [bundleRoot] : []),
    ])];
    lookedFor.push(...folders.map((folder) => path.resolve(folder, name)));
    if (expects === "library" && !option) {
      const found = folders.map((folder) => localLibrary(name, folder));
      if (found.some(({ exists, resolvedPath }) => exists || mayBeBuilt(resolvedPath, outputs))) return;
      report(found.some(({ notAFile }) => notAFile) ? "wrong_kind" : "missing", local, hasGlobCharacters(name));
      return;
    }
    const stats = folders.map((folder) => statSync(path.resolve(folder, name.replace(/\[[^\]]*\]$/, "")), { throwIfNoEntry: false }) ?? statSync(path.resolve(folder, name), { throwIfNoEntry: false }));
    // `-e ./project` takes a folder too.
    const fits = (stat: (typeof stats)[number]) => stat && (option && option[1] !== "-r" ? true : expects === "folder" ? stat.isDirectory() : stat.isFile());
    if (stats.some(fits)) return;
    report(stats.some(Boolean) ? "wrong_kind" : "missing", local);
  };

  for (const [group, entries] of Object.entries(PATH_CHECKS)) {
    const resources = (config.resources as Record<string, unknown> | undefined)?.[group];
    if (!isBlock(resources)) continue;
    for (const [key, resource] of Object.entries(resources)) {
      // Paths in a job with a git_source are paths in that repository: the CLI leaves them alone.
      if (!isBlock(resource) || (group === "jobs" && isBlock(resource.git_source))) continue;
      for (const entry of entries) {
        for (const { at, text } of textsAt(resource, entry.setting.split("."), [])) check(group, key, resource, entry, at, text);
      }
    }
  }
  return { findings, lookedFor };
}
