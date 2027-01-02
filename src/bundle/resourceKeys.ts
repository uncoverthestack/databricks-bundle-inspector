import { parse } from "yaml";
import type { SourceFile } from "./jobStructure.js";
import type { YamlLocation } from "./sourceLocations.js";
import { keyLocator } from "./targetChecks.js";
import { isAtLeastVersion } from "../databricksCli/parsing.js";

/**
 * A resource key with a dot in it (#511). `bundle validate` accepts it, and deploy fails on
 * every CLI from v0.299.2 to v1.28.0, for jobs, pipelines and schemas alike (live,
 * 2026-11-25): the Terraform engine with "Invalid resource name", the direct engine with
 * a crash. Nothing in the bundle deploys, not even the resources next to it. On a bundle
 * deployed before, the direct engine uploads the files first, so an existing job ran the new
 * code with its old settings (live, CLI v1.28.0, 2026-11-27, #577).
 * The CLI reports it with no target either, so it is checked in both.
 * A key with "[" fails the same way: validate passes and deploy crashes (live, CLI v1.32.0,
 * 2026-12-20, #1091). The deploy engine reads "resources.<group>.<key>" as a path, so "."
 * and "[" both point it elsewhere. From v1.33.0 (databricks/cli#8109) validate stops on the
 * same two characters with a target; the structural preview still says nothing.
 */
export interface ResourceKeyFinding {
  group: string;
  key: string;
  title: string;
  fixHint: string;
  location?: YamlLocation;
}

/** The first CLI whose validate rejects such a key, so no deploy starts (live, 2026-12-23, #577). */
const KEY_REJECTED_CLI_VERSION = "v1.33.0";

/**
 * The key in the CLI's own error for it (bundle/config/validate/no_path_syntax_in_resource_key.go),
 * or undefined for any other message.
 */
export function rejectedResourceKey(message: string): string | undefined {
  const quoted = /^resource key ("(?:[^"\\]|\\.)*") must not contain "\." or "\["$/.exec(message)?.[1];
  if (quoted === undefined) return undefined;
  try {
    return JSON.parse(quoted) as string;
  } catch {
    // Go escapes some characters in ways JSON doesn't have: the CLI's line is kept.
    return undefined;
  }
}

/** Characters the deploy engine reads as path syntax in a resource key. */
const PATH_CHARACTERS = [".", "["] as const;
const CHARACTER_NAMES: Record<(typeof PATH_CHARACTERS)[number], string> = { ".": "a dot", "[": 'a "["' };

/** One answer per file as read, for the checks of every target. */
const keysIn = new WeakMap<SourceFile, string[]>();

/**
 * Every key under any `resources.<group>` in a file, read without resolving YAML merges, so a
 * merge entry the CLI resolves differently (a key repeated across `<<` sources) still counts as
 * taken. Too many names only makes a suggestion skip a few more.
 */
function resourceKeysAnywhere(file: SourceFile): string[] {
  const known = keysIn.get(file);
  if (known) return known;
  let raw: unknown = file.doc;
  if (file.text !== undefined) {
    try {
      raw = parse(file.text, { merge: false, uniqueKeys: false });
    } catch {
      // Keep the parsed document.
    }
  }
  const found: string[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 64 || typeof node !== "object" || node === null) return;
    if (Array.isArray(node)) return node.forEach((item) => walk(item, depth + 1));
    for (const [key, value] of Object.entries(node)) {
      if (key === "resources") for (const entries of Object.values(record(value))) found.push(...Object.keys(record(entries)));
      walk(value, depth + 1);
    }
  };
  walk(raw, 0);
  keysIn.set(file, found);
  return found;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * @param cliVersion The CLI that wrote the output, such as `v1.33.0`. When unknown, the newest
 * CLI's behaviour is described.
 */
export function findResourceKeyProblems(cliOutput: unknown, files: SourceFile[], cliVersion?: string): ResourceKeyFinding[] {
  const outcome = !cliVersion || isAtLeastVersion(cliVersion, KEY_REJECTED_CLI_VERSION) !== false
    ? "Otherwise validate and deploy stop on this key."
    : "Otherwise deploy crashes, and jobs deployed before may run the new code with their old settings.";
  const bundle = record(cliOutput);
  const locate = keyLocator(files);
  const targets = Object.keys(record(bundle.targets));
  // A real target's output has no targets; the YAML files still say where each one is written.
  // The target being inspected comes first, so a key in several targets points at its own line.
  const selected = record(bundle.bundle).target;
  const writtenTargets = [
    ...new Set([
      ...(typeof selected === "string" ? [selected] : []),
      ...targets,
      ...files.flatMap((file) => Object.keys(record(record(file.doc).targets))),
    ]),
  ];
  const findings: ResourceKeyFinding[] = [];
  // The structural preview keeps a target's own resources under the target; a real
  // target's output has them merged into `resources`.
  const seen = new Set<string>();
  const keys = [bundle.resources, ...targets.map((target) => record(record(bundle.targets)[target]).resources)].flatMap(
    (resources) => Object.entries(record(resources)).flatMap(([group, entries]) => Object.keys(record(entries)).map((key) => [group, key] as const)),
  );
  // A key must be unique across every resource type and script (the CLI's unique_resource_keys),
  // so a suggested name skips the keys the bundle has and the names already suggested.
  // A real target's output has only that target's resources, so the YAML's other targets are read
  // too: a name another target uses would merge the renamed resource into that one (#1091).
  const writtenKeys = files.flatMap(resourceKeysAnywhere);
  const taken = new Set([
    ...keys.map(([, key]) => key),
    ...writtenKeys,
    ...files.flatMap((file) => Object.keys(record(record(file.doc).scripts))),
    ...Object.keys(record(bundle.scripts)),
  ]);
  const suggest = (key: string) => {
    // "*" is rejected at validate from CLI v1.32.0, so it is dropped too; "load[*]" becomes "load".
    const base = key.replace(/[.[]/g, "_").replace(/[\]*]/g, "").replace(/_+$/, "") || "resource";
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    taken.add(name);
    return name;
  };
  for (const [group, key] of keys) {
    const id = `${group}.${key}`;
    const bad = PATH_CHARACTERS.filter((character) => key.includes(character));
    if (bad.length === 0 || seen.has(id)) continue;
    seen.add(id);
    // Written in the bundle's resources, or only in a target's.
    const location =
      locate(["resources", group, key]) ??
      writtenTargets.map((target) => locate(["targets", target, "resources", group, key])).find(Boolean);
    findings.push({
      group,
      key,
      title: `The resource key "${key}" has ${bad.map((character) => CHARACTER_NAMES[character]).join(" and ")}, which deploy doesn't accept, so deploy may fail.`,
      fixHint: `Rename it to "${suggest(key)}" and update any \${resources.${group}.${key}...} references. ${outcome}`,
      ...(location ? { location } : {}),
    });
  }
  return findings;
}
