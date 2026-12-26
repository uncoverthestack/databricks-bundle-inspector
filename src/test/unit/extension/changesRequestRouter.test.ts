import { describe, expect, test } from "@jest/globals";
import { routeChangesRequest, type ChangesHandlers } from "../../../extension/changesRequestRouter.js";
import type { ChangesRequest } from "../../../shared/changesMessages.js";

function route(raw: unknown): ChangesRequest[] {
  const got: ChangesRequest[] = [];
  const take = (request: ChangesRequest) => void got.push(request);
  const handlers: ChangesHandlers = {
    webviewReady: take, selectTarget: take, compareWith: take, showAhead: take, switchBranch: take, compareAgain: take, openFile: take, openLocation: take, openDiff: take, copyChanges: take, copyReport: take, contextMenuSelection: take, panelSize: take,
  };
  routeChangesRequest(raw, handlers);
  return got;
}
const location = { version: "old", file: "a.yml", line: 1, column: 1 } as const;

describe("a request from the Bundle Changes tab", () => {
  test.each<ChangesRequest>([
    { type: "webviewReady" },
    { type: "selectTarget", target: "dev" },
    { type: "selectTarget", target: null },
    { type: "compareWith", choice: "lastCommit" },
    { type: "compareWith", choice: "branch" },
    { type: "compareWith", choice: "branch", branch: "develop" },
    { type: "showAhead", ahead: true },
    { type: "showAhead", ahead: false },
    { type: "switchBranch" },
    { type: "compareAgain" },
    { type: "openFile", path: "/b/a.py", line: 3, column: undefined },
    { type: "openLocation", location },
    { type: "openDiff", file: "a.yml" },
    { type: "copyChanges", markdown: "# x" },
    { type: "copyReport" },
    { type: "contextMenuSelection", text: "abc" },
    { type: "panelSize", size: { width: 480 } },
    { type: "panelSize", size: {} },
  ])("$type reaches its handler as it was sent", (request) => {
    expect(route(request)).toEqual([request]);
  });

  test("fields nobody asked for are left behind", () => {
    // The branch is picked in VS Code's own list, never named by the tab.
    expect(route({ type: "switchBranch", branch: "feature" })).toEqual([{ type: "switchBranch" }]);
    expect(route({ type: "openLocation", location: { ...location, commit: "x" }, more: 1 })).toEqual([{ type: "openLocation", location }]);
  });

  test.each([
    null, "compareAgain", {}, { type: "deleteFile" }, { type: "chooseProfile" }, { type: "telemetry", event: "x" },
    { type: "selectTarget" }, { type: "compareWith", choice: "tag" }, { type: "showAhead" }, { type: "showAhead", ahead: "feature" }, { type: "openFile" }, { type: "openDiff", file: 3 }, { type: "copyChanges" }, { type: "contextMenuSelection" }, { type: "panelSize" }, { type: "panelSize", size: 480 },
    { type: "openLocation" }, { type: "openLocation", location: null }, { type: "openLocation", location: { ...location, version: "newest" } },
    { type: "openLocation", location: { ...location, line: 0 } }, { type: "openLocation", location: { ...location, column: 1.5 } },
  ])("%j does nothing", (raw) => {
    expect(route(raw)).toEqual([]);
  });
});
