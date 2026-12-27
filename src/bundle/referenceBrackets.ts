/**
 * Bundle values in brackets the Databricks CLI doesn't fill in (#1296). It reads only `${var.region}`,
 * with no space inside. Written as `{{var.region}}`, `${{ var.region }}` or `${ var.region }`, validate
 * and deploy pass, and the job gets that text as the value (checked live, CLI v1.33.0, 2026-12-27).
 *
 * Only what can be nothing else counts: `bundle.name`, `bundle.target`, and a variable the bundle
 * declares. `{{job.parameters.region}}`, or a template of someone's own, is left alone.
 */
import type { SourceFile } from "./jobStructure.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { own } from "./ownKeys.js";
import { findWritten, joinPath, settingsReached, writtenPaths } from "./settingVariables.js";
import type { YamlLocation } from "./sourceLocations.js";
import { splitVariableReference, valueAtPath } from "./targetResolution.js";

const BUNDLE_VALUE = String.raw`bundle\.(?:name|target)|var\.[A-Za-z][^\s{}]*`;
/** In a job's brackets, with or without a `$`, or in the right ones with a space inside. `$${` is kept as text on purpose. */
const WRONG_BRACKETS = new RegExp(
  String.raw`(?<![{$])(?:\$?\{\{\s*(${BUNDLE_VALUE})\s*\}\}(?!\})|\$\{(?:\s+(${BUNDLE_VALUE})\s*|(${BUNDLE_VALUE})\s+)\})`,
  "g",
);

/** The same text with the bundle's name, target and variables written so that the CLI fills them in. */
export function withBundleBrackets(text: string, bundle: ParsedBundleConfig): string {
  return text.replace(WRONG_BRACKETS, (written, ...groups: (string | undefined)[]) => {
    const value = (groups[0] ?? groups[1] ?? groups[2])!;
    const isKnown = value.startsWith("bundle.") || own(bundle.variables, splitVariableReference(value.slice(4)).name) !== undefined;
    return isKnown ? `\${${value}}` : written;
  });
}

export interface UnfilledReference {
  /** As written, such as `{{var.region}}`: the first one, when the setting has several. */
  reference: string;
  /** As the CLI fills it in: `${var.region}`. */
  corrected: string;
  /** The whole setting as written, and with every reference in it corrected. */
  rename: { from: string; to: string };
  yamlPath: string;
  /** The resource it belongs to, e.g. `resources.jobs.nightly`. */
  resourceId?: string;
  /** The task it belongs to, e.g. `resources.jobs.nightly.tasks.load`. */
  taskId?: string;
  location: YamlLocation;
}

/**
 * The settings with a bundle value in the wrong brackets, one per line of the bundle's files.
 *
 * @param target The target picked; none in the structural preview.
 */
export function findUnfilledReferences(cliOutput: ParsedBundleConfig, files: SourceFile[], target: string | undefined): UnfilledReference[] {
  // Python in the bundle can change any setting before deploy, and only a target runs it.
  if (!target && hasMutators(cliOutput)) return [];
  const found = new Map<string, UnfilledReference>();
  /** Written once with an anchor and used here through its alias, so on the alias's line. */
  const aliased = new Map<string, UnfilledReference>();
  for (const { path, text, local } of settingsReached(cliOutput, target)) {
    // What a variable is for, in words.
    if (local[0] === "variables" && local[2] === "description") continue;
    const wrong = [...text.matchAll(WRONG_BRACKETS)]
      .map(([reference]) => ({ reference, corrected: withBundleBrackets(reference, cliOutput) }))
      .find(({ reference, corrected }) => corrected !== reference);
    const written = wrong && findWritten(files, writtenPaths(path, target), wrong.reference);
    if (!written) continue;
    const { file, line, column } = written.location;
    const place = `${file}:${line}:${column}`;
    const isAlias = written.throughAlias || files.find((source) => source.file === file)?.text?.split(/\r?\n/)[(line ?? 1) - 1]?.[(column ?? 1) - 1] === "*";
    const list = isAlias ? aliased : found;
    if (list.has(place)) continue;
    const isInTask = local[0] === "resources" && local[1] === "jobs" && local[3] === "tasks" && local.length > 5;
    const task = isInTask ? valueAtPath(cliOutput, path.slice(0, path.length - local.length + 5)).value : undefined;
    const taskKey = (task as { task_key?: unknown } | undefined)?.task_key;
    list.set(place, {
      ...wrong,
      rename: { from: written.text, to: withBundleBrackets(written.text, cliOutput) },
      yamlPath: joinPath(written.path),
      ...(local[0] === "resources" && local.length > 2 ? { resourceId: joinPath(local.slice(0, 3)) } : {}),
      ...(typeof taskKey === "string" ? { taskId: `${joinPath(local.slice(0, 3))}.tasks.${taskKey}` } : {}),
      location: written.location,
    });
  }
  // The line an anchor writes the text on is the one to fix, so its aliases aren't listed too.
  const texts = new Set([...found.values()].map(({ rename }) => rename.from));
  return [...found.values(), ...[...aliased.values()].filter(({ rename }) => !texts.has(rename.from))];
}

function hasMutators(cliOutput: ParsedBundleConfig): boolean {
  const { python, experimental } = cliOutput as { python?: { mutators?: unknown }; experimental?: { python?: { mutators?: unknown } } };
  return [python?.mutators, experimental?.python?.mutators].some((mutators) => Array.isArray(mutators) && mutators.length > 0);
}
