/** The changed part of a job as a Mermaid graph, for the change report (#104). */
import type { PlacedChange } from "../bundle/diff/words/bundleChanges.js";
import { countEdits } from "../bundle/diff/words/bundleChanges.js";
import { plural } from "../bundle/diff/words/changeWords.js";
import type { ParsedBundleConfig } from "../bundle/graph/bundleGraph.js";

/** The tasks of one version of a job, each with the tasks it waits for. */
type Waits = ReadonlyMap<string, ReadonlySet<string>>;

function waitsIn(config: ParsedBundleConfig, job: string): Waits {
  const jobs = config.resources?.jobs as Record<string, { tasks?: { task_key?: unknown; depends_on?: { task_key?: unknown }[] | null }[] | null } | null> | undefined;
  const tasks = jobs && Object.hasOwn(jobs, job) ? jobs[job]?.tasks : undefined;
  return new Map((tasks ?? []).map((task) => [String(task?.task_key), new Set((task?.depends_on ?? []).map((other) => String(other?.task_key)))]));
}

const LONGEST_NAME = 40;

/**
 * A name inside a Mermaid label. Everything but letters, digits, `_` and `-` is written as its
 * number, which Mermaid shows as the character: nothing in a name can end the label, start a
 * new line of the graph, or be read as HTML, Markdown or a link. `fa:fa-car` would still be an icon,
 * so a `:` has an invisible space after it (seen with Mermaid 11.17).
 */
export function mermaidText(name: string): string {
  const characters = Array.from(name);
  const shown = characters.length > LONGEST_NAME ? [...characters.slice(0, LONGEST_NAME - 1), "…"] : characters;
  return shown.map((character) => (/^[\p{L}\p{N} _-]$/u.test(character) ? character : `#${character.codePointAt(0)!};${character === ":" ? "\u200b" : ""}`)).join("");
}

export interface JobGraph {
  /** How many boxes it has. */
  size: number;
  text: string;
}

/**
 * The tasks that changed and those right before and after them, in both versions. Nothing when only
 * one task changed and the order stayed, or when none of them are connected: the list below says it all.
 */
export function jobGraph(changes: readonly PlacedChange[], job: string, versions: { old: ParsedBundleConfig; now: ParsedBundleConfig }): JobGraph | undefined {
  const [old, now] = [waitsIn(versions.old, job), waitsIn(versions.now, job)];
  const start = `resources.jobs.${job}.tasks.`;
  const byTask = new Map<string, PlacedChange[]>();
  for (const change of changes) {
    if (change.taskId === undefined || change.onlyVariables) continue;
    const task = change.taskId.slice(start.length);
    byTask.set(task, [...(byTask.get(task) ?? []), change]);
  }
  const lines = new Map<string, { from: string; to: string }>();
  for (const [to, waits] of [...old, ...now]) {
    for (const from of waits) if (byTask.has(from) || byTask.has(to)) lines.set(JSON.stringify([from, to]), { from, to });
  }
  const orderChanged = [...lines.values()].some(({ from, to }) => old.get(to)?.has(from) !== now.get(to)?.has(from));
  if (lines.size === 0 || (byTask.size < 2 && !orderChanged)) return undefined;
  const names = [...new Set([...now.keys(), ...old.keys(), ...[...lines.values()].flatMap(({ from, to }) => [from, to])])].filter((name) => byTask.has(name) || [...lines.values()].some(({ from, to }) => from === name || to === name));
  const idOf = new Map(names.map((name, index) => [name, `t${index}`]));

  const box = (name: string): string => {
    const mine = byTask.get(name) ?? [];
    const [look, words] =
      now.has(name) && !old.has(name) && old.size > 0 ? ["added", "new"]
      : old.has(name) && !now.has(name) ? ["removed", "removed"]
      : mine.length === 0 ? ["", ""]
      : ["changed", mine.every(({ form }) => form === "files") ? "code changed" : plural(countEdits(mine), "change")];
    return `  ${idOf.get(name)!}["${mermaidText(name)}${words ? `<br>${words}` : ""}"]${look ? `:::${look}` : ""}`;
  };
  const line = ({ from, to }: { from: string; to: string }): string => {
    const [was, is] = [old.get(to)?.has(from) === true, now.get(to)?.has(from) === true];
    // A line of a task that is new or gone says nothing its box doesn't say.
    const isOwn = was !== is && old.has(from) === now.has(from) && old.has(to) === now.has(to);
    const arrow = was === is ? "-->" : is ? (isOwn ? "== new ==>" : "==>") : isOwn ? "-. removed .->" : "-.->";
    return `  ${idOf.get(from)!} ${arrow} ${idOf.get(to)!}`;
  };
  return {
    size: names.length,
    text: [
      "```mermaid",
      "flowchart LR",
      ...names.map(box),
      ...[...lines.values()].map(line),
      // Only the border has a colour, so the text keeps the one GitHub gives it on a light or a dark page.
      "  classDef changed stroke-width:3px",
      "  classDef added stroke:#2da44e,stroke-width:3px",
      "  classDef removed stroke:#cf222e,stroke-width:3px,stroke-dasharray:5",
      "```",
    ].join("\n"),
  };
}
