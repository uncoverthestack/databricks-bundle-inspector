import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import type { TargetFallback } from "../../../bundle/fallbackReason.js";
import { PanelNavigationState } from "../../../extension/panelNavigationState.js";

const preview = JSON.parse(readFileSync("src/test/fixtures/sql-parameter-names/validated-bundle.json", "utf8")) as ParsedBundleConfig;
const fallback: TargetFallback = { message: "Preview shown", reason: "Sign in required", code: "other" };
const inspected = { result: { ok: true }, targetOptions: ["dev", "prod"], structuralResolutionBundle: preview };

describe("requested panel navigation and its target context", () => {
  test("starts without a requested bundle, target or retained context", () => {
    const navigation = new PanelNavigationState();
    expect(navigation.current).toEqual({
      bundleRoot: undefined, requestedTarget: undefined, fallback: undefined,
      targetOptions: [], structuralResolutionBundle: undefined,
    });
  });

  test("switching targets within a bundle retains context and retries without the old fallback", () => {
    const navigation = new PanelNavigationState();
    navigation.begin("alpha", "dev");
    navigation.remember(inspected);
    navigation.setFallback(fallback);
    const previous = navigation.current;
    navigation.begin("alpha", "prod");
    expect(navigation.current).toEqual({
      bundleRoot: "alpha", requestedTarget: "prod", fallback: undefined,
      targetOptions: ["dev", "prod"], structuralResolutionBundle: preview,
    });
    expect(previous.requestedTarget).toBe("dev");
    expect(previous.fallback).toBe(fallback);
  });

  test("switching bundles clears all prior target context before any result arrives", () => {
    const navigation = new PanelNavigationState();
    navigation.begin("alpha", "dev");
    navigation.remember(inspected);
    navigation.setFallback(fallback);
    navigation.begin("beta", "prod");
    expect(navigation.current).toEqual({
      bundleRoot: "beta", requestedTarget: "prod", fallback: undefined,
      targetOptions: [], structuralResolutionBundle: undefined,
    });
    // Preserve existing lifetime: returning to alpha does not restore a per-bundle cache.
    navigation.begin("alpha", undefined);
    expect(navigation.current.targetOptions).toEqual([]);
    expect(navigation.current.structuralResolutionBundle).toBeUndefined();
  });

  test("a failed inspection keeps the same bundle's last successful context", () => {
    const navigation = new PanelNavigationState();
    navigation.begin("alpha", "dev");
    navigation.remember(inspected);
    navigation.begin("alpha", "prod");
    navigation.setFallback(fallback);
    const previous = navigation.current;
    navigation.remember({ result: { ok: false }, targetOptions: ["unexpected"] });
    expect(navigation.current).toBe(previous);
    expect(navigation.current.requestedTarget).toBe("prod");
    expect(navigation.current.fallback).toBe(fallback);
  });

  test("clearing a removed target clears its fallback but keeps the bundle's context", () => {
    const navigation = new PanelNavigationState();
    navigation.begin("alpha", "prod");
    navigation.remember(inspected);
    navigation.setFallback(fallback);
    const previous = navigation.current;
    navigation.clearTarget();
    expect(navigation.current).toEqual({
      bundleRoot: "alpha", requestedTarget: undefined, fallback: undefined,
      targetOptions: ["dev", "prod"], structuralResolutionBundle: preview,
    });
    expect(previous.requestedTarget).toBe("prod");
    expect(previous.fallback).toBe(fallback);
  });

  test("remembering context owns the target list and replaces both context fields together", () => {
    const navigation = new PanelNavigationState();
    navigation.begin("alpha", "dev");
    const targets = ["dev"];
    navigation.remember({ ...inspected, targetOptions: targets });
    targets.push("unpublished");
    const previous = navigation.current;
    expect(previous.targetOptions).toEqual(["dev"]);
    navigation.remember({ result: { ok: true }, targetOptions: ["prod"] });
    expect(navigation.current.targetOptions).toEqual(["prod"]);
    expect(navigation.current.structuralResolutionBundle).toBeUndefined();
    expect(navigation.current.requestedTarget).toBe("dev");
    expect(previous.structuralResolutionBundle).toBe(preview);
  });

  test("clearing a fallback alone keeps the requested target and remembered context", () => {
    const navigation = new PanelNavigationState();
    navigation.begin("alpha", "prod");
    navigation.remember(inspected);
    navigation.setFallback(fallback);
    const previous = navigation.current;
    navigation.setFallback(undefined);
    expect(navigation.current).toEqual({ ...previous, fallback: undefined });
    navigation.remember({ result: { ok: true } });
    expect(navigation.current.targetOptions).toEqual([]);
    expect(navigation.current.structuralResolutionBundle).toBeUndefined();
  });
});
