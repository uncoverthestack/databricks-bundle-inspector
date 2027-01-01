import type { ParsedBundleConfig } from "../graph/bundleGraph.js";
import { own } from "../ownKeys.js";
import { writtenVariable } from "../targetResolution.js";
import { eachEntry, withSecretsHidden } from "./hiddenValues.js";
import { OWN_NAMES } from "./ownNames.js";
import { isRecord, VariableFiller, type BundleVersion } from "./resolvedResources.js";

const REFERENCE = /\$\{[^}]*\}/g;

/** A yes or no is no secret, and hiding it would hide every other one. */
const YES_OR_NO = /^(?:true|false)$/;

/** Whether a text has something of its own beside its references. `${workspace.x}` alone is no secret: it is written in the open elsewhere too. */
const hasOwnText = (text: string) => (text.includes("${") ? /[\p{L}\p{N}]/u.test(text.replace(REFERENCE, "")) : text !== "");

interface Versions {
  old: BundleVersion;
  new: BundleVersion;
}

/** Whether either version calls a variable a secret. */
export function isSensitive({ old, new: now }: Versions, name: string): boolean {
  return [old, now].some(({ config }) => {
    const definition: unknown = own(config.variables, name);
    return isRecord(definition) && definition.sensitive === true;
  });
}

/**
 * Every value a secret or a sensitive variable has in either version, for the targets both have and
 * for none, and in each way a comparison can show it: as it is written, and with the variables in it
 * filled in, with the bundle's name or without. A variable that only one version calls a secret is
 * one in both. The order is always the same, so a secret gets the same stand-in in the answer and in
 * the drawing.
 */
export function secretTexts(versions: Versions): string[] {
  const texts = new Set<string>();
  const add = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(add);
    else if (isRecord(value)) Object.values(value).forEach(add);
    else if (value !== undefined && value !== null && hasOwnText(String(value)) && !YES_OR_NO.test(String(value))) texts.add(String(value));
  };
  const targetsOf = ({ config }: BundleVersion) => Object.keys(config.targets ?? {});
  const targets = targetsOf(versions.new).filter((target) => targetsOf(versions.old).includes(target));
  const secretsIn = (resources: unknown) => Object.values((isRecord(resources) && isRecord(resources.secrets) ? resources.secrets : {}) as Record<string, unknown>);
  const sensitive = [...new Set([versions.old, versions.new].flatMap(({ config }) => Object.keys(config.variables ?? {})))].filter((name) => isSensitive(versions, name));
  for (const { config } of [versions.old, versions.new]) {
    for (const target of [undefined, ...targets]) {
      const fillers = [new VariableFiller(config, target), new VariableFiller(config, target, undefined, false)];
      const addEach = (written: unknown) => [written, ...fillers.map((filler) => filler.value(written))].forEach(add);
      const inTarget = target === undefined ? undefined : own(config.targets, target)?.resources;
      for (const secret of [...secretsIn(config.resources), ...secretsIn(inTarget)]) if (isRecord(secret)) addEach(secret.value);
      for (const name of sensitive) {
        const written = writtenVariable(config, name, target);
        addEach(written?.lookup ?? written?.value);
      }
    }
  }
  return [...texts];
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/**
 * Puts a stand-in where a name has a secret in it, so a task named after one can still be drawn,
 * joined and told from another. The same secret always gets the same stand-in: `****`, and
 * `****(2)` for a second one, or two tasks named after different secrets would be one box. Deploy
 * refuses `*` and `(` in a task key, so no real task has such a name. Names only the YAML's author can write (a
 * resource's key, a variable, a target, a file) and the CLI's own setting names stay as they are.
 */
export class SecretNames {
  private readonly standIns: Map<string, string>;
  private readonly pattern: RegExp | undefined;

  constructor(secrets: readonly string[]) {
    this.standIns = new Map(secrets.map((secret, index) => [secret, index === 0 ? "****" : `****(${index + 1})`]));
    const longestFirst = [...secrets].sort((a, b) => b.length - a.length);
    const [withReference, plain] = [longestFirst.filter((secret) => secret.includes("${")), longestFirst.filter((secret) => !secret.includes("${"))];
    // In one pass, so a stand-in is never searched. A reference is skipped as a whole: its text is a name, not a value.
    if (secrets.length > 0) this.pattern = new RegExp([...withReference.map(escaped), REFERENCE.source, ...plain.map(escaped)].join("|"), "g");
  }

  hide(text: string): string {
    return this.pattern ? text.replace(this.pattern, (found) => this.standIns.get(found) ?? found) : text;
  }

  /** A setting's path, or a part of one: names people chose, never the CLI's own words. */
  hidePath<Part extends string | { key: string; value: string }>(path: readonly Part[]): Part[] {
    return path.map((part, index) => {
      if (typeof part === "object") return Object.assign({}, part, { value: this.hide(part.value) });
      const block = path[index - 1];
      return typeof block === "string" && Object.hasOwn(OWN_NAMES, block) ? (this.hide(part) as Part) : part;
    });
  }

  /** Every text in a value, and the names in it that people chose. */
  hideIn(value: unknown, block = ""): unknown {
    if (typeof value === "string") return this.hide(value);
    if (typeof value === "number") {
      const text = this.hide(String(value));
      return text === String(value) ? value : text;
    }
    if (Array.isArray(value)) return value.map((item) => this.hideIn(item, block));
    if (!isRecord(value)) return value;
    const isOwn = Object.hasOwn(OWN_NAMES, block);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [isOwn ? this.hide(key) : key, this.hideIn(item, key)]));
  }

  /** The bundle as a view may have it: no secret's own value, and none in any name or text. */
  hideInConfig(config: ParsedBundleConfig): ParsedBundleConfig {
    const section = (name: string, value: unknown): unknown => {
      // The bundle's own variables, which `${var.x}` finds by name.
      if (name === "variables") return eachEntry(value, (variable) => this.hideIn(variable));
      if (name === "targets" || name === "environments") return eachEntry(value, (target) => eachEntry(target, (inside, key) => section(key, inside)));
      return this.hideIn(value, name);
    };
    return eachEntry(withSecretsHidden(config), (value, name) => section(name, value)) as ParsedBundleConfig;
  }
}
