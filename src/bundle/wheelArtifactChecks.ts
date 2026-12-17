import { statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { locator, record, type SourceFile } from "./jobStructure.js";
import type { YamlLocation } from "./sourceLocations.js";

export interface WheelArtifactCheck {
  name: string;
  location: YamlLocation;
  projectFile: string;
  setupFile: string;
  missingBuild: boolean;
  /** Targets confirmed to inherit the broken settings when other targets may differ. */
  targetNames?: string[];
}

const hasBuild = (build: unknown): boolean => build !== undefined && build !== null && build !== "";
const hasFiles = (files: unknown): boolean => Array.isArray(files) ? files.length > 0 : hasBuild(files);

/** An unknown or unreadable file must not establish that setup.py is missing. */
function missingFile(file: string): boolean {
  try {
    statSync(file);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

function hasProject(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function hasEarlyHook(config: unknown): boolean {
  const experimental = record(config).experimental;
  const scripts = record(experimental).scripts;
  return typeof experimental === "string" || typeof scripts === "string" ||
    ["preinit", "postinit", "prebuild"].some((name) => hasBuild(record(scripts)[name]));
}

/** A wheel that falls back to setup.py in a pyproject.toml-only project fails before upload (#714). */
export function checkWheelArtifactBuilds(
  config: { artifacts?: unknown; targets?: unknown },
  bundleRoot: string,
  files: SourceFile[],
  target: string | undefined,
  resolveValue?: (value: string) => string,
): WheelArtifactCheck[] {
  const sourceDocs = files.map((file) => ({ file, doc: record(file.doc), locate: locator(file) }));
  const targets = Object.entries(record(config.targets));
  if (sourceDocs.some(({ doc }) => hasEarlyHook(doc) || (target && hasEarlyHook(record(doc.targets)[target])))) return [];
  const resolveField = (value: unknown) => typeof value === "string" && value.includes("${") && resolveValue
    ? resolveValue(value)
    : value;

  const checks: WheelArtifactCheck[] = [];
  for (const [name, value] of Object.entries(record(config.artifacts))) {
    const artifact = record(value);
    if (artifact.type !== "whl") continue;
    // A selected target's validate output can contain the default command and files
    // added by the CLI. A custom command or a prebuilt wheel doesn't use the fallback.
    if (hasBuild(artifact.build)) {
      if (!target || typeof artifact.build !== "string" || !artifact.build.endsWith(" setup.py bdist_wheel")) continue;
    } else if (hasFiles(artifact.files)) {
      continue;
    }
    const definitions = (targetName?: string) => sourceDocs.flatMap(({ file, doc, locate }) => {
      const parent = targetName ? record(record(doc.targets)[targetName]) : doc;
      const artifacts = record(parent.artifacts);
      return Object.hasOwn(artifacts, name)
        ? [{
            file: file.file,
            raw: artifacts[name],
            location: locate(targetName ? ["targets", targetName, "artifacts", name] : ["artifacts", name], "key"),
          }]
        : [];
    });
    const base = definitions();
    const overrides = target ? definitions(target) : [];
    const written = [...base, ...overrides];
    if (written.length === 0 || written.some(({ raw }) => {
      const files = record(raw).files;
      if (typeof raw === "string") return true;
      // An interpolated complex variable resolves to JSON text. A literal string in files
      // would not be a valid list.
      const resolved = resolveField(files);
      return hasFiles(files) && !(resolved !== files && resolved === "[]");
    })) continue;
    const explicitBuild = written.reduce<unknown>((build, { raw }) => {
      const next = record(raw).build;
      return next === undefined || next === null ? build : next;
    }, undefined);
    if (hasBuild(resolveField(explicitBuild))) continue;
    const location = [...overrides, ...base].find((entry) => entry.location)?.location;
    if (!location) continue;

    const writtenPath = artifact.path;
    if (writtenPath !== undefined && writtenPath !== null && typeof writtenPath !== "string") continue;
    if (writtenPath?.includes("${")) continue;
    // In preview, a relative path in declarations split across directories has no reliable origin.
    const directories = new Set(written.map(({ file }) => dirname(file)));
    if (writtenPath && !isAbsolute(writtenPath) && directories.size > 1) continue;
    const dir = writtenPath ? resolve(dirname(location.file), writtenPath) : bundleRoot;
    const targetNames = target ? [] : targets.filter(([targetName, settings]) => {
      if (hasEarlyHook(settings) || sourceDocs.some(({ doc }) => hasEarlyHook(record(doc.targets)[targetName]))) return false;
      const artifacts = record(settings).artifacts;
      const raw = record(artifacts)[name];
      if (typeof artifacts === "string" || typeof raw === "string") return false;
      const override = record(raw);
      if ((Object.hasOwn(override, "type") && override.type !== artifact.type) || hasBuild(override.build) || hasFiles(override.files)) return false;
      const path = Object.hasOwn(override, "path") ? override.path : writtenPath;
      if (path === undefined || path === null || path === "") return dir === bundleRoot;
      if (typeof path !== "string" || path.includes("${")) return false;
      if (isAbsolute(path)) return resolve(path) === dir;
      // A relative path can change meaning when the target's artifact is declared in another file.
      return resolve(dirname(location.file), path) === dir &&
        definitions(targetName).every(({ file }) => dirname(file) === dirname(location.file));
    }).map(([name]) => name);
    if (!target && targets.length > 0 && targetNames.length === 0) continue;
    const projectFile = join(dir, "pyproject.toml");
    const setupFile = join(dir, "setup.py");
    checks.push({
      name, location, projectFile, setupFile, missingBuild: hasProject(projectFile) && missingFile(setupFile),
      ...(targetNames.length > 0 && targetNames.length < targets.length ? { targetNames } : {}),
    });
  }
  return checks;
}
