/**
 * Sends each message from the panel to the code that handles it (#725). `WebviewHandlers` has
 * one entry per message type in `WebviewMessage`, and the switch below has one case per type
 * with a `never` check at the end: a type added to the list without a handler, or without a
 * case, fails `npm run typecheck` instead of being dropped when the panel sends it.
 *
 * A message is data from another process, so each case checks the fields it needs before it
 * calls the handler. A message that fails its check, or has an unknown type, does nothing.
 * Nothing here needs VS Code, so it is unit tested.
 */
import { panelSizeIn } from "../shared/panelSize.js";
import type { WebviewMessage } from "../shared/webviewMessages.js";

type MessageOf<T extends WebviewMessage["type"]> = Extract<WebviewMessage, { type: T }>;

/** One handler per message type; each gets the message with the fields checked below. */
export type WebviewHandlers = { [T in WebviewMessage["type"]]: (message: MessageOf<T>) => void };

/** The compiler stops here if a message type has no case: `type` must have no values left. */
function noCaseFor(type: never): void {
  void type;
}

export function routeWebviewMessage(raw: unknown, handlers: WebviewHandlers): void {
  if (typeof raw !== "object" || raw === null) return;
  // Not yet known to be one of the types: an unknown one reaches no case and does nothing.
  const message = raw as Record<string, unknown>;
  const type = message.type as WebviewMessage["type"];
  switch (type) {
    case "webviewReady":
      handlers.webviewReady({ type });
      return;
    case "selectTarget":
      if (typeof message.target === "string" || message.target === null) handlers.selectTarget({ type, target: message.target });
      return;
    case "chooseProfile":
      handlers.chooseProfile({ type, ...(typeof message.profile === "string" ? { profile: message.profile } : {}) });
      return;
    case "openSignInTerminal":
      if (typeof message.target === "string") handlers.openSignInTerminal({ type, target: message.target });
      return;
    case "checkTargetAgain":
      if (typeof message.target === "string") handlers.checkTargetAgain({ type, target: message.target });
      return;
    case "openSignInGuide":
      handlers.openSignInGuide({ type });
      return;
    case "openFile":
      if (typeof message.path === "string") {
        handlers.openFile({
          type,
          path: message.path,
          line: typeof message.line === "number" ? message.line : undefined,
          column: typeof message.column === "number" ? message.column : undefined,
          // Checked where it is used: the telemetry code takes any value and keeps only known kinds.
          resourceType: message.resourceType as string | undefined,
        });
      }
      return;
    case "copyReviewReport":
      if (typeof message.jobKey === "string" || message.jobKey === undefined) handlers.copyReviewReport({ type, jobKey: message.jobKey });
      return;
    case "copyReviewSummary":
      if (typeof message.markdown === "string") handlers.copyReviewSummary({ type, markdown: message.markdown });
      return;
    case "copyBundleSummary":
      handlers.copyBundleSummary({ type });
      return;
    case "contextMenuSelection":
      if (typeof message.text === "string") handlers.contextMenuSelection({ type, text: message.text });
      return;
    case "closeThanks":
      handlers.closeThanks({ type });
      return;
    case "panelSize": {
      const size = panelSizeIn(message.size);
      if (size) handlers.panelSize({ type, size });
      return;
    }
    case "telemetry":
      // The telemetry code checks the event and properties against its own list.
      handlers.telemetry({ type, event: message.event as string, properties: message.properties as Record<string, unknown> | undefined });
      return;
    default:
      noCaseFor(type);
  }
}
