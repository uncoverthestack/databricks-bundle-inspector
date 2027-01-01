/**
 * `${resources.<type>.<key>...}` where the bundle has no such resource (#1431). `bundle validate`
 * passes, also with a target, and deploy stops before it changes anything. Checked live, serverless,
 * 2026-12-30, on Databricks CLI v1.34.0 (two runs each), v1.17.0 and v0.299.0:
 *
 * - It fails in any setting of a resource: a pipeline task, a parameter, a tag, a description, a
 *   permission, a volume's schema, an environment's dependency.
 * - A resource that only another target has doesn't count, nor does one that is still deployed but
 *   was removed from the bundle.
 * - A type that doesn't exist fails the same way: `${resources.pipeline.sales.id}`.
 * - In a variable's value it fails only when a resource uses the variable.
 * - Deploy reads it after a target's tasks, parameters and clusters are merged into the bundle's by
 *   name, so one that the target replaces there doesn't fail (#1453; a task and a parameter deployed, v0.299.0 and v1.34.0, 2027-01-01).
 */
import type { SourceFile } from "./jobStructure.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { suggestName } from "./nameSuggestion.js";
import { hasOwnKey, own } from "./ownKeys.js";
import { findWritten, joinPath, settingsReached, writtenPaths, type Path, type ReachedSetting } from "./settingVariables.js";
import type { YamlLocation } from "./sourceLocations.js";
import { variableReferences } from "./targetChecks.js";
import { valueAtPath } from "./targetResolution.js";

export interface MissingResourceReference {
  /** As written: `${resources.pipelines.sale.id}`. */
  reference: string;
  /** What it names: `resources.pipelines.sale`. */
  names: string;
  /** The reference with its one likely misspelling corrected. */
  suggestion?: string;
  yamlPath: string;
  /** The resource it is written in, e.g. `resources.jobs.nightly`. */
  resourceId: string;
  /** The task it is written in, e.g. `resources.jobs.nightly.tasks.load`. */
  taskId?: string;
  /** The targets it fails, when that isn't all of them. */
  targets: string[];
  location: YamlLocation;
  /** The setting takes it from a variable, so its line doesn't have the reference. */
  fromVariable?: true;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

type Groups = Record<string, unknown>;

/** The key misspelled by one letter, or the type written as one: `resources.pipeline.sales`. */
function suggest(groups: Groups[], type: string, key: string): [type: string, key: string] | undefined {
  const keysOf = (group: string) => groups.flatMap((all) => Object.keys(isRecord(own(all, group)) ? (own(all, group) as object) : {}));
  if (keysOf(`${type}s`).includes(key)) return [`${type}s`, key];
  const similar = suggestName(key, keysOf(type));
  return similar === undefined ? undefined : [type, similar];
}

/** A Run Job task's `job_id` that `run_job_unknown_job` reports (see jobIdProblem in jobSettings.ts). */
function isRunJobFinding({ local, text, inTarget }: ReachedSetting, type: string, anyTargetHasIt: boolean): boolean {
  return !inTarget && local.at(-2) === "run_job_task" && local.at(-1) === "job_id" &&
    /^\$\{[^{}]+\}$/.test(text.trim()) && (type === "job" || type === "pipelines" || (type === "jobs" && !anyTargetHasIt));
}

/** The line of a setting, or of the nearest one above it that has a line. */
function nearestLocation(files: SourceFile[], places: Path[]): { path: Path; location: YamlLocation } | undefined {
  for (const path of places) {
    for (const file of files) {
      const location = valueAtPath(file.doc, path).found ? file.locations?.get(joinPath(path)) : undefined;
      if (location) return { path, location };
    }
  }
  return undefined;
}

/**
 * The references to a resource that a target reaching them doesn't have, one per line and reference.
 *
 * @param target The target picked; none in the structural preview.
 */
export function findMissingResourceReferences(cliOutput: ParsedBundleConfig, files: SourceFile[], target: string | undefined): MissingResourceReference[] {
  // Python in the bundle can add resources, and the inspector never runs it.
  const { python, experimental, targets } = cliOutput as { python?: unknown; experimental?: { python?: unknown }; targets?: Record<string, unknown> };
  if (python || experimental?.python) return [];

  const groupsOf = (name: string | undefined): Groups[] => {
    const ownTarget = name === undefined || target ? undefined : own(targets, name);
    return [cliOutput.resources, isRecord(ownTarget) ? ownTarget.resources : undefined].filter(isRecord);
  };
  const has = (name: string | undefined, type: string, key: string) =>
    groupsOf(name).some((groups) => isRecord(own(groups, type)) && hasOwnKey(own(groups, type) as Record<string, unknown>, key));

  const found = new Map<string, MissingResourceReference>();
  for (const setting of settingsReached(cliOutput, target, "deploy")) {
    const { path, text, local, reaching, everywhere } = setting;
    if (local[0] !== "resources" || local.length < 4 || !text.includes("${resources.")) continue;
    for (const name of new Set(variableReferences(text))) {
      const [root, type, key] = name.replace(/\[.*$/, "").split(".");
      // The CLI's own resources are never in the bundle.
      if (root !== "resources" || !type || !key || type.startsWith("internal_")) continue;
      const failing = reaching.filter((each) => !has(each, type, key));
      if (failing.length === 0) continue;
      const anyTargetHasIt = !target && Object.keys(targets ?? {}).some((each) => has(each, type, key));
      if (isRunJobFinding(setting, type, anyTargetHasIt)) continue;

      const reference = `\${${name}}`;
      // From a variable, only the setting that uses it has a line.
      const places = writtenPaths(path, target);
      const inPlace = findWritten(files, places, reference);
      const written = inPlace ?? nearestLocation(files, places);
      if (!written) continue;
      const { file, line, column } = written.location;
      const place = [file, line, column, reference].join("\u0000");
      const failingTargets = failing.length < everywhere ? failing.filter((each): each is string => each !== undefined) : [];
      const first = found.get(place);
      // Written once with an anchor and used in several places. No targets means all of them.
      if (first) {
        first.targets = first.targets.length > 0 && failingTargets.length > 0 ? [...new Set([...first.targets, ...failingTargets])] : [];
        continue;
      }
      const corrected = suggest(groupsOf(failing[0]), type, key);
      const taskKey = local[1] === "jobs" && local[3] === "tasks" && local.length > 5
        ? (valueAtPath(cliOutput, path.slice(0, path.length - local.length + 5)).value as { task_key?: unknown } | undefined)?.task_key
        : undefined;
      const resourceId = joinPath(local.slice(0, 3));
      found.set(place, {
        reference,
        names: `resources.${type}.${key}`,
        ...(corrected ? { suggestion: reference.replace(`resources.${type}.${key}`, `resources.${corrected.join(".")}`) } : {}),
        yamlPath: joinPath(written.path),
        resourceId,
        ...(typeof taskKey === "string" ? { taskId: `${resourceId}.tasks.${taskKey}` } : {}),
        targets: failingTargets,
        location: written.location,
        ...(inPlace ? {} : { fromVariable: true as const }),
      });
    }
  }
  return [...found.values()];
}
