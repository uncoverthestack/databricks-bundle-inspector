import type { GraphSelection, PanelPlace } from "./jobSelection.js";

/** What the graph shows: everything, or only what has an issue. */
export type GraphMode = "all" | "issues";

/** The list open under the header, by the name its items have in `headerItems.ts`. */
export type HeaderList = "tasks" | "files" | "pipelines" | "variables" | "secrets" | "compute" | "issues" | "notChecked" | "ignored";

/**
 * Where the panel is and what is open in it. One value, so a step that changes several of
 * these can't leave one behind: opening another job also ends the search and closes the list.
 * Every function here returns a new view and keeps the rest as it was.
 */
export interface PanelView {
  /** The user's own pick; `undefined` until they pick something (see `resolveSelection`). */
  place: PanelPlace | undefined;
  selectedTaskId: string | null;
  /** The task to scroll to. The nonce makes picking the same task again scroll again. */
  focusRequest: { nodeId: string; nonce: number } | null;
  /** On a Lakebase project's branches page (issue 543). */
  selectedBranchId: string | null;
  search: string;
  mode: GraphMode;
  list: HeaderList | null;
}

/** A new panel. "Show issues" and "Not checked", from the status bar or the sidebar, open on their list. */
export function startView(focusIssuesNonce: number | null | undefined, focusList: "notChecked" | null | undefined): PanelView {
  const list = !focusIssuesNonce ? null : focusList === "notChecked" ? "notChecked" : "issues";
  return {
    place: undefined,
    selectedTaskId: null,
    focusRequest: null,
    selectedBranchId: null,
    search: "",
    mode: list === "issues" ? "issues" : "all",
    list,
  };
}

/** Another job, data flow or branches page. */
export function openPage(view: PanelView, place: GraphSelection): PanelView {
  return { ...view, place, selectedBranchId: null, selectedTaskId: null, search: "", list: null, mode: "all" };
}

export function openOverview(view: PanelView): PanelView {
  return { ...view, place: { group: "overview" }, selectedTaskId: null, focusRequest: null, search: "", list: null, mode: "all" };
}

/**
 * Selects a task and scrolls to it. The Issues list sits above the task details, so it closes.
 * `jobKey` opens the task's job first, for a problem picked on the overview.
 */
export function selectTask(view: PanelView, nodeId: string, nonce: number, jobKey?: string): PanelView {
  return {
    ...view,
    ...(jobKey ? { place: { group: "jobs", key: jobKey } } : {}),
    list: null,
    selectedTaskId: nodeId,
    focusRequest: { nodeId, nonce },
  };
}

export function clearTask(view: PanelView): PanelView {
  return { ...view, selectedTaskId: null, focusRequest: null };
}

/** All or Issues. Issues pressed again opens or closes its list, as the list's x does; the view stays on Issues. */
export function changeMode(view: PanelView, mode: GraphMode): PanelView {
  if (mode === "issues" && view.mode === "issues") return toggleList(view, "issues");
  return { ...view, mode, list: mode === "issues" ? "issues" : null };
}

export function toggleList(view: PanelView, list: HeaderList): PanelView {
  return { ...view, list: view.list === list ? null : list };
}

/** Which lists have nothing in them now. */
export interface EmptyLists {
  issues: boolean;
  notChecked: boolean;
  ignored: boolean;
}

/**
 * Leaves what has nothing left to show: Issues shows All once nothing in view has a problem
 * (issue 390), and the Not checked and Ignored lists close. The same view when there is nothing
 * to leave, so it can run on every render.
 */
export function leaveEmptyLists(view: PanelView, empty: EmptyLists): PanelView {
  let next = view;
  if (empty.issues && (next.mode === "issues" || next.list === "issues")) {
    next = { ...next, mode: "all", list: next.list === "issues" ? null : next.list };
  }
  if ((next.list === "notChecked" || next.list === "ignored") && empty[next.list]) next = { ...next, list: null };
  return next;
}
