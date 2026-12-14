/** One job's tasks, one pipeline's data flow, or one Lakebase project's branches (issue 543). */
export interface GraphSelection {
  group: "jobs" | "pipelines" | "postgres_projects";
  key: string;
}

const GROUPS: ReadonlyArray<GraphSelection["group"]> = ["jobs", "pipelines", "postgres_projects"];

/** Where the panel is: the bundle overview, or inside one job or pipeline. */
export type PanelPlace = GraphSelection | { group: "overview" };

/**
 * The panel starts fresh, on the overview, whenever this changes: another bundle, "show
 * issues", or a resource opened from the editor. A refresh of the same bundle keeps it, so
 * the open page stays. The bundle is part of it because two bundles can share a job key
 * (issue 891).
 */
export function panelResetKey(
  bundleRoot: string | undefined,
  focusIssuesNonce: number | null | undefined,
  resourceNonce: number | undefined,
): string {
  return JSON.stringify([bundleRoot ?? "", focusIssuesNonce ?? "inspector", resourceNonce ?? ""]);
}

/**
 * The resource the extension asked the panel to open, while the panel still shows the bundle
 * it was asked for. It is kept across refreshes and target switches, but another bundle with
 * the same key must not open on it (issue 894).
 */
export function resourceForBundle<T extends { bundleRoot: string | undefined }>(
  resource: T | null | undefined,
  bundleRoot: string | undefined,
): T | undefined {
  return resource && resource.bundleRoot === bundleRoot ? resource : undefined;
}

/**
 * The resource to remember after bundle data arrives. A new one replaces it, tagged with its
 * bundle. Otherwise it is kept while the same bundle is shown, so a refresh or a target switch
 * stays on it, and dropped when another bundle opens, so coming back to its bundle opens the
 * overview, not a job asked for before (issue 894).
 */
export function nextInitialResource<T extends object>(
  previous: (T & { bundleRoot: string | undefined }) | null | undefined,
  asked: T | undefined,
  bundleRoot: string | undefined,
): (T & { bundleRoot: string | undefined }) | undefined {
  if (asked) return { ...asked, bundleRoot };
  return previous && previous.bundleRoot === bundleRoot ? previous : undefined;
}

/** The picker's value for the bundle overview. */
export const OVERVIEW_VALUE = "overview";

/**
 * The job or pipeline the panel is inside, or `undefined` for the bundle overview.
 * The user's pick comes first, else what the extension asked for (the resource under
 * the cursor), each only while the bundle still has it. Otherwise the panel shows the
 * overview: every bundle opens there.
 */
export function resolveSelection(
  jobKeys: string[],
  pipelineKeys: string[],
  userSelection?: PanelPlace,
  initialSelection?: GraphSelection,
  projectKeys: string[] = [],
): GraphSelection | undefined {
  const keysOf = { jobs: jobKeys, pipelines: pipelineKeys, postgres_projects: projectKeys };
  const exists = (selection?: PanelPlace): selection is GraphSelection =>
    selection !== undefined && selection.group !== "overview" && keysOf[selection.group].includes(selection.key);
  if (userSelection?.group === "overview") return undefined;
  if (exists(userSelection)) return userSelection;
  if (exists(initialSelection)) return initialSelection;
  return undefined;
}

/** A picker option's value. The group comes first, so a key with a `:` in it still reads back. */
export function selectionValue(selection: GraphSelection): string {
  return `${selection.group}:${selection.key}`;
}

export function parseSelectionValue(value: string): GraphSelection | undefined {
  const at = value.indexOf(":");
  const group = value.slice(0, at);
  if (at < 0 || !GROUPS.includes(group as GraphSelection["group"])) return undefined;
  return { group: group as GraphSelection["group"], key: value.slice(at + 1) };
}
