import { describe, expect, it } from "@jest/globals";
import { routeWebviewMessage, type WebviewHandlers } from "../../../extension/webviewMessageRouter.js";

/** Handlers that record each call as [type, message]. */
function recorder(): { calls: Array<[string, unknown]>; handlers: WebviewHandlers } {
  const calls: Array<[string, unknown]> = [];
  const on =
    (type: string) =>
    (message: unknown): void => {
      calls.push([type, message]);
    };
  const handlers: WebviewHandlers = {
    webviewReady: on("webviewReady"),
    selectTarget: on("selectTarget"),
    chooseProfile: on("chooseProfile"),
    openSignInTerminal: on("openSignInTerminal"),
    checkTargetAgain: on("checkTargetAgain"),
    openSignInGuide: on("openSignInGuide"),
    openFile: on("openFile"),
    copyReviewReport: on("copyReviewReport"),
    copyReviewSummary: on("copyReviewSummary"),
    copyBundleSummary: on("copyBundleSummary"),
    contextMenuSelection: on("contextMenuSelection"),
    closeThanks: on("closeThanks"),
    panelSize: on("panelSize"),
    telemetry: on("telemetry"),
  };
  return { calls, handlers };
}

describe("routeWebviewMessage", () => {
  it("sends each message type to its own handler", () => {
    const { calls, handlers } = recorder();
    routeWebviewMessage({ type: "webviewReady" }, handlers);
    routeWebviewMessage({ type: "selectTarget", target: "dev" }, handlers);
    routeWebviewMessage({ type: "selectTarget", target: null }, handlers);
    routeWebviewMessage({ type: "chooseProfile" }, handlers);
    routeWebviewMessage({ type: "openSignInTerminal", target: "dev" }, handlers);
    routeWebviewMessage({ type: "checkTargetAgain", target: "dev" }, handlers);
    routeWebviewMessage({ type: "openSignInGuide" }, handlers);
    routeWebviewMessage({ type: "openFile", path: "/b/a.py", line: 3, column: 2, resourceType: "job" }, handlers);
    routeWebviewMessage({ type: "copyReviewReport", jobKey: "j" }, handlers);
    routeWebviewMessage({ type: "copyReviewReport" }, handlers);
    routeWebviewMessage({ type: "copyReviewSummary", markdown: "# x" }, handlers);
    routeWebviewMessage({ type: "copyBundleSummary" }, handlers);
    routeWebviewMessage({ type: "contextMenuSelection", text: "abc" }, handlers);
    routeWebviewMessage({ type: "closeThanks" }, handlers);
    routeWebviewMessage({ type: "panelSize", size: { width: 480 } }, handlers);
    routeWebviewMessage({ type: "telemetry", event: "graph_mode_changed", properties: { mode: "a" } }, handlers);
    expect(calls.map(([type]) => type)).toEqual([
      "webviewReady",
      "selectTarget",
      "selectTarget",
      "chooseProfile",
      "openSignInTerminal",
      "checkTargetAgain",
      "openSignInGuide",
      "openFile",
      "copyReviewReport",
      "copyReviewReport",
      "copyReviewSummary",
      "copyBundleSummary",
      "contextMenuSelection",
      "closeThanks",
      "panelSize",
      "telemetry",
    ]);
    expect(calls[7]![1]).toEqual({ type: "openFile", path: "/b/a.py", line: 3, column: 2, resourceType: "job" });
  });

  it("chooseProfile carries a profile name only when it is text (#983)", () => {
    const { calls, handlers } = recorder();
    routeWebviewMessage({ type: "chooseProfile", profile: "dev" }, handlers);
    routeWebviewMessage({ type: "chooseProfile", profile: { name: "dev" } }, handlers);
    routeWebviewMessage({ type: "chooseProfile" }, handlers);
    expect(calls.map(([, message]) => message)).toEqual([
      { type: "chooseProfile", profile: "dev" },
      { type: "chooseProfile" },
      { type: "chooseProfile" },
    ]);
  });

  it("drops a message whose fields are the wrong kind", () => {
    const { calls, handlers } = recorder();
    routeWebviewMessage({ type: "selectTarget", target: 5 }, handlers);
    routeWebviewMessage({ type: "selectTarget" }, handlers);
    routeWebviewMessage({ type: "openSignInTerminal", target: 1 }, handlers);
    routeWebviewMessage({ type: "checkTargetAgain" }, handlers);
    routeWebviewMessage({ type: "openFile", path: 7 }, handlers);
    routeWebviewMessage({ type: "copyReviewReport", jobKey: 1 }, handlers);
    routeWebviewMessage({ type: "copyReviewSummary", markdown: {} }, handlers);
    routeWebviewMessage({ type: "contextMenuSelection", text: null }, handlers);
    routeWebviewMessage({ type: "panelSize", size: 480 }, handlers);
    expect(calls).toEqual([]);
  });

  it("keeps a number only where one is expected in an openFile message", () => {
    const { calls, handlers } = recorder();
    routeWebviewMessage({ type: "openFile", path: "/b/a.py", line: "3", column: null }, handlers);
    expect(calls[0]![1]).toMatchObject({ line: undefined, column: undefined });
  });

  it("ignores unknown types and things that are not messages", () => {
    const { calls, handlers } = recorder();
    for (const raw of [undefined, null, 5, "webviewReady", [], {}, { type: 1 }, { type: "made_up" }, { type: "toString" }]) {
      routeWebviewMessage(raw, handlers);
    }
    expect(calls).toEqual([]);
  });

  it("fails the build when a message type has no handler", () => {
    // Never called: the directive is the test. Without a `telemetry` handler this must not compile.
    const missingOne = (handlers: Omit<WebviewHandlers, "telemetry">): void =>
      // @ts-expect-error a handler is missing
      routeWebviewMessage({ type: "telemetry" }, handlers);
    expect(typeof missingOne).toBe("function");
  });
});
