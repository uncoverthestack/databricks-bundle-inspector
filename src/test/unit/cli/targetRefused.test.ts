import { afterEach, describe, expect, jest, test } from "@jest/globals";
import * as validation from "../../../bundle/validateBundle.js";
import { checkBundles } from "../../../cli/check.js";

/** What `check --target dev` says when the Databricks CLI stops with this (#1354). */
async function stoppedWith(details: string, { profile, errorCode = "VALIDATION_FAILED", error = "Failed to validate Databricks bundle." }: { profile?: string; errorCode?: string; error?: string } = {}) {
  const preview = { ok: true, data: { bundle: { name: "shop" }, targets: { dev: {} } } } as validation.BundleResult;
  const refused: validation.BundleResult = { ok: false, error: { bundleDir: "/work/shop", bundleName: "shop", error, errorCode, details, diagnostics: [{ severity: "error", message: details.replace(/^Error: /, "") }] } };
  jest.spyOn(validation, "validateBundle").mockResolvedValueOnce(preview).mockResolvedValueOnce(refused);
  return checkBundles(["/work/shop"], { path: "databricks", version: "v1.34.0" }, "/work", "1.0.0", { target: "dev", profile });
}
afterEach(() => { jest.restoreAllMocks(); });

const EXPIRED = 'Error: failed during request visitor: error getting token: token refresh: Post "https://x.example/oidc/v1/token": http 400: {"error":"invalid_grant","error_description":"Refresh token is invalid"}';

describe("a target that can't be checked (#1354)", () => {
  test("a workspace that blocks this machine's address is a setup problem, not a mistake in the bundle", async () => {
    const outcome = await stoppedWith("Error: Source IP address: 20.1.2.3 is blocked by Databricks IP ACL for workspace: 123 (403 PERMISSION_DENIED)");
    expect(outcome).toEqual({
      ok: false,
      kind: "setup",
      message: 'Can\'t check target "dev" of bundle shop: the workspace doesn\'t accept connections from this machine\'s IP address.\nThe Databricks CLI said: Source IP address: 20.1.2.3 is blocked by Databricks IP ACL for workspace: 123 (403 PERMISSION_DENIED)',
    });
  });

  test("a sign-in that isn't set up is a setup problem too, with what the Databricks CLI said (#1377)", async () => {
    expect(await stoppedWith("Error: failed during request visitor: github-oidc auth: missing ActionsIDTokenRequestURL. Config: host=https://h.example.invalid")).toEqual({
      ok: false,
      kind: "setup",
      message: 'Can\'t check target "dev" of bundle shop: the "github-oidc" sign-in isn\'t set up on this machine.\nThe Databricks CLI said: failed during request visitor: github-oidc auth: missing ActionsIDTokenRequestURL. Config: host=https://h.example.invalid',
    });
  });

  test("any other refusal the bundle can cause is still a finding", async () => {
    const outcome = await stoppedWith("Error: User t@example.com can't write to /Workspace/Shared (403 PERMISSION_DENIED)");
    expect(outcome).toMatchObject({ ok: true, report: { bundles: [{ validated: false, findings: [{ code: "cli_diagnostic", severity: "error" }] }] } });
  });

  test("an expired sign-in says how to sign in again, with the profile that was used", async () => {
    expect(await stoppedWith(EXPIRED)).toMatchObject({ kind: "setup", message: expect.stringContaining("your Databricks sign-in has expired.\nSign in again: databricks auth login\nThe Databricks CLI said: ") });
    expect(await stoppedWith(EXPIRED, { profile: "PROD" })).toMatchObject({ message: expect.stringContaining("Sign in again: databricks auth login --profile PROD\n") });
  });

  test("no sign-in says how to sign in, and what to set in CI", async () => {
    expect(await stoppedWith("Error: default auth: cannot configure default credentials", { errorCode: "AUTH_NOT_CONFIGURED" })).toMatchObject({
      kind: "setup",
      message: expect.stringContaining("you're not signed in to Databricks.\nSign in: databricks auth login. In CI, set DATABRICKS_HOST and the variables for a token or OAuth.\n"),
    });
  });

  test("after a timeout, the inspector's own words aren't given to the Databricks CLI", async () => {
    const outcome = await stoppedWith("Command failed: databricks bundle validate", { errorCode: "VALIDATION_TIMEOUT", error: "Databricks bundle validation timed out after 60 seconds." });
    expect(outcome).toEqual({ ok: false, kind: "setup", message: 'Can\'t check target "dev" of bundle shop: the workspace didn\'t answer within 60 seconds.' });
  });
});
