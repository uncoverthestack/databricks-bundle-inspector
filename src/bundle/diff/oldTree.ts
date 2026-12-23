import path from "node:path";
import { matchGoSegment, patternSegments } from "../goGlob.js";
import type { FileReason } from "./bundleDiff.js";

/** A file's text in Git. */
interface Blob {
  id: string;
  /** Where it really is, once links are followed: what Git's attributes are about. */
  real: string;
}

export interface TreeEntry {
  name: string;
  mode: string;
  id: string;
}

/** Where a name leads: a place in the tree, or why it can't be followed. */
type Place = { at: string } | { reason: FileReason };

/** More links than a real path ever has: past this it goes round in a circle, as Linux decides it. */
const MAX_LINKS = 40;

const LINK = "120000";
const SUBMODULE = "160000";

/** Windows and macOS open `Jobs/a.yml` when `jobs/a.yml` is asked for. */
const IGNORES_CASE = process.platform === "win32" || process.platform === "darwin";
const isSame = (a: string, b: string) => a === b || (IGNORES_CASE && a.toLowerCase() === b.toLowerCase());

/**
 * The files of one commit, with its links followed inside the commit. Nothing is looked up on disk:
 * a link of an old version could lead anywhere there by now.
 */
export class OldTree {
  private readonly blobs = new Map<string, string>();
  private readonly links = new Set<string>();
  private readonly submodules = new Set<string>();
  /** The names in each folder. */
  private readonly folders = new Map<string, Set<string>>([["", new Set()]]);

  /** @param targets Where each link leads, by its ID. One that Git doesn't have here is missing. */
  constructor(entries: readonly TreeEntry[], private readonly targets: ReadonlyMap<string, string>) {
    for (const { name, mode, id } of entries) {
      if (mode === SUBMODULE) this.submodules.add(name);
      else this.blobs.set(name, id);
      if (mode === LINK) this.links.add(name);
      for (let at = name; at !== ""; ) {
        const parent = path.posix.dirname(at) === "." ? "" : path.posix.dirname(at);
        const names = this.folders.get(parent);
        if (names) names.add(path.posix.basename(at));
        else this.folders.set(parent, new Set([path.posix.basename(at)]));
        at = parent;
      }
    }
  }

  /** Follows every link in a name, one step at a time, as opening the file would. */
  private follow(name: string): Place {
    const left = name.split("/");
    const done: string[] = [];
    for (let links = 0; left.length > 0; ) {
      const step = left.shift()!;
      if (step === "" || step === ".") continue;
      if (step === "..") {
        if (done.length === 0) return { reason: "outsideRepository" };
        done.pop();
        continue;
      }
      const here = [...done, step].join("/");
      if (this.submodules.has(here)) return { reason: "inSubmodule" };
      if (!this.links.has(here)) {
        done.push(step);
        continue;
      }
      const target = this.targets.get(this.blobs.get(here)!);
      if (target === undefined) return { reason: "notDownloaded" };
      if (path.posix.isAbsolute(target) || /^[A-Za-z]:/.test(target) || target.includes("\\")) return { reason: "outsideRepository" };
      if (++links > MAX_LINKS) return { reason: "brokenLink" };
      left.unshift(...target.split("/"));
    }
    const at = done.join("/");
    return this.blobs.has(at) || this.folders.has(at) ? { at } : { reason: "brokenLink" };
  }

  file(name: string): Blob | undefined {
    const place = this.follow(name);
    const id = "at" in place ? this.blobs.get(place.at) : undefined;
    return id === undefined ? undefined : { id, real: (place as { at: string }).at };
  }

  /** The files at their own place, not behind a link. */
  plainFiles(): [name: string, blob: Blob][] {
    return [...this.blobs].flatMap(([name, id]) => (this.links.has(name) ? [] : [[name, { id, real: name }] as [string, Blob]]));
  }

  /**
   * What an `include` entry selects, as the CLI looks for it, links and all. A link on the way that
   * can't be followed is in `stopped`: what is behind it isn't known.
   */
  select(folder: string, entry: string): { files: Map<string, Blob>; stopped: Map<string, FileReason> } {
    const files = new Map<string, Blob>();
    const stopped = new Map<string, FileReason>();
    const segments = patternSegments(path.posix.join(folder, entry));
    if (segments[0] === "..") return { files, stopped: new Map([[segments.join("/"), "outsideRepository"]]) };
    let found = [""];
    for (const segment of segments) {
      const next: string[] = [];
      for (const name of found) {
        const place = this.follow(name);
        for (const child of ("at" in place ? this.folders.get(place.at) : undefined) ?? []) {
          if (!(/[*?[\\]/.test(segment) ? matchGoSegment(segment, child) === true : isSame(segment, child))) continue;
          const inside = name === "" ? child : `${name}/${child}`;
          const leadsTo = this.follow(inside);
          if ("reason" in leadsTo) stopped.set(inside, leadsTo.reason);
          else next.push(inside);
        }
      }
      found = next;
    }
    for (const name of found) {
      const blob = this.file(name);
      if (blob) files.set(name, blob);
    }
    return { files, stopped };
  }
}
