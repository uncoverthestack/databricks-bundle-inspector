import { describe, expect, test } from "@jest/globals";
import { BundleSession } from "../../../extension/bundleSession.js";

describe("BundleSession (#652)", () => {
  test("forgetBundle invalidates in-flight diagnostic requests and prevents stale check publication", () => {
    const session = new BundleSession();
    const root = "/workspace/demo";
    const req = session.diagnosticRequests.begin(root);
    const generation = session.checks.generationOf(root);

    expect(req.isCurrent()).toBe(true);
    session.forgetBundle(root);
    expect(req.isCurrent()).toBe(false);

    const published = session.checks.record(
      root,
      { ok: true, data: { bundle: { name: "demo" } }, issues: [], targetOptions: ["dev"] },
      undefined,
      generation,
    );
    expect(published).toBe(false);
    expect(session.checks.get(root)).toBeUndefined();
  });

  test("panel navigation and request ownership remain isolated from forgotten diagnostic bundles", () => {
    const session = new BundleSession();
    const navReq = session.panelRequests.begin();
    session.panelNavigation.begin("/workspace/other", "dev");
    session.forgetBundle("/workspace/demo");

    expect(navReq.isCurrent()).toBe(true);
    expect(session.panelNavigation.current.bundleRoot).toBe("/workspace/other");
    expect(session.panelNavigation.current.requestedTarget).toBe("dev");
  });
});
