import { afterEach, describe, expect, test } from "@jest/globals";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { BUNDLE_PROBE_TARGET } from "../../../bundle/validateBundle.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { parseYamlLocations } from "../../../bundle/sourceLocations.js";
import { classifyChange, collectWatchSpec } from "../../../bundle/watchedFiles.js";
import { checkWheelArtifactBuilds } from "../../../bundle/wheelArtifactChecks.js";

const fixture = resolve(__dirname, "../../liveRules/probes/wheel_artifact_without_build");
// CLI v1.31.0's structural preview of the existing broken live probe.
const preview = JSON.parse(readFileSync(resolve(__dirname, "../../fixtures/wheel-artifact-build/validated-bundle.json"), "utf8")) as ParsedBundleConfig;
const kind = "wheel_artifact_without_build";
const roots: string[] = [];

function copyProbe(variant: "broken" | "working" = "broken"): string {
  const root = mkdtempSync(join(tmpdir(), "dbi-wheel-build-"));
  roots.push(root);
  cpSync(join(fixture, variant), root, { recursive: true });
  return root;
}

async function inspect(root: string, config = preview) {
  const graph = await extractBundleGraph(config, root);
  const issues = buildInspectorIssues(graph, config, [], root).filter((issue) => issue.kind === kind);
  return { graph, issues };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("wheel_artifact_without_build", () => {
  test("reports the artifact and watches both files that can change the finding", async () => {
    const root = copyProbe();
    const { graph, issues } = await inspect(root);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind, severity: "error", file: join(root, "databricks.yml"), line: 4 });
    const spec = collectWatchSpec(graph, preview, root, []);
    expect(classifyChange(spec, join(root, "setup.py"))).toBe("source");
    expect(classifyChange(spec, join(root, "pyproject.toml"))).toBe("source");
  });

  test.each([
    ["an explicit build", { type: "whl", path: ".", build: "uv build --wheel" }, "working"],
    ["prebuilt files", { type: "whl", path: ".", files: [{ source: "./dist/probe.whl" }] }, "broken"],
  ] as const)("near miss (wheel_artifact_without_build): %s", async (_label, artifact, variant) => {
    const root = copyProbe(variant);
    expect((await inspect(root, { ...preview, artifacts: { default: artifact } })).issues).toEqual([]);
  });

  test("near miss (wheel_artifact_without_build): setup.py is present", async () => {
    const root = copyProbe();
    writeFileSync(join(root, "setup.py"), "raise RuntimeError('this must never execute')\n");
    expect((await inspect(root)).issues).toEqual([]);
  });

  test("recognizes the generated command and files in selected-target output", async () => {
    const root = copyProbe();
    // The CLI fills these in during validate on a selected target.
    const artifacts = { default: { type: "whl", path: root, build: "python3 setup.py bdist_wheel", files: [{ source: join(root, "dist", "*.whl") }] } };
    const { issues } = await inspect(root, { ...preview, bundle: { ...preview.bundle, target: "probe" }, artifacts });
    expect(issues.map((issue) => issue.kind)).toEqual([kind]);
  });

  test("skips a preview override that supplies the build command", async () => {
    const root = copyProbe();
    const targets = { ...preview.targets, probe: { ...preview.targets?.probe, artifacts: { default: { build: "uv build --wheel" } } } };
    const config = { ...preview, bundle: { ...preview.bundle, target: BUNDLE_PROBE_TARGET }, targets };
    expect((await inspect(root, config)).issues).toEqual([]);
  });

  test("names the target that inherits the broken artifact when another target fixes it", async () => {
    const root = copyProbe();
    const targets = {
      probe: preview.targets?.probe ?? {},
      fixed: { artifacts: { default: { build: "uv build --wheel" } } },
    };
    const { issues } = await inspect(root, { ...preview, targets });
    expect(issues).toMatchObject([{ detail: 'Applies to target "probe".' }]);
  });

  test("still reports the finding when a target repeats the same artifact path", async () => {
    const root = copyProbe();
    const file = join(root, "databricks.yml");
    const text = readFileSync(file, "utf8").replace("    mode: development", "    artifacts:\n      default: { path: . }\n    mode: development");
    writeFileSync(file, text);
    const targets = { probe: { artifacts: { default: { path: "." } } } };
    expect((await inspect(root, { ...preview, targets })).issues).toHaveLength(1);
  });

  test.each([
    ["build", { default: "", value: "" }],
    ["files", { default: [], type: "complex", value: [] }],
  ] as const)("recognizes a variable for %s that resolves empty in the selected target", async (field, variable) => {
    const root = copyProbe();
    const file = join(root, "databricks.yml");
    const text = readFileSync(file, "utf8").replace("    path: .", `    path: .\n    ${field}: \${var.using_default}`);
    writeFileSync(file, text);
    const artifacts = { default: { type: "whl", path: root, build: "python3 setup.py bdist_wheel", files: [{ source: join(root, "dist", "*.whl") }] } };
    const config = {
      ...preview, bundle: { ...preview.bundle, target: "probe" },
      variables: { using_default: variable }, artifacts,
    };
    expect((await inspect(root, config)).issues).toHaveLength(1);
  });

  test("checks the selected target's build directory and points to the override", async () => {
    const root = copyProbe();
    const file = join(root, "databricks.yml");
    const text = readFileSync(file, "utf8").replace("    mode: development", "    artifacts:\n      default: { path: ./other }\n    mode: development");
    writeFileSync(file, text);
    writeFileSync(join(root, "setup.py"), "# The base artifact can use the default build.\n");
    const other = join(root, "other");
    mkdirSync(other);
    writeFileSync(join(other, "pyproject.toml"), "[project]\n");
    const config = { ...preview, bundle: { ...preview.bundle, target: "probe" }, artifacts: { default: {
      type: "whl", path: other, build: "python3 setup.py bdist_wheel", files: [{ source: join(other, "dist", "*.whl") }],
    } } };
    expect((await inspect(root, config)).issues).toMatchObject([{ file, line: 10 }]);
  });

  test("checks paths from an included artifact's directory", () => {
    const root = copyProbe();
    const folder = join(root, "resources");
    const project = join(folder, "package");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "pyproject.toml"), "[project]\n");
    writeFileSync(join(root, "setup.py"), "# Different project\n");
    const file = join(folder, "artifact.yml");
    const text = "artifacts:\n  package: { type: whl, path: package }\n";
    const config = parse(text);
    const checks = checkWheelArtifactBuilds(config, root, [{ file, text, doc: config, locations: parseYamlLocations(file, text) }], undefined);
    expect(checks).toMatchObject([{ name: "package", projectFile: join(project, "pyproject.toml"), missingBuild: true, location: { file, line: 2 } }]);
  });

  test("near miss (wheel_artifact_without_build): an early hook can prepare setup.py", () => {
    const root = copyProbe();
    const file = join(root, "databricks.yml");
    const text = readFileSync(file, "utf8") + "\nexperimental:\n  scripts:\n    prebuild: ./prepare.sh\n";
    const config = parse(text);
    expect(checkWheelArtifactBuilds(config, root, [{ file, text, doc: config, locations: parseYamlLocations(file, text) }], undefined)).toEqual([]);
  });
});
