import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type BundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { PanelInspectionState } from "../../../extension/panelInspectionState.js";
import type { BundleData, SignInBanner } from "../../../shared/webviewMessages.js";

const ROOT = path.resolve("src/test/fixtures/sql-parameter-names");
const parsed = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
let graph: BundleGraph;
beforeAll(async () => { graph = await extractBundleGraph(parsed, ROOT); });

const data = (changes: Partial<BundleData> = {}): BundleData => ({
  parsedBundle: parsed, bundleRoot: ROOT, bundleFileLabel: "databricks.yml", writtenBundle: parsed, cliVersion: "v1.30.0",
  outsideVariables: undefined, resolutionBundle: parsed, graph, validationIssues: [], inspectorIssues: [],
  targetOptions: ["dev", "prod"], inspectedTarget: undefined, inspectedTargetMode: "probe", requestedTarget: null,
  targetFallbackMessage: null, targetFallbackReason: null, signIn: null, profileChoice: null,
  focusIssuesNonce: null, preserveView: false, initialResource: null, ...changes,
});
const firstTime = new Date("2026-12-06T10:00:00Z");
const nextTime = new Date("2026-12-06T10:01:00Z");

describe("the inspection retained for the panel and its reports", () => {
  test("has no inspection or sign-in update before a result is published", () => {
    const state = new PanelInspectionState();
    expect(state.current).toBeUndefined();
    expect(state.updateSignIn(ROOT, null)).toBe(false);
    expect(state.current).toBeUndefined();
  });

  test("replaces the bundle, target/fallback payload and checked time together", () => {
    const state = new PanelInspectionState();
    state.publish(data({ requestedTarget: "dev", inspectedTarget: "dev", inspectedTargetMode: "target" }), firstTime);
    const previous = state.current!;
    const fallback = data({
      bundleRoot: "/another-bundle", requestedTarget: "prod", inspectedTargetMode: "probe",
      targetFallbackMessage: "prod needs a sign-in", targetFallbackReason: "No profile",
    });
    state.publish(fallback, nextTime);
    expect(state.current).toEqual({ data: fallback, checkedAt: nextTime });
    expect(state.current!.data.bundleRoot).toBe("/another-bundle");
    expect(state.current!.data.requestedTarget).toBe("prod");
    expect(state.current!.data.inspectedTargetMode).toBe("probe");
    expect(previous.checkedAt).toBe(firstTime);
    expect(previous.data.bundleRoot).toBe(ROOT);
    expect(previous.data.inspectedTarget).toBe("dev");
  });

  test("reading the retained result for panel readiness or reopening keeps its checked time", () => {
    const state = new PanelInspectionState();
    state.publish(data(), firstTime);
    const retained = state.current;
    expect(state.current).toBe(retained);
    expect(state.current?.checkedAt).toBe(firstTime);
  });

  test("a sign-in update preserves the graph, target, fallback and checked time", () => {
    const state = new PanelInspectionState();
    const checked = data({ requestedTarget: "prod", targetFallbackMessage: "No profile", targetFallbackReason: "No profile" });
    state.publish(checked, firstTime);
    const previous = state.current!;
    const banner: SignInBanner = { target: "prod", stage: "checking" };
    expect(state.updateSignIn(ROOT, banner)).toBe(true);
    expect(state.current).toEqual({ data: { ...checked, signIn: banner }, checkedAt: firstTime });
    expect(state.current!.data.graph).toBe(previous.data.graph);
    expect(previous.data.signIn).toBeNull();
  });

  test("a banner callback for a previously shown bundle cannot change the new inspection", () => {
    const state = new PanelInspectionState();
    state.publish(data(), firstTime);
    state.publish(data({ bundleRoot: "/another-bundle" }), nextTime);
    const current = state.current;
    expect(state.updateSignIn(ROOT, { target: "dev", stage: "updated" })).toBe(false);
    expect(state.current).toBe(current);
  });

  test("clearing a sign-in banner does not make the result look freshly checked", () => {
    const state = new PanelInspectionState();
    state.publish(data({ signIn: { target: "prod", stage: "needed" } }), firstTime);
    expect(state.updateSignIn(ROOT, null)).toBe(true);
    expect(state.current?.data.signIn).toBeNull();
    expect(state.current?.checkedAt).toBe(firstTime);
  });
});
