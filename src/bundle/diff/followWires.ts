import type { BundleChange, DiffVersion, Wire, WireEnd } from "./bundleDiff.js";

/** Follows the wires the comparison gives (`joinWires`). On its own, so a view can use it without the comparison. */

export const id = (...parts: string[]) => parts.join("\0");

export function endId({ type, key, part }: WireEnd): string {
  if (!part) return id(type, key);
  return part.kind === "task" ? id(type, key, "task", part.task) : id(type, key, part.list, part.name);
}

/** Where to start following the wires from a change. */
export function startOf({ resource, jobPart }: Pick<BundleChange, "resource" | "jobPart">): WireEnd {
  if (jobPart?.kind === "task") return { ...resource, part: jobPart };
  if (jobPart?.kind === "edge") return { ...resource, part: { kind: "task", task: jobPart.to } };
  if (jobPart?.kind === "shared" && jobPart.name !== undefined) return { ...resource, part: { kind: "shared", list: jobPart.list, name: jobPart.name } };
  return { ...resource };
}

export interface Connection {
  end: WireEnd;
  /** How many wires away: 1 for what uses the changed thing itself. */
  steps: number;
  /** The last wire on the shortest way there. */
  wire: Wire;
}

/**
 * Follows the wires of one version, from a changed thing to everything it is connected to, nearest
 * first. One version at a time: a way that is half old and half new never existed.
 */
export function wireFollower(wires: readonly Wire[], version: DiffVersion, target?: string): (start: WireEnd) => Connection[] {
  const from = new Map<string, Wire[]>();
  for (const wire of wires) {
    const targets = wire[version];
    if (!targets || (target !== undefined && !targets.includes(target))) continue;
    const start = endId(wire.from);
    const others = from.get(start);
    if (others) others.push(wire);
    else from.set(start, [wire]);
  }
  return (start) => {
    const seen = new Set([endId(start)]);
    const found: Connection[] = [];
    let nearest = [start];
    for (let steps = 1; nearest.length > 0; steps++) {
      const next: WireEnd[] = [];
      for (const end of nearest) {
        const { type, key, part } = end;
        // What runs a job is joined to the job, so it is reached from any of the job's tasks.
        const ways = [...(from.get(endId(end)) ?? []), ...(part?.kind === "task" ? (from.get(id(type, key)) ?? []) : [])];
        for (const wire of ways) {
          const reached = endId(wire.to);
          if (seen.has(reached)) continue;
          seen.add(reached);
          found.push({ end: wire.to, steps, wire });
          next.push(wire.to);
        }
      }
      nearest = next;
    }
    return found;
  };
}
