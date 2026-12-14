import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { EVENT_SCHEMA } from "../../../telemetry/schema.js";

/** Words that mark usage data as being about signing in, or about what a sign-in holds. */
const ABOUT_SIGN_IN = /sign|log(ged)?_?in|auth|profile|credential|token|password|account|host|user|secret_value/i;

/** Every event, property and fixed value whose name is about signing in. */
function signInData(): string[] {
  const found: string[] = [];
  for (const [event, properties] of Object.entries(EVENT_SCHEMA)) {
    const wholeEvent = ABOUT_SIGN_IN.test(event);
    if (wholeEvent) found.push(event);
    for (const [property, rule] of Object.entries(properties)) {
      const wholeProperty = wholeEvent || ABOUT_SIGN_IN.test(property);
      if (wholeProperty) found.push(`${event}.${property}`);
      if (rule.type !== "enum") continue;
      for (const value of rule.values) {
        if (wholeProperty || ABOUT_SIGN_IN.test(value)) found.push(`${event}.${property}=${value}`);
      }
    }
  }
  return found.sort();
}

describe("usage data about signing in is a closed list", () => {
  // Nothing new about signing in is to be sent. A change that adds an event, property or
  // value about it fails here (#993): take it out, or get the list below changed on purpose,
  // together with the "Signing in" paragraph of docs/telemetry.md.
  test("the schema holds exactly these, and no other", () => {
    expect(signInData()).toEqual([
      "inspect_bundle.auth_configured",
      "inspect_bundle.fallback_reason=invalid_host",
      "inspect_bundle.fallback_reason=login_expired",
      "inspect_bundle.fallback_reason=login_other",
      "inspect_bundle.fallback_reason=login_rejected",
      "inspect_bundle.fallback_reason=login_unreachable",
      "inspect_bundle.fallback_reason=no_profile",
      "inspect_bundle.fallback_reason=not_logged_in",
      "inspect_bundle.fallback_reason=several_profiles",
      "inspect_bundle.trigger=sign_in_retry",
      "sidebar_action.action=choose_profile",
      "sidebar_action.action=open_sign_in_terminal",
      "sign_in",
      "sign_in.from",
      "sign_in.from=graph",
      "sign_in.from=sidebar",
      "sign_in.step",
      "sign_in.step=profile_updated",
      "sign_in.step=terminal_opened",
    ]);
  });

  test("every one of them is named in the Signing in paragraph of the telemetry docs", () => {
    const docs = readFileSync(path.resolve(__dirname, "../../../../docs/telemetry.md"), "utf8");
    const paragraph = docs.split("\n").find((line) => line.startsWith("- **Signing in:**")) ?? "";
    for (const name of ["sign_in", "open_sign_in_terminal", "choose_profile", "sign_in_retry", "fallback_reason", "auth_configured"]) {
      expect(paragraph).toContain(`\`${name}\``);
    }
    expect(paragraph).toContain("never sends a profile name, workspace address, account, token");
  });
});
