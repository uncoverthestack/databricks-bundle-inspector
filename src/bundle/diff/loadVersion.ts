import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { VerifiedDatabricksCli } from "../../databricksCli/validateDatabricksCli.js";
import { BUNDLE_FILE_NAMES, rootIncludedFiles } from "../includeFiles.js";
import { execFileAsync, validateBundleWithDependencies, type BundleResult } from "../validateBundle.js";
import type { CannotCompare, DiffVersion } from "./bundleDiff.js";
import type { VersionToCompare } from "./compareVersions.js";
import { withHiddenValues, withoutValues } from "./hiddenValues.js";
import { isRecord, VariableFiller } from "./resolvedResources.js";
import { WrittenBundle } from "./writtenBundle.js";

export const rootFileIn = (has: (name: string) => boolean): string | undefined => BUNDLE_FILE_NAMES.find(has);

export type Loaded = { ok: true; version: VersionToCompare; files: string[] } | { ok: false; reason: CannotCompare };

/** Reads one version the way both are read: without signing in, and with the bundle's own code blocked. `root` is the top of its repository, or of our copy of it. */
export async function loadVersion(version: DiffVersion, folder: string, root: string, cli: VerifiedDatabricksCli, tempDir: string): Promise<Loaded> {
  const result = await validateBundleWithDependencies(folder, undefined, { execFileAsync, resolveDatabricksCli: async () => cli, tempDir });
  if (!result.ok) return { ok: false, reason: notLoaded(version, folder, root, result) };
  const { data: printed } = result;
  if (stoppedByPreinit(printed)) return { ok: false, reason: { code: "preinitScript", version } };

  const files = [rootFileIn((name) => existsSync(path.join(folder, name)))!, ...rootIncludedFiles(folder, printed.include)].map((file) =>
    file.split(path.sep).join("/"),
  );
  const texts = await Promise.all(files.map(async (file) => ({ file, text: await readFile(path.join(folder, file), "utf8") })));
  const written = new WrittenBundle(version, texts, (text, target) => String(new VariableFiller(config, target).text(text)));
  const config = withHiddenValues(printed, written);
  const warnings = (result.issues ?? [])
    .flatMap((issue) => issue.diagnostics ?? [])
    // The python section is listed on its own, with the files that changed.
    .filter(({ message }) => !message.startsWith("This bundle's Python code"));
  return { ok: true, files, version: { config, written, warnings } };
}

/**
 * A blocked `preinit` script stops the CLI before it reads the included files, and every resource in
 * them would look removed. With nothing to include, only the target the CLI adds to a bundle without
 * any is missing.
 */
function stoppedByPreinit({ experimental, include, targets }: { experimental?: unknown; include?: unknown; targets?: unknown }): boolean {
  const scripts = isRecord(experimental) ? experimental.scripts : undefined;
  return isRecord(scripts) && Boolean(scripts.preinit) && ((Array.isArray(include) && include.length > 0) || targets === undefined);
}

/** A path as the comparison names files. For a file that can't be read, the CLI prints the whole path, through a linked folder or not. */
function fromFolder(folder: string, file: string): string {
  const paths = [folder, realpathSync(folder)].map((base) => path.relative(base, path.resolve(base, file)));
  return (paths.find((name) => name !== ".." && !name.startsWith(`..${path.sep}`) && !path.isAbsolute(name)) ?? paths[0]!).split(path.sep).join("/");
}

/** The CLI's words with each file of the repository named from the bundle folder, such as `../shared/jobs.yml`: a whole path is of this machine, or of a copy that is gone by then. */
function withoutFolders(text: string, folder: string, root: string): string {
  const up = path.relative(realpathSync(folder), realpathSync(root));
  // The folder can be open through a link, and the top is named as it is then.
  const names = new Map([path.resolve(folder, up), realpathSync(root)].map((base) => [`${base}${path.sep}`, up && `${up}${path.sep}`]));
  for (const base of [folder, realpathSync(folder)]) names.set(`${base}${path.sep}`, "");
  // The longest first: the others can be a part of it.
  return [...names].sort(([a], [b]) => b.length - a.length).reduce((rest, [base, name]) => rest.replaceAll(base, () => name), text);
}

function notLoaded(version: DiffVersion, folder: string, root: string, { error }: Extract<BundleResult, { ok: false }>): CannotCompare {
  const first = error.diagnostics?.find(({ severity }) => severity === "error");
  const message = withoutFolders(withoutValues(first?.message ?? error.details ?? error.error), folder, root);
  const location = first?.path && first.line
    ? { version, file: fromFolder(folder, first.path), line: first.line, column: first.column || 1 }
    : undefined;
  return { code: "notLoaded", version, message, ...(location ? { location } : {}) };
}
