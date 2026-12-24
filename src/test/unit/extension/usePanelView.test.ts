import { describe, expect, test } from "@jest/globals";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { usePanelView, type PanelViewActions } from "../../../webview/hooks/usePanelView.js";
import type { PanelView } from "../../../webview/lib/panelView.js";

/** Draws a component that uses the hook and takes one step on each draw. Returns the view and the actions of every draw. */
function draws(steps: ((actions: PanelViewActions, view: PanelView) => void)[], focus: [number | null, "notChecked" | null] = [null, null]) {
  const seen: { view: PanelView; actions: PanelViewActions }[] = [];
  function Panel() {
    const [view, actions] = usePanelView(...focus);
    seen.push({ view, actions });
    steps[seen.length - 1]?.(actions, view);
    return null;
  }
  renderToStaticMarkup(React.createElement(Panel));
  return seen;
}

describe("the panel's state in the screen (issue 392)", () => {
  test("every action changes the view the next draw gets", () => {
    const views = draws([
      (actions) => actions.openPage({ group: "jobs", key: "nightly" }),
      (actions) => actions.setSearch("load"),
      (actions) => actions.changeMode("issues"),
      (actions) => actions.selectTask("nightly.load"),
      (actions) => actions.toggleList("notChecked"),
      (actions) => actions.closeList(),
      (actions) => actions.clearTask(),
      (actions) => actions.selectBranch("dev"),
      (actions) => actions.openOverview(),
    ]).map(({ view }) => view);

    expect(views).toHaveLength(10);
    expect(views[1]!.place).toEqual({ group: "jobs", key: "nightly" });
    expect(views[2]!.search).toBe("load");
    expect(views[3]).toMatchObject({ mode: "issues", list: "issues" });
    expect(views[4]).toMatchObject({ selectedTaskId: "nightly.load", list: null, focusRequest: { nodeId: "nightly.load" } });
    expect(views[5]!.list).toBe("notChecked");
    expect(views[6]!.list).toBeNull();
    expect(views[7]!.selectedTaskId).toBeNull();
    expect(views[8]!.selectedBranchId).toBe("dev");
    expect(views[9]).toMatchObject({ place: { group: "overview" }, search: "", mode: "all" });
  });

  test("a task's problem opens its job, and several steps in one go all count", () => {
    const views = draws([
      (actions) => {
        actions.setSearch("load");
        actions.selectTask("nightly.load", "nightly");
        actions.closeList();
      },
    ]).map(({ view }) => view);
    expect(views).toHaveLength(2);
    expect(views[1]).toMatchObject({ place: { group: "jobs", key: "nightly" }, search: "load", selectedTaskId: "nightly.load", list: null });
  });

  test("an empty list is left while drawing, and then the drawing stops", () => {
    const leave = (actions: PanelViewActions, view: PanelView) => actions.leaveEmptyLists(view, { issues: true, notChecked: true, ignored: true });
    const issues = draws([leave, leave, leave], [1, null]).map(({ view }) => view);
    expect(issues.map(({ mode, list }) => [mode, list])).toEqual([["issues", "issues"], ["all", null]]);
    const notChecked = draws([leave, leave, leave], [1, "notChecked"]).map(({ view }) => view);
    expect(notChecked.map(({ mode, list }) => [mode, list])).toEqual([["all", "notChecked"], ["all", null]]);
  });

  test("the actions stay the same between draws, so no task box is drawn again for them (issue 500)", () => {
    const seen = draws([(actions) => actions.setSearch("a"), (actions) => actions.setSearch("b")]);
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map(({ actions }) => actions)).size).toBe(1);
  });
});
