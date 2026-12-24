import { describe, expect, test } from "@jest/globals";
import {
  changeMode,
  clearTask,
  leaveEmptyLists,
  openOverview,
  openPage,
  selectTask,
  startView,
  toggleList,
  type PanelView,
} from "../../../webview/lib/panelView.js";

const start = startView(null, null);
/** Deep inside a job, with everything open that can be. */
const busy: PanelView = {
  place: { group: "jobs", key: "nightly" },
  selectedTaskId: "nightly.load",
  focusRequest: { nodeId: "nightly.load", nonce: 1 },
  selectedBranchId: "dev",
  search: "load",
  mode: "issues",
  list: "issues",
};

describe("where the panel is and what is open in it (issue 392)", () => {
  test("opens on everything, on the Issues list, or on the Not checked list", () => {
    expect(start).toMatchObject({ place: undefined, mode: "all", list: null, search: "", selectedTaskId: null });
    expect(startView(7, null)).toMatchObject({ mode: "issues", list: "issues" });
    // What wasn't checked is not an issue, so the graph keeps showing everything (#979).
    expect(startView(7, "notChecked")).toMatchObject({ mode: "all", list: "notChecked" });
    // Without a request to open a list, a leftover name opens nothing.
    expect(startView(null, "notChecked")).toMatchObject({ mode: "all", list: null });
  });

  test("another page starts clean: no task, search, list or Issues mode from the last one", () => {
    expect(openPage(busy, { group: "pipelines", key: "orders" })).toMatchObject({
      place: { group: "pipelines", key: "orders" },
      selectedTaskId: null,
      selectedBranchId: null,
      search: "",
      mode: "all",
      list: null,
    });
    expect(openOverview(busy)).toMatchObject({
      place: { group: "overview" },
      selectedTaskId: null,
      focusRequest: null,
      search: "",
      mode: "all",
      list: null,
    });
  });

  test("picking a task closes the list over its details and keeps the rest", () => {
    expect(selectTask(busy, "nightly.report", 2)).toEqual({
      ...busy,
      selectedTaskId: "nightly.report",
      focusRequest: { nodeId: "nightly.report", nonce: 2 },
      list: null,
    });
    // The same task again asks to scroll again.
    expect(selectTask(busy, "nightly.load", 2).focusRequest).toEqual({ nodeId: "nightly.load", nonce: 2 });
    expect(clearTask(busy)).toEqual({ ...busy, selectedTaskId: null, focusRequest: null });
  });

  test("a task's problem picked on the overview opens the task's job", () => {
    const onOverview = { ...openOverview(busy), list: "issues" as const };
    expect(selectTask(onOverview, "nightly.load", 3, "nightly")).toMatchObject({
      place: { group: "jobs", key: "nightly" },
      selectedTaskId: "nightly.load",
      list: null,
    });
  });

  test("Issues opens its list; pressed again it closes and opens the list, and stays on Issues", () => {
    const issues = changeMode(start, "issues");
    expect(issues).toMatchObject({ mode: "issues", list: "issues" });
    const closed = changeMode(issues, "issues");
    expect(closed).toMatchObject({ mode: "issues", list: null });
    expect(changeMode(closed, "issues")).toMatchObject({ mode: "issues", list: "issues" });
    expect(changeMode(issues, "all")).toMatchObject({ mode: "all", list: null });
  });

  test("the Not checked button opens and closes its list, and takes the place of an open one", () => {
    const open = toggleList(busy, "notChecked");
    expect(open).toMatchObject({ mode: "issues", list: "notChecked" });
    expect(toggleList(open, "notChecked").list).toBeNull();
  });

  test("a list with nothing left in it is left, once", () => {
    const all = { issues: true, notChecked: true, ignored: true };
    const none = { issues: false, notChecked: false, ignored: false };
    expect(leaveEmptyLists(busy, all)).toEqual({ ...busy, mode: "all", list: null });
    // Not checked opened over Issues mode: each goes for its own reason.
    const over: PanelView = { ...busy, list: "notChecked" };
    expect(leaveEmptyLists(over, { ...none, issues: true })).toEqual({ ...over, mode: "all" });
    expect(leaveEmptyLists(over, { ...none, notChecked: true })).toEqual({ ...over, list: null });
    expect(leaveEmptyLists(over, all)).toEqual({ ...over, mode: "all", list: null });
    // Ignored closes for its own reason too (#760).
    const ignored: PanelView = { ...busy, list: "ignored" };
    expect(leaveEmptyLists(ignored, { ...none, ignored: true })).toEqual({ ...ignored, list: null });
    expect(leaveEmptyLists(ignored, { ...none, notChecked: true })).toBe(ignored);
    // The very same view when there is nothing to leave: it runs on every render, and a new one would never end.
    for (const [view, empty] of [
      [busy, { ...all, issues: false }],
      [over, { ...all, issues: false, notChecked: false }],
      [start, all],
      [leaveEmptyLists(over, all), all],
    ] as const) {
      expect(leaveEmptyLists(view, empty)).toBe(view);
    }
  });
});
