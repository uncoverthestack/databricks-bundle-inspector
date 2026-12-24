import { useMemo, useState } from "react";
import type { GraphSelection } from "../lib/jobSelection.js";
import {
  changeMode,
  clearTask,
  leaveEmptyLists,
  openOverview,
  openPage,
  selectTask,
  startView,
  toggleList,
  type GraphMode,
  type HeaderList,
  type PanelView,
} from "../lib/panelView.js";

/** The steps a user can take. They stay the same functions between renders: the graph hands some to every task box (issue 500). */
export interface PanelViewActions {
  openPage: (place: GraphSelection) => void;
  openOverview: () => void;
  selectTask: (nodeId: string, jobKey?: string) => void;
  clearTask: () => void;
  selectBranch: (id: string | null) => void;
  setSearch: (text: string) => void;
  changeMode: (mode: GraphMode) => void;
  toggleList: (list: HeaderList) => void;
  closeList: () => void;
  /** Adjusts while rendering, as React advises for state that follows other state: the panel never shows a frame of an empty list. */
  leaveEmptyLists: (view: PanelView, empty: { issues: boolean; notChecked: boolean }) => void;
}

/** Where the panel is, its Issues mode, open list and search, in one state (issue 392). */
export function usePanelView(
  focusIssuesNonce: number | null | undefined,
  focusList: "notChecked" | null | undefined,
): [PanelView, PanelViewActions] {
  const [view, setView] = useState(() => startView(focusIssuesNonce, focusList));
  const actions = useMemo<PanelViewActions>(
    () => ({
      openPage: (place) => setView((current) => openPage(current, place)),
      openOverview: () => setView(openOverview),
      selectTask: (nodeId, jobKey) => {
        const nonce = Date.now();
        setView((current) => selectTask(current, nodeId, nonce, jobKey));
      },
      clearTask: () => setView(clearTask),
      selectBranch: (selectedBranchId) => setView((current) => ({ ...current, selectedBranchId })),
      setSearch: (search) => setView((current) => ({ ...current, search })),
      changeMode: (mode) => setView((current) => changeMode(current, mode)),
      toggleList: (list) => setView((current) => toggleList(current, list)),
      closeList: () => setView((current) => ({ ...current, list: null })),
      leaveEmptyLists: (current, empty) => {
        const next = leaveEmptyLists(current, empty);
        if (next !== current) setView(next);
      },
    }),
    [],
  );
  return [view, actions];
}
