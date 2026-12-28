/**
 * The messages between the extension and the webview (#699). Both import these types, so a
 * field renamed on one side fails the build on the other. They describe what the code sends;
 * each side still checks what arrives, since a message is data from another process.
 *
 * Both ship in the same VSIX, so the two sides always share one version of this file: fields
 * can be added, renamed or removed without versioning.
 */
import type { BundleGraph, ParsedBundleConfig } from "../bundle/graph/bundleGraph.js";
import type { InspectorIssue } from "../bundle/issues.js";
import type { OutsideReportVariable } from "../bundle/reportVariableSources.js";
import type { GraphResource } from "../bundle/resourceFiles.js";
import type { ValidationIssue } from "../bundle/validateBundle.js";
import type { ProfileSource } from "../databricksCli/signIn.js";
import type { OutOfDateReason } from "./outOfDate.js";
import type { PanelSizeMessage } from "./panelSize.js";

/**
 * Where a sign-in for a target stands, as the graph's banner shows it. One state at a time:
 * `needed` (the target fell back for want of a sign-in), `terminal` (the command is typed,
 * waiting for Enter), `updated` (the CLI saved the profile; nothing checks by itself),
 * `checking` (the user asked to check the target again).
 */
export type SignInStage = "needed" | "terminal" | "updated" | "checking";

/** The graph's sign-in banner (see extension/signInFlow.ts). */
export interface SignInBanner {
  target: string;
  stage: SignInStage;
  /** Why the terminal isn't offered, when signing in here would be unsafe or can't work. */
  blockedReason?: string;
  /** Before the click: the name the sign-in will use, and where it comes from. */
  signsInAs?: { profile: string; source: ProfileSource };
}

/**
 * What the panel shows after an inspection. The extension also keeps the last one it sent:
 * a panel that opens later gets it, and the review report is built from it.
 */
export interface BundleData {
  parsedBundle: ParsedBundleConfig;
  bundleRoot: string;
  /** The bundle file as the settings card names it: its path from the open folder, such as `teams/sales/databricks.yml` (#1254). */
  bundleFileLabel: string;
  /** The structural preview's bundle, for the review report only. */
  writtenBundle: ParsedBundleConfig | undefined;
  /** The CLI's version output, for the review report only. */
  cliVersion: string | undefined;
  /** Variables set outside the bundle files, for the review report only. */
  outsideVariables: OutsideReportVariable[] | undefined;
  resolutionBundle: ParsedBundleConfig;
  graph: BundleGraph;
  validationIssues: ValidationIssue[];
  inspectorIssues: InspectorIssue[];
  /** What `# dabi-ignore` comments hide (#760): in no count, but listed on request. */
  ignoredIssues?: InspectorIssue[];
  targetOptions: string[];
  inspectedTarget: string | undefined;
  inspectedTargetMode: "probe" | "target" | undefined;
  requestedTarget: string | null;
  targetFallbackMessage: string | null;
  targetFallbackReason: string | null;
  signIn: SignInBanner | null;
  /** Several profiles match the target's workspace: the graph offers a choice. */
  profileChoice: { host: string; names: string[] } | null;
  /** Set once a newer check of this bundle gave nothing to draw. */
  outOfDate?: OutOfDateReason;
  /** Set when the panel should open on Issues; a new value each time. */
  focusIssuesNonce: number | null;
  /** With `focusIssuesNonce`: open the Not checked list in place of Issues (#979). */
  focusList?: "notChecked" | null;
  /** A refresh that keeps the panel's view. */
  preserveView: boolean;
  /** The job or pipeline to open on; the nonce makes asking again for the same one count. */
  initialResource: (GraphResource & { nonce: number }) | null;
}

/** Extension to webview. */
export type ExtensionMessage =
  | ({ type: "bundleData" } & BundleData)
  | { type: "signIn"; signIn: SignInBanner | null }
  | { type: "outOfDate"; outOfDate: OutOfDateReason }
  | { type: "focusIssues"; focusList?: "notChecked" }
  /** Show the year-end thank-you card (#1132). Sent only while there is one to show. */
  | { type: "showThanks" }
  | PanelSizeMessage;

/** Webview to extension. */
export type WebviewMessage =
  | { type: "webviewReady" }
  | { type: "selectTarget"; target: string | null }
  /** With `profile`: one of the names the banner offered, used without opening the picker. */
  | { type: "chooseProfile"; profile?: string | undefined }
  | { type: "openSignInTerminal"; target: string }
  | { type: "checkTargetAgain"; target: string }
  | { type: "openSignInGuide" }
  | { type: "openFile"; path: string; line: number | undefined; column: number | undefined; resourceType: string | undefined }
  | { type: "copyReviewReport"; jobKey?: string | undefined }
  | { type: "copyReviewSummary"; markdown: string }
  /** The bundle overview's short summary, built by the extension: it knows which values come from outside the repository. */
  | { type: "copyBundleSummary" }
  | { type: "contextMenuSelection"; text: string }
  | { type: "closeThanks" }
  | PanelSizeMessage
  | { type: "telemetry"; event: string; properties?: Record<string, unknown> | undefined };

/**
 * A message from the webview of the given type, with its fields still unchecked: the caller
 * checks each before use. Only the type is checked here, so a misspelt type fails the build.
 */
export function isWebviewMessage<T extends WebviewMessage["type"]>(
  message: unknown,
  type: T,
): message is { type: T } & Partial<Record<Exclude<keyof Extract<WebviewMessage, { type: T }>, "type">, unknown>> {
  return typeof message === "object" && message !== null && (message as { type?: unknown }).type === type;
}
