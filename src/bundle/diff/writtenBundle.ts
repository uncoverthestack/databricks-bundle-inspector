import { posix } from "node:path";
import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { Node } from "yaml";
import { anchorsOf, entries } from "../variableSources.js";
import type { DiffLocation, DiffVersion, PathPart } from "./bundleDiff.js";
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
  return String(written) === String(value);
}

/**
 * Where a version of the bundle writes its resources and settings. The CLI's signed-out output has
 * no lines, so they come from the YAML. Files are parsed when first needed: a comparison that finds
 * nothing in a bundle with all its YAML in one folder never needs them.
 */
export class WrittenBundle {
  private parsed: ParsedFile[] | undefined;
  private readonly resources = new Map<string, Place[]>();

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

  /** Where a resource is written: at the top level, or inside one target. */
  private resource(type: string, key: string, target: string | undefined): Place[] {
    const id = JSON.stringify([type, key, target]);
    let places = this.resources.get(id);
    if (!places) {
      const names = ["resources", type, key];
      places = target === undefined ? this.at(names) : this.inTarget(target, names);
      this.resources.set(id, places);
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
    return this.folder(() => this.resource(type, key, target));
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
    if (typeof part === "string") return this.child(place, part);
    return this.items(place).find((item) => {
      const written = entries(item.source.anchors, item.value).get(part.key)?.value;
      const name = written ? this.plain({ source: item.source, value: written }) : undefined;
      // A pipeline cluster without a label is the default one, and labels ignore case.
      if (part.key === "label") return this.fill(String(name ?? "default"), target).toLowerCase() === part.value.toLowerCase();
      return name !== undefined && name !== null && this.fill(String(name), target) === part.value;
    });
  }

  /**
   * The place a setting is written: in the target's own section when it is there, else at the top
   * level. When neither writes the whole path (a block that comes from a variable), the nearest
   * part of it that is written.
   */
  private find(type: string, key: string, path: readonly PathPart[], target: string | undefined): { place: Place; depth: number } | undefined {
    const scopes = path.length === 0 ? [undefined, target] : [target, undefined];
    let best: { place: Place; depth: number } | undefined;
    for (const scope of new Set(scopes)) {
      for (const start of this.resource(type, key, scope)) {
        let place = start;
        let depth = 0;
        for (; depth < path.length; depth++) {
          const next = this.step(place, path[depth]!, target);
          if (!next) break;
          place = next;
        }
        if (!best || depth > best.depth) best = { place, depth };
      }
    }
    return best;
  }

  /**
   * Where a setting is written, and the text there.
   *
   * @param item With a list whose items have no name: the item to find in it.
   */
  setting(
    type: string,
    key: string,
    path: readonly PathPart[],
    target: string | undefined,
    item?: { value: unknown },
  ): { location: DiffLocation | undefined; written: unknown } | undefined {
    const found = this.find(type, key, path, target);
    if (!found) return undefined;
    if (item && found.depth === path.length) {
      const lists = [found.place, ...[undefined, target].flatMap((scope) => this.listAt(type, key, path, scope, target))];
      for (const list of lists) {
        const match = this.items(list).find((candidate) => canBe(this.plain(candidate), item.value));
        if (match) return { location: this.location(match), written: this.plain(match) };
      }
    }
    return { location: this.location(found.place), written: this.plain(found.place) };
  }

  private listAt(type: string, key: string, path: readonly PathPart[], scope: string | undefined, target: string | undefined): Place[] {
    return this.resource(type, key, scope).flatMap((start) => {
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
  isSensitive(name: string): boolean {
    return String(this.topLevelValue(["variables", name, "sensitive"])) === "true";
  }

  variableLocation(name: string, target: string | undefined): DiffLocation | undefined {
    const place = this.variable(name, target)[0];
    // The value's own line, when it isn't written straight after the name.
    return place && this.location(this.child(place, "default") ?? this.child(place, "lookup") ?? place);
  }

  sectionLocation(section: string, target: string | undefined): DiffLocation | undefined {
    const place = (target === undefined ? [] : this.inTarget(target, [section]))[0] ?? this.at([section])[0];
    return place && this.location(place);
  }

  targetLocation(target: string): DiffLocation | undefined {
    const place = this.inTarget(target, [])[0];
    return place && this.location(place);
  }
}
