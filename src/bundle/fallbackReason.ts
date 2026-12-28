/** Why a real target fell back, as a fixed word telemetry can count. Never the message. */
export type FallbackCode =
  | "timeout"
  | "not_logged_in"
  | "no_profile"
  | "several_profiles"
  | "other_workspace"
  | "invalid_host"
  | "no_such_target"
  | "login_unreachable"
  | "login_expired"
  | "login_other"
  | "login_rejected"
  | "other";

/**
 * The reasons signing in can fix, so the graph offers the sign-in terminal for them. A refused
 * sign-in is one: `databricks auth login --profile <name>` replaces the profile's old
 * credentials with a browser sign-in (Databricks CLI v0.291.0 and later, cmd/auth/login.go).
 */
export const SIGN_IN_CODES: ReadonlySet<FallbackCode> = new Set(["not_logged_in", "login_expired", "no_profile", "login_rejected"]);

/** What a failed real-target check left for the graph's note. */
export interface TargetFallback {
  /** The CLI's whole message, shown on hover and read for the profile choice. */
  message: string;
  /** A short reason for the note, such as "you're not signed in to Databricks". */
  reason: string;
  code: FallbackCode;
}

/** The longest CLI line the note shows when no shorter reason is known. */
const MAX_REASON_LENGTH = 100;

/**
 * Why a real target fell back to the structural preview, from its failed check. Known CLI
 * errors get a short plain reason; anything else shows the CLI's first line, cut short.
 */
export function targetFallback(error: { error: string; errorCode?: string; details?: string }): TargetFallback {
  // A timeout's details are Node's "Command failed: ..." text, which says nothing useful.
  const message = error.errorCode === "VALIDATION_TIMEOUT" ? error.error : error.details ?? error.error;
  return { message, ...shortReason(error.errorCode, message) };
}

type Reason = Pick<TargetFallback, "reason" | "code">;

function shortReason(errorCode: string | undefined, message: string): Reason {
  if (errorCode === "VALIDATION_TIMEOUT") {
    const seconds = /after (\d+) seconds/.exec(message)?.[1];
    const reason = seconds ? `the workspace didn't answer within ${seconds} seconds` : "the workspace didn't answer";
    return { reason, code: "timeout" };
  }
  if (errorCode === "AUTH_NOT_CONFIGURED") return { reason: "you're not signed in to Databricks", code: "not_logged_in" };
  const missingProfile = /has no (\S+) profile configured/.exec(message);
  if (missingProfile) return { reason: `there's no sign-in profile named "${missingProfile[1]}"`, code: "no_profile" };
  if (/multiple profiles matched/.test(message)) {
    return { reason: "several sign-in profiles match this workspace", code: "several_profiles" };
  }
  const host = invalidBundleHost(message);
  if (host) return host;
  if (/host in the profile .* match the host configured in the bundle/.test(message)) {
    return { reason: "the sign-in profile is for a different workspace", code: "other_workspace" };
  }
  if (/: no such target\b/.test(message)) return { reason: "the bundle has no such target", code: "no_such_target" };
  // The workspace turned the CLI's saved sign-in down, such as a revoked or expired token:
  // "Error: Invalid access token. [ReqId: ...] (403 403)" (CLI v0.299.0 and v1.28.0). The
  // CLI's own tests call this rejected credentials, with a 401 or a 403. Worded without
  // "token": the inspector only passes on what the CLI said.
  if (/\bInvalid access token\b/.test(message)) {
    return { reason: "the workspace didn't accept the Databricks CLI's sign-in", code: "login_rejected" };
  }
  const login = loginReason(message);
  if (login) return login;
  const line = firstLine(message);
  const reason = line.length > MAX_REASON_LENGTH ? `${line.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…` : line;
  return { reason, code: "other" };
}

/**
 * The bundle's `workspace.host` isn't a web address (#770), such as `host: not a url` or
 * `host: ${var.h}`: the CLI doesn't fill in variables in sign-in fields. Checked with
 * `bundle validate -t` on Databricks CLI v1.30.0, 2026-12-03:
 *
 * - without a profile: `failed during request visitor: parse "https://not a url": invalid
 *   character " " in host name`;
 * - with one: `the host in the profile (https://...) doesn’t match the host configured in
 *   the bundle (not a url)`, which is about the bundle's host, not the profile.
 */
function invalidBundleHost(message: string): Reason | undefined {
  const host =
    /match the host configured in the bundle \((.*)\)\s*$/m.exec(message)?.[1] ??
    /\bparse "https?:\/\/([^"]*)": invalid\b/.exec(message)?.[1];
  if (host === undefined || isWebAddress(host)) return undefined;
  return host.includes("${")
    ? { reason: "the bundle's workspace host is set with a variable, which the Databricks CLI doesn't fill in there", code: "invalid_host" }
    : { reason: "the bundle's workspace host isn't a valid web address", code: "invalid_host" };
}

/** A host name of letters, digits, dots and hyphens, or an IPv6 address: `{` and `$` parse as a URL's host but aren't one. */
function isWebAddress(host: string): boolean {
  try {
    const { hostname } = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `https://${host}`);
    return /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/i.test(hostname);
  } catch {
    return false;
  }
}

/**
 * A saved Databricks login the CLI couldn't use, as the Go SDK words it (checked in
 * databricks-sdk-go 0.128.0 and 0.188.0, used by CLI 0.299.0 and 1.21.0):
 *
 * - `error getting token: ...` wraps every OAuth login failure.
 * - `token refresh: Post "https://.../oidc/v1/token": ...` means the login had expired
 *   and the request to renew it got no answer: no network, a VPN, a proxy or a firewall.
 * - `token refresh: Post "https://.../oidc/v1/token": http 400: {"error":"invalid_grant",
 *   "error_description":"Refresh token is invalid"}` means Databricks answered and turned
 *   the renewal down: the sign-in has expired (CLI 0.299.2 to 1.33.0). Any other refusal
 *   reads "... (error code: invalid_grant)".
 * - `no cached credentials` (CLI 1.x) and `cache: token not found` (CLI 0.299.0): no
 *   saved sign-in for that workspace at all.
 * - `stored credentials from older CLI versions are no longer used` (CLI 1.22.0 and
 *   later, libs/auth/storage/not_found_hint.go): the same, said when the keychain has
 *   no sign-in but an older CLI's sign-in file is still on disk, such as after
 *   `databricks auth logout`.
 */
function loginReason(message: string): Reason | undefined {
  if (!/error getting token:/.test(message)) return undefined;
  // First: an expired sign-in's message starts like a renewal that got no answer (#1315).
  if (/Refresh token is invalid|invalid_grant|cached token has no refresh token/.test(message)) {
    return { reason: "your Databricks sign-in has expired", code: "login_expired" };
  }
  if (/token refresh: Post "/.test(message)) {
    return {
      reason: "your Databricks sign-in needed renewing, but Databricks couldn't be reached (check your network, VPN or proxy)",
      code: "login_unreachable",
    };
  }
  if (/no cached credentials|cache: token not found|stored credentials from older CLI versions are no longer used/.test(message)) {
    return { reason: "you're not signed in to this workspace", code: "not_logged_in" };
  }
  return { reason: "your Databricks sign-in couldn't be used", code: "login_other" };
}

/**
 * The first line of a CLI message, without its "Error: " or "error: " prefix (the CLI's
 * own, or the severity the inspector puts in front).
 */
export function firstLine(message: string): string {
  const line = message.split("\n").find((part) => part.trim()) ?? "";
  return line.trim().replace(/^error:\s*/i, "");
}
