import { posix } from "node:path";
import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { Node } from "yaml";
import { anchorsOf, entries } from "../variableSources.js";
import type { DiffLocation, DiffResource, DiffVersion, PathPart } from "./bundleDiff.js";
import { emptyRecord } from "../ownKeys.js";

/** One of the bundle's YAML files, its path from the bundle folder with `/`. */
interface BundleFile {
  file: string;
  text: string;
}

interface ParsedFile {
  file: string;
  lines: LineCounter;
  anchors: ReturnType<typeof anchorsOf>;
  root: Node | null;
}

/** A key with its value, or a list item (no key), in the file it is written in. */
interface Place {
  source: ParsedFile;
  key?: Node | null;
  value: Node | null;
}

/** Where a setting is written, the text there, and whether that is in the target's own section. */
export interface WrittenSetting {
  location: DiffLocation | undefined;
  written: unknown;
  inTarget: boolean;
}

/** What a setting belongs to: a resource, or the bundle itself, whose settings start at its sections (`workspace`). */
export type SettingOwner = DiffResource | "bundle";

/** An item of a list, as it is written and with its variables filled in. */
interface ListedItem {
  list: Place;
  place: Place;
  written: unknown;
  filled: unknown;
}
interface Listed {
  items: ListedItem[];
  /** How often each item is written, by its text. */
  times: Map<string, number>;
}

/** Whether a list item as written can be this value, which has its variables and paths filled in. */
function canBe(written: unknown, value: unknown): boolean {
  if (typeof written === "string" && written.includes("${")) return true;
  if (Array.isArray(written)) {
    return Array.isArray(value) && written.length === value.length && written.every((item, index) => canBe(item, value[index]));
  }
  if (typeof written === "object" && written !== null) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    return Object.entries(written).every(([key, item]) => item === null || canBe(item, (value as Record<string, unknown>)[key]));
  }
  if (typeof written === "string" && typeof value === "string") {
    return written === value || value.endsWith(posix.normalize(written).replace(/^(?:\.\.\/)+/, ""));
  }
  // An empty entry or a plain value, where the other version has settings: not the same one (#1352).
  if (typeof value === "object" && value !== null) return false;
  return String(written) === String(value);
}

/**
 * Where a version of the bundle writes its resources and settings. The CLI's signed-out output has
 * no lines, so they come from the YAML. Files are parsed when first needed: a comparison that finds
 * nothing in a bundle with all its YAML in one folder never needs them.
 */
export class WrittenBundle {
  private parsed: ParsedFile[] | undefined;
  private readonly owners = new Map<string, Place[]>();
  private readonly lists = new Map<string, Listed>();
  private readonly names = new WeakMap<Node, Map<string, Map<string, Place>>>();

  constructor(
    readonly version: DiffVersion,
    readonly files: readonly BundleFile[],
    /** Fills in the variables of one target, to find a list item whose name uses one. */
    private readonly fill: (text: string, target: string | undefined) => string = (text) => text,
  ) {}

  private sources(): ParsedFile[] {
    this.parsed ??= this.files.map(({ file, text }) => {
      const lines = new LineCounter();
      const document = parseDocument(text, { lineCounter: lines, uniqueKeys: false, logLevel: "silent" });
      return { file, lines, anchors: anchorsOf(document), root: document.contents as Node | null };
    });
    return this.parsed;
  }

  private child(place: Place, name: string): Place | undefined {
    const entry = entries(place.source.anchors, place.value).get(name);
    return entry && { source: place.source, ...entry };
  }

  /** The value itself, through the `*alias` it may be written as. */
  private node(place: Place): Node | null {
    if (!place.value || !isAlias(place.value)) return place.value;
    const { source, range } = place.value;
    const start = range?.[0] ?? Infinity;
    return place.source.anchors.get(source)?.filter((node) => (node.range?.[0] ?? Infinity) < start).at(-1) ?? null;
  }

  private items(place: Place): Place[] {
    const node = this.node(place);
    return isSeq(node) ? node.items.map((item) => ({ source: place.source, value: item as Node | null })) : [];
  }

  /** The value as plain data, `<<` merges included. */
  private plain(place: Place, depth = 0): unknown {
    const node = this.node(place);
    if (depth > 50 || !node) return null;
    if (isScalar(node)) return node.value;
    if (isSeq(node)) return this.items(place).map((item) => this.plain(item, depth + 1));
    if (!isMap(node)) return null;
    const out = emptyRecord<unknown>();
    for (const [key, entry] of entries(place.source.anchors, node)) out[key] = this.plain({ source: place.source, ...entry }, depth + 1);
    return out;
  }

  private at(names: readonly string[]): Place[] {
    return this.sources().flatMap((source) => {
      let place: Place | undefined = { source, value: source.root };
      for (const name of names) place = place && this.child(place, name);
      return place ? [place] : [];
    });
  }

  private inTarget(target: string, names: readonly string[]): Place[] {
    const places = this.at(["targets", target, ...names]);
    // The section's older name, which the CLI still reads.
    return places.length > 0 ? places : this.at(["environments", target, ...names]);
  }

  /** Where a resource or the bundle itself is written: at the top level, or inside one target. */
  private owner(owner: SettingOwner, target: string | undefined): Place[] {
    const id = JSON.stringify([owner, target]);
    let places = this.owners.get(id);
    if (!places) {
      const names = owner === "bundle" ? [] : ["resources", owner.type, owner.key];
      places = target === undefined ? this.at(names) : this.inTarget(target, names);
      this.owners.set(id, places);
    }
    return places;
  }

  private folder(places: () => Place[]): string {
    const folders = new Set(this.files.map(({ file }) => posix.dirname(file)));
    if (folders.size === 1) return [...folders][0]!;
    const file = places()[0]?.source.file;
    return file === undefined ? "." : posix.dirname(file);
  }

  /** The folder of the file a resource is written in, which its relative paths count from. */
  resourceFolder(type: string, key: string, target: string | undefined): string {
    return this.folder(() => this.owner({ type, key }, target));
  }

  /** The folder of the file that sets a variable for a target, which paths inside a block value count from. */
  variableFolder(name: string, target: string | undefined): string {
    return this.folder(() => this.variable(name, target));
  }

  private variable(name: string, target: string | undefined): Place[] {
    const own = target === undefined ? [] : this.inTarget(target, ["variables", name]);
    return own.length > 0 ? own : this.at(["variables", name]);
  }

  /** The key's line, or the item's own when it is in a list. */
  private location({ source, key, value }: Place): DiffLocation | undefined {
    const offset = (key ?? value)?.range?.[0];
    if (typeof offset !== "number") return undefined;
    const { line, col } = source.lines.linePos(offset);
    return { version: this.version, file: source.file, line, column: col };
  }

  private step(place: Place, part: PathPart, target: string | undefined): Place | undefined {
    // The CLI gives `compute_id` the name that replaced it.
    if (typeof part === "string") return this.child(place, part) ?? (part === "cluster_id" ? this.child(place, "compute_id") : undefined);
    // Labels ignore case.
    return this.named(place, part.key, target).get(part.key === "label" ? part.value.toLowerCase() : part.value);
  }

  /** The items of a list by one of their fields, the first one of each name. Read once: every change in a long list looks for one. */
  private named(list: Place, field: string, target: string | undefined): ReadonlyMap<string, Place> {
    const node = this.node(list);
    const lists = (node && this.names.get(node)) ?? new Map<string, Map<string, Place>>();
    if (node) this.names.set(node, lists);
    const id = JSON.stringify([field, target]);
    let byName = lists.get(id);
    if (!byName) {
      byName = new Map();
      for (const item of this.items(list)) {
        const written = entries(item.source.anchors, item.value).get(field)?.value;
        const name = written ? this.plain({ source: item.source, value: written }) : undefined;
        // A pipeline cluster without a label is the default one.
        if (field !== "label" && (name === undefined || name === null)) continue;
        const text = this.fill(String(name ?? "default"), target);
        const known = field === "label" ? text.toLowerCase() : text;
        if (!byName.has(known)) byName.set(known, item);
      }
      lists.set(id, byName);
    }
    return byName;
  }

  /**
   * The place a setting is written: in the target's own section when it is there, else at the top
   * level. When neither writes the whole path (a block that comes from a variable), the nearest
   * part of it that is written.
   */
  private find(owner: SettingOwner, path: readonly PathPart[], target: string | undefined): { place: Place; depth: number; inTarget: boolean } | undefined {
    const scopes = path.length === 0 ? [undefined, target] : [target, undefined];
    let best: { place: Place; depth: number; inTarget: boolean } | undefined;
    for (const scope of new Set(scopes)) {
      for (const start of this.owner(owner, scope)) {
        let place = start;
        let depth = 0;
        for (; depth < path.length; depth++) {
          const next = this.step(place, path[depth]!, target);
          if (!next) break;
          place = next;
        }
        if (!best || depth > best.depth) best = { place, depth, inTarget: scope !== undefined };
      }
    }
    // The bundle has no line of its own to fall back on: its files start with any section.
    return owner === "bundle" && best?.depth === 0 ? undefined : best;
  }

  /**
   * Where a setting is written, and the text there.
   *
   * @param item With a list whose items have no name: the item to find in it. Of several with one value, first one that `isEdited`, then one that isn't `isStill` there.
   */
  setting(owner: SettingOwner, path: readonly PathPart[], target: string | undefined, item?: { value: unknown; isEdited: (written: unknown) => boolean; isStill: (written: unknown) => boolean }): WrittenSetting | undefined {
    const found = this.find(owner, path, target);
    if (!found) return undefined;
    const { inTarget } = found;
    if (item && found.depth === path.length) {
      const { items } = this.listed(owner, path, target);
      const isFound = ({ list }: ListedItem) => list.value === found.place.value;
      const ordered = [...items.filter(isFound), ...items.filter((one) => !isFound(one))];
      // One written with a variable can be any value: first the one that is this value once it is filled in.
      const exact = ordered.filter(({ filled }) => canBe(filled, item.value));
      const match = exact.find(({ written }) => item.isEdited(written)) ?? exact.find(({ written }) => !item.isStill(written)) ?? exact[0] ?? ordered.find(({ written }) => canBe(written, item.value));
      if (match) return { location: this.location(match.place), written: match.written, inTarget };
    }
    return { location: this.location(found.place), written: this.plain(found.place), inTarget };
  }

  /** How often a list has an item written like this, at the top level and in the target together. */
  timesListed(owner: SettingOwner, path: readonly PathPart[], target: string | undefined, written: unknown): number {
    return this.listed(owner, path, target).times.get(JSON.stringify(written)) ?? 0;
  }

  /** Whether a list has an item written like this, and it is this value once it is filled in. */
  hasItem(owner: SettingOwner, path: readonly PathPart[], target: string | undefined, written: unknown, value: unknown): boolean {
    return this.timesListed(owner, path, target, written) > 0 && canBe(this.filled(written, target), value);
  }

  /** The items of a list. Read once: each changed item of a long list looks through all of them. */
  private listed(owner: SettingOwner, path: readonly PathPart[], target: string | undefined): Listed {
    const id = JSON.stringify([owner, path, target]);
    let listed = this.lists.get(id);
    if (!listed) {
      const items = this.listsAt(owner, path, target).flatMap((list) =>
        this.items(list).map((place): ListedItem => {
          const written = this.plain(place);
          return { list, place, written, filled: this.filled(written, target) };
        }),
      );
      const times = new Map<string, number>();
      for (const { written } of items) times.set(JSON.stringify(written), (times.get(JSON.stringify(written)) ?? 0) + 1);
      listed = { items, times };
      this.lists.set(id, listed);
    }
    return listed;
  }

  private filled(written: unknown, target: string | undefined): unknown {
    if (typeof written === "string") return this.fill(written, target);
    if (Array.isArray(written)) return written.map((item) => this.filled(item, target));
    if (typeof written !== "object" || written === null) return written;
    const out = emptyRecord<unknown>();
    for (const [key, item] of Object.entries(written)) out[key] = this.filled(item, target);
    return out;
  }

  private listsAt(owner: SettingOwner, path: readonly PathPart[], target: string | undefined): Place[] {
    return [...new Set([undefined, target])].flatMap((scope) => this.owner(owner, scope)).flatMap((start) => {
      let place: Place | undefined = start;
      for (const part of path) place = place && this.step(place, part, target);
      return place ? [place] : [];
    });
  }

  private topLevelValue(names: readonly string[]): unknown {
    const place = this.at(names)[0];
    return place && this.plain(place);
  }

  /** A secret's value and a variable's default as written at the top level, where the CLI hides them. To be compared, never shown. */
  secretValue(key: string): unknown {
    return this.topLevelValue(["resources", "secrets", key, "value"]);
  }
  variableDefault(name: string): unknown {
    return this.topLevelValue(["variables", name, "default"]);
  }
  /** Whether the target sets the variable itself, instead of using its default. */
  setsVariable(name: string, target: string | undefined): boolean {
    return target !== undefined && this.inTarget(target, ["variables", name]).length > 0;
  }
  /** Where a variable gets its value, or the nearest part that is written of a setting inside that value. */
  variableLocation(name: string, target: string | undefined, inside: readonly PathPart[] = []): DiffLocation | undefined {
    const places = this.variable(name, target);
    // The value's own line, when it isn't written straight after the name.
    let value = places.map((place) => this.child(place, "default") ?? this.child(place, "lookup")).find((place) => place) ?? places[0];
    for (const part of inside) {
      const next = value && this.step(value, part, target);
      if (!next) break;
      value = next;
    }
    return value && this.location(value);
  }

  targetLocation(target: string): DiffLocation | undefined {
    const place = this.inTarget(target, [])[0];
    return place && this.location(place);
  }
}
