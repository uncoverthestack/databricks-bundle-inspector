import { createContext } from "react";
import type { PanelSize } from "../../shared/panelSize.js";

/** Gets the size the user picked, to keep it for the next time (issue 1271). Bootstrap provides it. */
export const KeepPanelSize = createContext<(size: PanelSize) => void>(() => undefined);

/** The side panel's size in this tab, once the user picked one. */
let kept: PanelSize = {};
export const keptPanelSize = (): PanelSize => kept;

/** `panel-beside` and `panel-under` in index.css read these, and keep the panel within what fits the tab. */
const VARIABLE = { width: "--side-panel-width", height: "--side-panel-height" } as const;

/** On one panel only, for as long as its edge is dragged. Without a size, the kept one applies again. */
export function tryPanelSize(panel: HTMLElement, side: keyof PanelSize, size: number | undefined): void {
  if (size === undefined) panel.style.removeProperty(VARIABLE[side]);
  else panel.style.setProperty(VARIABLE[side], `${size}px`);
}

/** On every side panel of the tab, also the ones that open later. */
export function showPanelSize(size: PanelSize): void {
  kept = size;
  for (const side of ["width", "height"] as const) tryPanelSize(document.documentElement, side, size[side]);
}
