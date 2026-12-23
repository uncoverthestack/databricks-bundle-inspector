/** Injected by VS Code into webview scripts (https://code.visualstudio.com/api/extension-guides/webview). */
declare function acquireVsCodeApi(): {
  /** Checked against the messages the extension handles: the inspector's (shared/webviewMessages.ts) or the Bundle Changes tab's. */
  postMessage(message: import("../shared/webviewMessages").WebviewMessage | import("../shared/changesMessages").ChangesRequest): void;
  getState(): unknown;
  setState(state: unknown): void;
};
