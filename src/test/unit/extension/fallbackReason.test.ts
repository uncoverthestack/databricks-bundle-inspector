import { describe, expect, test } from "@jest/globals";
import { firstLine, SIGN_IN_CODES, targetFallback, type FallbackCode } from "../../../bundle/fallbackReason.js";
import { validateProperties } from "../../../telemetry/schema.js";

// The messages are the Databricks CLI's (1.21.0), as validateBundle passes them on.
describe("targetFallback: the short reason in the graph's note", () => {
  test.each([
    [
      "no login",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "AUTH_NOT_CONFIGURED",
        details:
          "error: failed during request visitor: default auth: cannot configure default credentials, please check https://docs.databricks.com/en/dev-tools/auth.html#databricks-client-unified-authentication to configure credentials for your preferred authentication method. Config: config_file=/dev/null. Env: DATABRICKS_CONFIG_FILE",
      },
      "you're not signed in to Databricks",
    ],
    [
      "a profile that doesn't exist",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details:
          "error: cannot resolve bundle auth configuration: resolve: /home/me/.databrickscfg has no NO_SUCH_PROFILE_E2E profile configured. Config: profile=NO_SUCH_PROFILE_E2E",
      },
      'there\'s no sign-in profile named "NO_SUCH_PROFILE_E2E"',
    ],
    [
      "several matching profiles",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details:
          "error: cannot resolve bundle auth configuration: resolve: https://ambiguous.example.invalid: multiple profiles matched: first-one, second one: please set DATABRICKS_CONFIG_PROFILE or provide --profile flag to specify one.",
      },
      "several sign-in profiles match this workspace",
    ],
    [
      "a profile for another workspace",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details:
          "error: cannot resolve bundle auth configuration: the host in the profile (https://b.example.invalid) doesn’t match the host configured in the bundle (https://ambiguous.example.invalid)",
      },
      "the sign-in profile is for a different workspace",
    ],
    [
      "a target removed from the bundle",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details: "error: no_such_target: no such target. Available targets: ambiguous, dev",
      },
      "the bundle has no such target",
    ],
    [
      "an expired login that couldn't be renewed: no answer from Databricks",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details:
          'error: failed during request visitor: error getting token: token refresh: Post "https://adb-1.azuredatabricks.net/oidc/v1/token": dial tcp: lookup adb-1.azuredatabricks.net: no such host',
      },
      "your Databricks sign-in needed renewing, but Databricks couldn't be reached (check your network, VPN or proxy)",
    ],
    [
      "an expired login Databricks turned down",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details:
          "error: failed during request visitor: error getting token: token refresh: Refresh token is invalid (error code: invalid_grant)",
      },
      "your Databricks sign-in has expired",
    ],
    [
      "no saved login for this workspace",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details:
          "error: failed during request visitor: error getting token: cache: no cached credentials; run `databricks auth login` to sign in",
      },
      "you're not signed in to this workspace",
    ],
    [
      // CLI 1.26.0 after `databricks auth logout`, with an older CLI's sign-in file still on disk.
      "no saved login, older CLI's sign-in file left over",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details:
          "Error: failed during request visitor: error getting token: cache: stored credentials from older CLI versions are no longer used; run `databricks auth login` to sign in again, or set DATABRICKS_AUTH_STORAGE=plaintext to keep using the file cache",
      },
      "you're not signed in to this workspace",
    ],
    [
      "any other login failure",
      {
        error: "Failed to validate Databricks bundle.",
        errorCode: "VALIDATION_FAILED",
        details: "error: failed during request visitor: error getting token: something new",
      },
      "your Databricks sign-in couldn't be used",
    ],
    [
      // CLI v1.28.0 and v0.299.0, word for word, with a token the workspace turns down (#719).
      "a sign-in the workspace refused",
      { error: "Failed to validate Databricks bundle.", errorCode: "VALIDATION_FAILED", details: "Error: Invalid access token. [ReqId: 3c1f0b2e-1111-2222-3333-444455556666] (403 403)\n\nEndpoint: GET https://h.example.invalid/api/2.0/preview/scim/v2/Me\nHTTP Status: 403 Forbidden" },
      "the workspace didn't accept the Databricks CLI's sign-in",
    ],
    [
      "a sign-in the workspace refused, as a 401",
      { error: "Failed to validate Databricks bundle.", errorCode: "VALIDATION_FAILED", details: "Error: Invalid access token. [ReqId: x] (401 401)" },
      "the workspace didn't accept the Databricks CLI's sign-in",
    ],
    [
      "anything else: the CLI's first line",
      { error: "Failed to validate Databricks bundle.", errorCode: "VALIDATION_FAILED", details: "error: job undefined-job is not defined\nwarning: more" },
      "job undefined-job is not defined",
    ],
  ])("%s", (_name, error, reason) => {
    expect(targetFallback(error).reason).toBe(reason);
  });

  // Word for word from CLI v0.299.0 and v1.34.0 with a clean bundle, 2026-12-30 (#1377), with made-up addresses.
  const CONFIG = " Config: host=https://h.example.invalid, token=***. Env: DATABRICKS_HOST";
  test.each([
    ["github-oidc in a workflow without id-token", `error: failed during request visitor: github-oidc auth: missing ActionsIDTokenRequestURL.${CONFIG}`, 'the "github-oidc" sign-in didn\'t work'],
    ["a picked method with nothing set", `error: failed during request visitor: oauth-m2m auth: not configured.${CONFIG}`, 'the "oauth-m2m" sign-in didn\'t work'],
    ["a token method without a token", `error: failed during request visitor: pat auth: token is required.${CONFIG}`, 'the "pat" sign-in didn\'t work'],
    ["a method that is set up and was refused", `error: failed during request visitor: github-oidc auth: failed to request ID token from https://id.example.invalid: {"error":"invalid_client"}.${CONFIG}`, 'the "github-oidc" sign-in didn\'t work'],
    ["an unknown method", `error: failed during request visitor: default auth: auth type "bogus" not found, please check https://docs.databricks.com/en/dev-tools/auth.html for a list of supported auth types.${CONFIG}`, 'the Databricks CLI has no sign-in method named "bogus"'],
    ["two methods at once", `error: cannot resolve bundle auth configuration: validate: more than one authorization method configured: oauth and pat.${CONFIG}`, "more than one way to sign in is set up (oauth and pat)"],
    ["a sign-in file that can't be read", `error: cannot resolve bundle auth configuration: resolve: cannot parse config file: unclosed section: [A\n.${CONFIG}`, "the Databricks CLI can't read its sign-in file"],
    ["anything new the CLI says while it sets the sign-in up", `error: cannot resolve bundle auth configuration: something new.${CONFIG}`, "your Databricks sign-in couldn't be used"],
  ])("a sign-in set up wrongly, not a mistake in the bundle: %s", (_name, details, reason) => {
    expect(targetFallback({ error: "Failed to validate Databricks bundle.", errorCode: "VALIDATION_FAILED", details })).toMatchObject({ reason, code: "login_other" });
  });

  test("a sign-in file that can't be read: the message stops at that", () => {
    const { message } = targetFallback({ error: "", details: "error: cannot resolve bundle auth configuration: resolve: cannot parse config file: key-value delimiter not found: x\n. Config: host=https://h.example.invalid" });
    expect(message).toBe("error: cannot resolve bundle auth configuration: resolve: cannot parse config file. Config: host=https://h.example.invalid");
  });

  test("near miss (cli_diagnostic): a host in the bundle that isn't a web address stays the bundle's mistake", () => {
    expect(targetFallback({ error: "", details: 'error: failed during request visitor: parse "https://not a url": invalid character " " in host name' }).code).toBe("invalid_host");
  });

  test("invalid_host says which mistake: not a web address, or a variable", () => {
    const reason = (details: string) => targetFallback({ error: "Failed to validate Databricks bundle.", errorCode: "VALIDATION_FAILED", details }).reason;
    expect(reason('Error: failed during request visitor: parse "https://not a url": invalid character " " in host name')).toBe(
      "the bundle's workspace host isn't a valid web address",
    );
    expect(reason("the host in the profile (https://x) doesn\u2019t match the host configured in the bundle (${var.h})")).toBe(
      "the bundle's workspace host is set with a variable, which the Databricks CLI doesn't fill in there",
    );
  });

  test.each<[string, string, string | undefined, FallbackCode]>([
    ["timeout", "after 15 seconds", "VALIDATION_TIMEOUT", "timeout"],
    ["no login", "x", "AUTH_NOT_CONFIGURED", "not_logged_in"],
    ["no profile", "has no dev profile configured", undefined, "no_profile"],
    ["several profiles", "multiple profiles matched: a, b", undefined, "several_profiles"],
    ["another workspace", "the host in the profile (a) doesn't match the host configured in the bundle (b)", undefined, "other_workspace"],
    ["no target", "error: x: no such target", undefined, "no_such_target"],
    // #770: the bundle's own host isn't a web address. Messages from `bundle validate -t` on CLI v1.30.0.
    ["host not a web address, no profile", 'Error: failed during request visitor: parse "https://not a url": invalid character " " in host name', undefined, "invalid_host"],
    ["host not a web address, with a profile", "Error: cannot resolve bundle auth configuration: the host in the profile (https://x.cloud.databricks.com) doesn\u2019t match the host configured in the bundle (not a url)", undefined, "invalid_host"],
    ["host from a variable, no profile", 'Error: failed during request visitor: parse "https://${var.h}": invalid character "{" in host name', undefined, "invalid_host"],
    ["host from a variable, with a profile", "Error: cannot resolve bundle auth configuration: the host in the profile (https://x.cloud.databricks.com) doesn\u2019t match the host configured in the bundle (${var.h})", undefined, "invalid_host"],
    // Near misses: a real web address for another workspace is still other_workspace.
    ["another workspace, curly apostrophe", "Error: cannot resolve bundle auth configuration: the host in the profile (https://x.cloud.databricks.com) doesn\u2019t match the host configured in the bundle (https://y.cloud.databricks.com)", undefined, "other_workspace"],
    ["another workspace, written without https://", "the host in the profile (https://x.cloud.databricks.com) doesn't match the host configured in the bundle (adb-123.4.azuredatabricks.net)", undefined, "other_workspace"],
    ["unreachable", 'error getting token: token refresh: Post "https://h/oidc/v1/token": dial tcp', undefined, "login_unreachable"],
    // Word for word from CLI v1.33.0 (#1315): it starts like "unreachable", but Databricks answered.
    ["expired, as the CLI prints it", 'Error: failed during request visitor: error getting token: token refresh: Post "https://h/oidc/v1/token": http 400: {"error":"invalid_grant","request_id":"x","error_description":"Refresh token is invalid"}', undefined, "login_expired"],
    ["unreachable, the connection dropped", 'error getting token: token refresh: Post "https://h/oidc/v1/token": Post "https://h/oidc/v1/token": EOF', undefined, "login_unreachable"],
    ["expired", "error getting token: token refresh: Refresh token is invalid", undefined, "login_expired"],
    ["no saved login", "error getting token: cache: no cached credentials", undefined, "not_logged_in"],
    // CLI 0.299.0's words for the same, captured with a browser profile that has no saved sign-in.
    ["no saved login (0.299.0)", "error: failed during request visitor: error getting token: cache: token not found", undefined, "not_logged_in"],
    [
      "no saved login, older CLI's sign-in file left over",
      "error getting token: cache: stored credentials from older CLI versions are no longer used; run `databricks auth login` to sign in again",
      undefined,
      "not_logged_in",
    ],
    ["other login", "error getting token: something", undefined, "login_other"],
    ["refused sign-in", "Error: Invalid access token. [ReqId: x] (403 403)", undefined, "login_rejected"],
    // Near misses: a bundle's own words about tokens are the bundle's problem, not a sign-in.
    ["a field named access_token", "error: unknown field: access_token", undefined, "other"],
    ["a description about tokens", "error: job x: Invalid access tokens are rotated weekly", undefined, "other"],
    ["anything else", "error: job x is not defined", undefined, "other"],
  ])("%s has the telemetry code the schema takes", (_name, details, errorCode, code) => {
    const fallback = targetFallback({ error: "Failed", ...(errorCode ? { errorCode } : {}), details });
    expect(fallback.code).toBe(code);
    expect(validateProperties("inspect_bundle", { fallback_reason: fallback.code })).toEqual({ fallback_reason: code });
  });

  test("a refused sign-in offers signing in again, and says so without naming the credential (#719)", () => {
    const fallback = targetFallback({ error: "Failed", errorCode: "VALIDATION_FAILED", details: "Error: Invalid access token. [ReqId: x] (403 403)" });
    expect(SIGN_IN_CODES.has(fallback.code)).toBe(true);
    // The inspector never reads the sign-in: its own words don't talk about tokens.
    expect(fallback.reason).not.toMatch(/token/i);
    // The CLI's words stay whole for the tooltip.
    expect(fallback.message).toContain("Invalid access token");
  });

  test("a timeout says how long it waited, not Node's command text", () => {
    const fallback = targetFallback({
      error: "Databricks bundle validation timed out after 15 seconds.",
      errorCode: "VALIDATION_TIMEOUT",
      details: "Command failed: databricks bundle validate --output json --target dev",
    });
    expect(fallback).toEqual({
      message: "Databricks bundle validation timed out after 15 seconds.",
      reason: "the workspace didn't answer within 15 seconds",
      code: "timeout",
    });
  });

  test("the whole message is kept for the tooltip and the profile choice", () => {
    const details = "error: one\nerror: two";
    expect(targetFallback({ error: "Failed", errorCode: "VALIDATION_FAILED", details }).message).toBe(details);
    expect(targetFallback({ error: "Failed to validate Databricks bundle." }).message).toBe(
      "Failed to validate Databricks bundle.",
    );
  });

  test("a long unknown line is cut short", () => {
    const reason = targetFallback({ error: "Failed", details: `error: ${"x".repeat(300)}` }).reason;
    expect(reason.length).toBeLessThanOrEqual(100);
    expect(reason.endsWith("…")).toBe(true);
  });
});

describe("firstLine", () => {
  test.each([
    ["Error: cannot configure default credentials", "cannot configure default credentials"],
    ["error: notebook src/nope.py not found", "notebook src/nope.py not found"],
    ["\n\n  error: first\nsecond", "first"],
    ["no prefix here", "no prefix here"],
    ["", ""],
  ])("%j shows %j", (message, shown) => {
    expect(firstLine(message)).toBe(shown);
  });
});
