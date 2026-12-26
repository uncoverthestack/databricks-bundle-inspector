import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { KeepPanelSize, keptPanelSize, showPanelSize, tryPanelSize } from "../../../webview/lib/panelSize.js";

/** An element with only the inline CSS variables that the size is made of. */
function element() {
  const variables: Record<string, string> = {};
  const style = { setProperty: (name: string, value: string) => void (variables[name] = value), removeProperty: (name: string) => void delete variables[name] };
  return { variables, style } as unknown as HTMLElement & { variables: Record<string, string> };
}

/** What the CSS does with it, and the dragging itself, are in the `bundleChanges` e2e suite. */
describe("the side panel's size in a tab (#1271)", () => {
  const page = element();
  const before = globalThis.document;
  beforeEach(() => {
    globalThis.document = { documentElement: page } as unknown as Document;
  });
  afterEach(() => {
    showPanelSize({});
    globalThis.document = before;
  });

  test("a size is for every panel, and without one the normal size is back", () => {
    showPanelSize({ width: 480, height: 300 });
    expect([page.variables, keptPanelSize()]).toEqual([{ "--side-panel-width": "480px", "--side-panel-height": "300px" }, { width: 480, height: 300 }]);
    showPanelSize({ height: 300 });
    expect(page.variables).toEqual({ "--side-panel-height": "300px" });
    showPanelSize({});
    expect([page.variables, keptPanelSize()]).toEqual([{}, {}]);
  });

  test("while its edge is dragged, the size is that panel's own and isn't kept", () => {
    showPanelSize({ width: 480 });
    const panel = element();
    tryPanelSize(panel, "width", 512);
    expect([panel.variables, page.variables, keptPanelSize()]).toEqual([{ "--side-panel-width": "512px" }, { "--side-panel-width": "480px" }, { width: 480 }]);
    tryPanelSize(panel, "width", undefined);
    expect(panel.variables).toEqual({});
  });

  test("a panel with nobody to keep its size can still be dragged", () => {
    const { _currentValue: keep } = KeepPanelSize as unknown as { _currentValue: (size: object) => void };
    expect(keep({ width: 480 })).toBeUndefined();
  });
});
