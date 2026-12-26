/**
 * How big the user made the side panel (#1271), in pixels: its width beside the drawing, and its
 * height where a narrow tab puts it under the drawing. One size for every side panel of both tabs.
 * Without a value, each panel has its own normal size.
 */
export interface PanelSize {
  width?: number;
  height?: number;
}

/** In both directions: a tab says that its edge was moved, and is told the size kept or moved in the other tab. */
export interface PanelSizeMessage {
  type: "panelSize";
  size: PanelSize;
}

/** Where VS Code's global state keeps it, for every folder. */
export const PANEL_SIZE_KEY = "sidePanel.size";

const isSize = (value: unknown): value is number => typeof value === "number" && value >= 1 && value <= 10_000;

/** The sizes in a value from another process or an older version, or undefined when it can't be one. */
export function panelSizeIn(value: unknown): PanelSize | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { width, height } = value as Record<string, unknown>;
  return { ...(isSize(width) ? { width: Math.round(width) } : {}), ...(isSize(height) ? { height: Math.round(height) } : {}) };
}
