import { own } from "../ownKeys.js";
import type { PathPart } from "./bundleDiff.js";
import type { SettingChange } from "./recreateSettings.js";
import { ITEM_NAMES, isRecord } from "./resolvedResources.js";

/** Whether two single values mean the same, such as a reference and the name it stands for, or two lists in another order. */
export type SameValue = (before: unknown, after: unknown, setting: string) => boolean;

/** One line of the comparison. */
export interface ValueChange {
  change: SettingChange;
  path: PathPart[];
  /** The path with `[]` for each list item, as the recreate list has it. */
  setting: string;
  before?: unknown;
  after?: unknown;
  /** An item of a list whose items have no name: `path` is the list's, and the value is the item. */
  item?: true;
  /** For such an item: the whole list in each version, to tell what changed inside. */
  lists?: { before: unknown[]; after: unknown[] };
}

const isBlocks = (value: unknown): value is Record<string, unknown>[] => Array.isArray(value) && value.length > 0 && value.every(isRecord);
/** The same, or no list at all: one that is left out, or written as `[]`. */
const isBlocksOrNone = (value: unknown): value is Record<string, unknown>[] | undefined => value === undefined || (Array.isArray(value) && value.every(isRecord));

function join(setting: string, name: string): string {
  return setting === "" ? name : `${setting}.${name}`;
}

/** Same settings with the same values, in any order of keys. Single values are compared as text, so `1200` is `"1200"`. */
export function sameValue(before: unknown, after: unknown, setting: string, same: SameValue): boolean {
  if (before === after) return true;
  // Before anything is read as text: a missing value is not the word "undefined".
  if (before === undefined || before === null || after === undefined || after === null) return false;
  if (Array.isArray(before) && Array.isArray(after)) {
    return (before.length === after.length && before.every((item, index) => sameValue(item, after[index], `${setting}.[]`, same))) || same(before, after, setting);
  }
  if (isRecord(before) && isRecord(after)) {
    const keys = Object.keys(before);
    return (
      keys.length === Object.keys(after).length &&
      keys.every((key) => Object.hasOwn(after, key) && sameValue(before[key], after[key], join(setting, key), same))
    );
  }
  if (typeof before === "object" || typeof after === "object") return false;
  return String(before) === String(after) || same(before, after, setting);
}

/** The field that names every item of both lists, each name used once. */
export function itemName(before: Record<string, unknown>[], after: Record<string, unknown>[]): string | undefined {
  const namesAll = (items: Record<string, unknown>[], field: string) =>
    items.every((item) => typeof own(item, field) === "string") && new Set(items.map((item) => item[field])).size === items.length;
  return ITEM_NAMES.find((field) => namesAll(before, field) && namesAll(after, field));
}

/**
 * Every difference between two values, each once. Named list items are matched by their name, so
 * another order is no change; items without one are compared as a set: added or removed.
 */
export function compareValues(before: unknown, after: unknown, same: SameValue, path: PathPart[] = [], setting = ""): ValueChange[] {
  if (sameValue(before, after, setting, same)) return [];
  if (isRecord(before) && isRecord(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) =>
      compareValues(own(before, key), own(after, key), same, [...path, key], join(setting, key)),
    );
  }
  // A list that came or went is its items, so a new dependency reads the same as one more.
  if ((isBlocks(before) || isBlocks(after)) && isBlocksOrNone(before) && isBlocksOrNone(after)) {
    return compareBlocks(before ?? [], after ?? [], same, path, `${setting}.[]`);
  }
  if (before === undefined) return [{ change: "added", path, setting, after }];
  if (after === undefined) return [{ change: "removed", path, setting, before }];
  return [{ change: "changed", path, setting, before, after }];
}

function compareBlocks(
  before: Record<string, unknown>[],
  after: Record<string, unknown>[],
  same: SameValue,
  path: PathPart[],
  setting: string,
): ValueChange[] {
  const field = itemName(before, after);
  if (field) {
    const byName = (items: Record<string, unknown>[]) => new Map(items.map((item) => [item[field] as string, item]));
    const [old, now] = [byName(before), byName(after)];
    return [...new Set([...old.keys(), ...now.keys()])].flatMap((name) =>
      compareValues(old.get(name), now.get(name), same, [...path, { key: field, value: name }], setting),
    );
  }
  const left = [...after];
  const removed = before.filter((item) => {
    const match = left.findIndex((other) => sameValue(item, other, setting, same));
    if (match !== -1) left.splice(match, 1);
    return match === -1;
  });
  const lists = { before, after };
  return [
    ...removed.map((item): ValueChange => ({ change: "removed", path, setting, before: item, item: true, lists })),
    ...left.map((item): ValueChange => ({ change: "added", path, setting, after: item, item: true, lists })),
  ];
}

/**
 * Every single setting that differs inside two values, list items by position, as `bundle plan`
 * compares them. A block that came or went and that `isOne` knows is not looked into. An empty text
 * is the same as no setting there, except as an item of a list.
 */
export function changedSettings(
  before: unknown,
  after: unknown,
  setting: string,
  same: SameValue,
  isOne: (setting: string) => boolean,
): { setting: string; change: SettingChange }[] {
  if (!setting.endsWith("[]") && (before === "" || after === "")) {
    return changedSettings(before === "" ? undefined : before, after === "" ? undefined : after, setting, same, isOne);
  }
  if (before === undefined && after === undefined) return [];
  const change = before === undefined ? "added" : after === undefined ? "removed" : "changed";
  if (change === "changed" && sameValue(before, after, setting, same)) return [];
  if (change !== "changed" && isOne(setting)) return [{ setting, change }];
  const block = [before, after].some(isRecord);
  const list = [before, after].some(Array.isArray);
  const fits = (value: unknown) => value === undefined || (block ? isRecord(value) : Array.isArray(value));
  if ((block || list) && fits(before) && fits(after)) {
    const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
    // A block without settings, such as `snapshot: {}`, is a setting itself.
    if (keys.size > 0) {
      return [...keys].flatMap((key) =>
        changedSettings(
          (before as Record<string, unknown> | undefined)?.[key],
          (after as Record<string, unknown> | undefined)?.[key],
          block ? join(setting, key) : `${setting}.[]`,
          same,
          isOne,
        ),
      );
    }
  }
  return [{ setting, change }];
}
