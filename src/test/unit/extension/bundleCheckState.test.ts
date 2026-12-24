import { describe, expect, test } from "@jest/globals";
import type { BundleError, BundleResult } from "../../../bundle/validateBundle.js";
import { BundleChecks } from "../../../extension/bundleCheckState.js";

const success = (targets?: string[]): BundleResult => ({
  ok: true, data: { bundle: { name: "test" } }, ...(targets ? { targetOptions: targets } : {}),
});
const failure = (error: Partial<BundleError> = {}): BundleResult => ({
  ok: false, error: { bundleDir: "/bundle", bundleName: "test", error: "Validation failed", errorCode: "VALIDATION_FAILED", ...error },
});
const graph = { nodes: [
  { id: "resources.jobs.a", nodeType: "job", resourceGroup: "jobs", resourceKey: "a" },
  { id: "resources.jobs.a.tasks.x", nodeType: "task" }, { id: "resources.jobs.a.tasks.y", nodeType: "task" },
  { id: "resources.pipelines.p", nodeType: "resource", resourceGroup: "pipelines", resourceKey: "p" },
  { id: "file:a", nodeType: "file", location: "local" }, { id: "file:b", nodeType: "file", location: "workspace" },
] };

describe("a bundle's structural check record", () => {
  test("a discovered bundle has no check record until its first result", () => {
    const checks = new BundleChecks();
    expect(checks.get("alpha")).toBeUndefined();
    expect([...checks.entries()]).toEqual([]);
  });

  test("success publishes status, targets and contents together", () => {
    const checks = new BundleChecks();
    expect(checks.record("alpha", success(["dev", "prod"]), graph, checks.generationOf("alpha"))).toBe(true);
    expect(checks.get("alpha")).toEqual({
      state: "checked", targets: ["dev", "prod"],
      contents: { resources: { jobs: 1, pipelines: 1 }, files: 1 }, cliIssue: undefined,
    });
  });

  test("a failed recheck keeps successful targets but clears the old contents", () => {
    const checks = new BundleChecks();
    const generation = checks.generationOf("alpha");
    checks.record("alpha", success(["prod"]), graph, generation);
    const previous = checks.get("alpha");
    checks.record("alpha", failure(), graph, generation);
    expect(checks.get("alpha")).toEqual({ state: "failed", targets: ["prod"], contents: undefined, cliIssue: undefined });
    expect(previous?.state).toBe("checked");
    expect(previous?.contents?.resources.jobs).toBe(1);
  });

  test("a first failure has no invented targets or contents", () => {
    const checks = new BundleChecks();
    checks.record("alpha", failure(), undefined, checks.generationOf("alpha"));
    expect(checks.get("alpha")).toEqual({ state: "failed", targets: [], contents: undefined, cliIssue: undefined });
  });

  test.each(["CLI_NOT_FOUND", "CLI_NOT_EXECUTABLE"])("a %s result retains the exact CLI explanation", errorCode => {
    const checks = new BundleChecks();
    checks.record("alpha", failure({ errorCode, cliProblem: "not_databricks_cli", cliVersionOutput: "legacy CLI" }), undefined, checks.generationOf("alpha"));
    expect(checks.get("alpha")).toEqual({
      state: "cli_missing", targets: [], contents: undefined,
      cliIssue: { problem: "not_databricks_cli", versionOutput: "legacy CLI" },
    });
  });

  test("CLI recovery clears its explanation and replaces targets and contents", () => {
    const checks = new BundleChecks();
    const generation = checks.generationOf("alpha");
    checks.record("alpha", failure({ errorCode: "CLI_NOT_FOUND", cliProblem: "not_installed" }), undefined, generation);
    checks.record("alpha", success(["dev"]), graph, generation);
    expect(checks.get("alpha")).toMatchObject({ state: "checked", targets: ["dev"], cliIssue: undefined, contents: { resources: { jobs: 1 } } });
  });

  test("a validation failure after a CLI failure clears the stale CLI explanation", () => {
    const checks = new BundleChecks();
    const generation = checks.generationOf("alpha");
    checks.record("alpha", failure({ errorCode: "CLI_NOT_FOUND", cliProblem: "not_installed" }), undefined, generation);
    checks.record("alpha", failure(), undefined, generation);
    expect(checks.get("alpha")).toMatchObject({ state: "failed", cliIssue: undefined });
  });

  test("a successful check without targets or a graph clears the previous values", () => {
    const checks = new BundleChecks();
    const generation = checks.generationOf("alpha");
    checks.record("alpha", success(["dev"]), graph, generation);
    checks.record("alpha", success(), undefined, generation);
    expect(checks.get("alpha")).toEqual({ state: "checked", targets: [], contents: undefined, cliIssue: undefined });
  });

  test("later changes to the CLI result do not mutate the published targets", () => {
    const checks = new BundleChecks();
    const targets = ["dev"];
    checks.record("alpha", success(targets), graph, checks.generationOf("alpha"));
    targets.push("prod");
    expect(checks.get("alpha")?.targets).toEqual(["dev"]);
  });
});

describe("bundle removal and independence", () => {
  test("removal clears all fields and rejects checks already running or waiting for a slot", () => {
    const checks = new BundleChecks();
    const generation = checks.generationOf("alpha");
    checks.record("alpha", success(["dev"]), graph, generation);
    checks.forget("alpha");
    expect(checks.get("alpha")).toBeUndefined();
    expect([...checks.entries()]).toEqual([]);
    expect(checks.record("alpha", failure({ cliProblem: "not_installed" }), undefined, generation)).toBe(false);
    expect(checks.get("alpha")).toBeUndefined();
  });

  test("a late result cannot overwrite the record of a bundle re-added at the same path", () => {
    const checks = new BundleChecks();
    const oldGeneration = checks.generationOf("alpha");
    checks.record("alpha", success(["old"]), graph, oldGeneration);
    checks.forget("alpha");
    checks.record("alpha", success(["new"]), undefined, checks.generationOf("alpha"));
    const reAdded = checks.get("alpha");
    expect(checks.record("alpha", failure(), graph, oldGeneration)).toBe(false);
    expect(checks.get("alpha")).toBe(reAdded);
    expect(checks.get("alpha")?.targets).toEqual(["new"]);
  });

  test("re-adding a bundle does not inherit targets from its former lifetime", () => {
    const checks = new BundleChecks();
    checks.record("alpha", success(["old"]), graph, checks.generationOf("alpha"));
    checks.forget("alpha");
    checks.record("alpha", failure(), undefined, checks.generationOf("alpha"));
    expect(checks.get("alpha")?.targets).toEqual([]);
  });

  test("updating or forgetting one bundle leaves another bundle's complete record untouched", () => {
    const checks = new BundleChecks();
    checks.record("alpha", success(["dev"]), graph, checks.generationOf("alpha"));
    checks.record("beta", success(["prod"]), graph, checks.generationOf("beta"));
    const beta = checks.get("beta");
    checks.record("alpha", failure(), undefined, checks.generationOf("alpha"));
    checks.forget("alpha");
    expect(checks.get("beta")).toBe(beta);
    expect([...checks.entries()].map(([root]) => root)).toEqual(["beta"]);
  });
});
