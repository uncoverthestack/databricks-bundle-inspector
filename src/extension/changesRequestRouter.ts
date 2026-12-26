/**
 * Sends each request from the Bundle Changes tab to the code that handles it, as
 * `webviewMessageRouter.ts` does for the inspector's: a type without a handler or a case fails the
 * type check, and a message that isn't what it should be does nothing.
 */
import type { DiffLocation } from "../bundle/diff/bundleDiff.js";
import type { ChangesRequest, CompareChoice } from "../shared/changesMessages.js";
import { panelSizeIn } from "../shared/panelSize.js";

type RequestOf<T extends ChangesRequest["type"]> = Extract<ChangesRequest, { type: T }>;
export type ChangesHandlers = { [T in ChangesRequest["type"]]: (request: RequestOf<T>) => void };

const CHOICES: readonly unknown[] = ["start", "branch", "lastCommit"] satisfies CompareChoice[];
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

function locationIn(value: unknown): DiffLocation | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { version, file, line, column } = value as Record<string, unknown>;
  return (version === "old" || version === "new") && typeof file === "string" && isCount(line) && isCount(column) ? { version, file, line, column } : undefined;
}

/** The compiler stops here if a type has no case. */
function noCaseFor(type: never): void {
  void type;
}

export function routeChangesRequest(raw: unknown, handlers: ChangesHandlers): void {
  if (typeof raw !== "object" || raw === null) return;
  const request = raw as Record<string, unknown>;
  const type = request.type as ChangesRequest["type"];
  switch (type) {
    case "webviewReady":
      return handlers.webviewReady({ type });
    case "selectTarget":
      if (typeof request.target === "string" || request.target === null) handlers.selectTarget({ type, target: request.target });
      return;
    case "compareWith":
      if (CHOICES.includes(request.choice)) {
        handlers.compareWith({ type, choice: request.choice as CompareChoice, ...(typeof request.branch === "string" ? { branch: request.branch } : {}) });
      }
      return;
    case "showAhead":
      if (typeof request.ahead === "boolean") handlers.showAhead({ type, ahead: request.ahead });
      return;
    case "switchBranch":
      return handlers.switchBranch({ type });
    case "compareAgain":
      return handlers.compareAgain({ type });
    case "openFile":
      if (typeof request.path === "string") {
        handlers.openFile({
          type,
          path: request.path,
          line: typeof request.line === "number" ? request.line : undefined,
          column: typeof request.column === "number" ? request.column : undefined,
        });
      }
      return;
    case "openLocation": {
      const location = locationIn(request.location);
      if (location) handlers.openLocation({ type, location });
      return;
    }
    case "openDiff":
      if (typeof request.file === "string") handlers.openDiff({ type, file: request.file });
      return;
    case "copyChanges":
      if (typeof request.markdown === "string") handlers.copyChanges({ type, markdown: request.markdown });
      return;
    case "copyReport":
      return handlers.copyReport({ type });
    case "contextMenuSelection":
      if (typeof request.text === "string") handlers.contextMenuSelection({ type, text: request.text });
      return;
    case "panelSize": {
      const size = panelSizeIn(request.size);
      if (size) handlers.panelSize({ type, size });
      return;
    }
    default:
      noCaseFor(type);
  }
}
