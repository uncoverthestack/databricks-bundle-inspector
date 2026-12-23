/**
 * What the Bundle Changes tab calls a change (#1145): the kind of setting, its name, and what
 * happened to it. A bare name such as `country` says nothing, so its kind always goes in front.
 */
import type { BundleChange, PathPart } from "../../bundle/diff/bundleDiff.js";
import type { Layer } from "../../bundle/diff/layers.js";
import { resourceGroupWords } from "./overviewView.js";

/** The kinds of change, as the row of chips names them. */
export const LAYER_WORDS: Readonly<Record<Layer, string>> = {
  addedOrRemoved: "Added or removed",
  names: "Names",
  compute: "Compute and packages",
  order: "Order",
  code: "Code and inputs",
  schedule: "Schedule",
  access: "Access",
  other: "Other",
};

/** Settings whose names people choose themselves. A test reads the CLI's schema and fails when one is missing. */
export const OWN_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({
    parameter: "base_parameters job_parameters named_parameters notebook_base_parameters notebook_params parameters python_named_params sql_params",
    tag: "custom_tags tags",
    "environment variable": "environment_vars spark_env_vars variables",
    "Spark setting": "spark_conf",
    "Postgres setting": "pg_settings",
    property: "properties table_properties",
    option: "client_config configs format_options options",
    configuration: "configuration",
    filter: "filters",
  }).flatMap(([word, settings]) => settings.split(" ").map((setting) => [setting, word])),
);

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** One item of a list: `permissions` to `permission`. */
const oneOf = (list: string): string => (Object.hasOwn(OWN_NAMES, list) ? OWN_NAMES[list]! : list === "env" ? "environment variable" : resourceGroupWords(list));

/** Blocks that only hold the settings of the task or cluster a change is already said to be in. */
const HOLDS_SETTINGS = /^(?:new_cluster|spec|for_each_task|task|\w+_task)$/;

export interface SettingWords {
  /** Such as `parameter`, or empty when the setting's own name says it. */
  kind: string;
  name: string;
  /** The setting inside a named item, such as `level` of a permission. */
  inside: string;
}

/** The setting a path leads to, inside the task, cluster or resource that is named next to it. */
export function settingWords(path: readonly PathPart[]): SettingWords {
  let steps = [...path];
  if (typeof steps[1] === "object" && ["tasks", "job_clusters", "environments"].includes(steps[0] as string)) steps = steps.slice(2);
  while (steps.length > 1 && typeof steps[0] === "string" && HOLDS_SETTINGS.test(steps[0])) steps = steps.slice(1);
  const item = steps.findIndex((step) => typeof step === "object");
  // `tags` can hold a list of its own (`tags.custom_tags`): the named item says more.
  const at = item >= 0 ? item : steps.findIndex((step, index) => typeof step === "string" && Object.hasOwn(OWN_NAMES, step) && index < steps.length - 1);
  if (at < 0) return { kind: "", name: steps.join("."), inside: "" };
  const step = steps[at]!;
  // A name people chose can have dots of its own, such as spark.sql.shuffle.partitions.
  if (typeof step === "string") return { kind: OWN_NAMES[step]!, name: steps.slice(at + 1).join("."), inside: "" };
  const inside = steps.slice(at + 1).map((part) => (typeof part === "object" ? part.value : part)).join(".");
  return { kind: oneOf(String(steps[at - 1] ?? "item")), name: step.value, inside: inside === "value" ? "" : inside };
}

/** How a change is told: a whole thing, one item of a list, a task waiting for another, or a setting. */
export type ChangeForm = "whole" | "item" | "edge" | "setting";

export interface Sentence {
  lead: string;
  /** Set in bold. */
  name: string;
  /** The old and new text stand in the sentence in place of a name. Otherwise they follow it. */
  holdsValue: boolean;
  tail: string;
}

export function sentenceOf({ form, change, kind, name, inside }: SettingWords & { form: ChangeForm; change: BundleChange["change"] }): Sentence {
  if (form === "whole") return { lead: kind, name: "", holdsValue: true, tail: change };
  if (form === "edge") {
    const lead = { added: "now waits for task", removed: "no longer waits for task", changed: "waits for another outcome of a task:" }[change];
    return { lead, name: "", holdsValue: true, tail: "" };
  }
  if (form === "item") return { lead: change === "added" ? "added to" : "removed from", name, holdsValue: false, tail: "" };
  return { lead: kind, name, holdsValue: false, tail: [inside, change].filter(Boolean).join(" ") };
}

const isBlock = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Each setting inside a block with its whole path, so none is told without what it belongs to. */
function settingsIn(block: Record<string, unknown>, path = ""): string[] {
  return Object.entries(block).flatMap(([key, value]) =>
    isBlock(value) && Object.keys(value).length > 0 ? settingsIn(value, `${path}${key}.`) : `${path}${key}: ${valueText(value)}`,
  );
}

/** A value on one line. A block is `setting: value` pairs; a package is its name and version. Empty ones are written out, or nothing would show. */
export function valueText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (value === "") return '""';
  if (Array.isArray(value)) return value.length === 0 ? "[]" : value.map(valueText).join(", ");
  if (!isBlock(value)) return String(value);
  if (Object.keys(value).length === 0) return "{}";
  const known = (isBlock(value.pypi) ? value.pypi.package : undefined) ?? value.whl ?? value.jar ?? value.task_key;
  if (typeof known === "string" && known !== "") return known;
  // The name of an item is said next to it.
  const [first, ...others] = Object.entries(value).filter(([key]) => key !== "name");
  if (first && others.length === 0 && ["default", "value"].includes(first[0])) return valueText(first[1]);
  return settingsIn(value).join(", ");
}

const LONGEST = 160;
const BEFORE_IT = 40;

/** Long texts, such as a query or a description, from just before the first place they differ. */
export function shortened(before: string | undefined, after: string | undefined): [string | undefined, string | undefined] {
  if ((before?.length ?? 0) <= LONGEST && (after?.length ?? 0) <= LONGEST) return [before, after];
  let same = 0;
  if (before !== undefined && after !== undefined) while (same < before.length && before[same] === after[same]) same++;
  const start = Math.max(0, same - BEFORE_IT);
  const cut = (text: string | undefined) =>
    text === undefined ? undefined : `${start > 0 ? "…" : ""}${text.slice(start, start + LONGEST)}${text.length > start + LONGEST ? "…" : ""}`;
  return [cut(before), cut(after)];
}
