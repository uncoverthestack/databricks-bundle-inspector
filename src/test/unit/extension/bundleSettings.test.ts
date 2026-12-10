import { describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { bundleSettings, type BundleSettings, type BundleSettingsSource } from "../../../bundle/bundleSettings.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { validateBundleWithDependencies } from "../../../bundle/validateBundle.js";

function assertAllRowsHaveYamlPath(settings: BundleSettings): void {
  for (const section of settings.sections) {
    for (const row of section.rows) {
      expect(typeof row.yamlPath).toBe("string");
      expect(row.yamlPath!.trim().length).toBeGreaterThan(0);
    }
  }
}

describe("bundleSettings", () => {
  test("returns empty sections and alsoSet for null, undefined, or empty configs", () => {
    expect(bundleSettings(null)).toEqual({ sections: [], alsoSet: [] });
    expect(bundleSettings(undefined)).toEqual({ sections: [], alsoSet: [] });
    expect(bundleSettings({ bundle: { name: "demo" } })).toEqual({ sections: [], alsoSet: [] });
    expect(
      bundleSettings({
        bundle: { name: "demo", cluster_id: "" },
        targets: { prod: { cluster_id: "0123-456789-prod", presets: { name_prefix: "prod_" } } },
      }),
    ).toEqual({ sections: [], alsoSet: [] });
  });

  test("extracts all 6 settings areas in fixed order with yamlPath on every row and does not mutate input", () => {
    const config: BundleSettingsSource = {
      bundle: { name: "analytics", cluster_id: "0123-456789-abc" },
      run_as: {
        service_principal_name: "sp-analytics",
        user_name: "owner@example.com",
        group_name: "data-engineers",
      },
      permissions: [
        { group_name: "admins", level: "CAN_MANAGE" },
        { user_name: "viewer@example.com", level: "CAN_VIEW" },
      ],
      presets: {
        name_prefix: "dev_",
        trigger_pause_status: "PAUSED",
        jobs_max_concurrent_runs: 3,
        pipelines_development: true,
        artifacts_dynamic_version: false,
        source_linked_deployment: true,
        tags: { team: "data", env: "dev" },
      },
      artifacts: {
        wheel_pkg: {
          type: "whl",
          path: "./pkg",
          build: "uv build",
          executable: "bash",
          dynamic_version: true,
          files: [{ source: "README.md" }, { source: "LICENSE" }],
          include: ["dist/*.whl"],
          git: { url: "https://github.com/org/repo.git", branch: "main" },
        },
      },
      python: {
        venv_path: ".venv",
        resources: ["resources.py:load_jobs"],
        mutators: ["mutators.py:tag_all"],
      },
    };
    const snapshot = structuredClone(config);
    const filePath = path.join("repo", "databricks.yml");
    const result = bundleSettings(config, { file: filePath });

    expect(config).toEqual(snapshot);
    expect(result.file).toBe(filePath);
    expect(result.alsoSet).toEqual([]);
    expect(result.sections.map((s) => s.title)).toEqual([
      "Cluster",
      "Runs as",
      "Permissions",
      "Presets",
      "Artifact wheel_pkg",
      "Python",
    ]);

    expect(result.sections[0]!.rows).toEqual([
      { label: "Cluster ID", value: "0123-456789-abc", yamlPath: "bundle.cluster_id" },
    ]);
    expect(result.sections[1]!.rows).toEqual([
      { label: "Service principal", value: "sp-analytics", yamlPath: "run_as.service_principal_name" },
      { label: "User", value: "owner@example.com", yamlPath: "run_as.user_name" },
      { label: "Group", value: "data-engineers", yamlPath: "run_as.group_name" },
    ]);
    expect(result.sections[2]!.rows).toEqual([
      { label: "admins", value: "Can manage", yamlPath: "permissions[0]" },
      { label: "viewer@example.com", value: "Can view", yamlPath: "permissions[1]" },
    ]);
    expect(result.sections[3]!.rows).toEqual([
      { label: "Name prefix", value: "dev_", yamlPath: "presets.name_prefix" },
      { label: "Trigger pause status", value: "Paused", yamlPath: "presets.trigger_pause_status" },
      { label: "Jobs max concurrent runs", value: "3", yamlPath: "presets.jobs_max_concurrent_runs" },
      { label: "Pipelines development", value: "true", yamlPath: "presets.pipelines_development" },
      { label: "Artifacts dynamic version", value: "false", yamlPath: "presets.artifacts_dynamic_version" },
      { label: "Source-linked deployment", value: "true", yamlPath: "presets.source_linked_deployment" },
      { label: "Tags", value: "2", lines: ["env: dev", "team: data"], yamlPath: "presets.tags" },
    ]);
    expect(result.sections[4]!.rows).toEqual([
      { label: "Type", value: "whl", yamlPath: "artifacts.wheel_pkg.type" },
      { label: "Path", value: "./pkg", yamlPath: "artifacts.wheel_pkg.path" },
      { label: "Build", value: "uv build", yamlPath: "artifacts.wheel_pkg.build" },
      { label: "Executable", value: "bash", yamlPath: "artifacts.wheel_pkg.executable" },
      { label: "Dynamic version", value: "true", yamlPath: "artifacts.wheel_pkg.dynamic_version" },
      { label: "Files", value: "2", lines: ["README.md", "LICENSE"], yamlPath: "artifacts.wheel_pkg.files" },
      { label: "Include", value: "1", lines: ["dist/*.whl"], yamlPath: "artifacts.wheel_pkg.include" },
      {
        label: "Git",
        value: "url: https://github.com/org/repo.git, branch: main",
        yamlPath: "artifacts.wheel_pkg.git",
      },
    ]);
    expect(result.sections[5]!.rows).toEqual([
      { label: "Virtual environment", value: ".venv", yamlPath: "python.venv_path" },
      { label: "Resources", value: "1", lines: ["resources.py:load_jobs"], yamlPath: "python.resources" },
      { label: "Mutators", value: "1", lines: ["mutators.py:tag_all"], yamlPath: "python.mutators" },
    ]);
    assertAllRowsHaveYamlPath(result);
  });

  test("preserves falsy scalar values 0 and false while omitting null, undefined, and empty strings", () => {
    const result = bundleSettings({
      presets: {
        name_prefix: "",
        jobs_max_concurrent_runs: 0,
        pipelines_development: false,
        artifacts_dynamic_version: false,
        source_linked_deployment: false,
        tags: { keep: "0", flag: false, blank: "", missing: undefined },
      },
      artifacts: {
        lib: {
          type: "whl",
          dynamic_version: false,
          build: null,
        },
      },
    });

    expect(result.sections).toEqual([
      {
        title: "Presets",
        rows: [
          { label: "Jobs max concurrent runs", value: "0", yamlPath: "presets.jobs_max_concurrent_runs" },
          { label: "Pipelines development", value: "false", yamlPath: "presets.pipelines_development" },
          { label: "Artifacts dynamic version", value: "false", yamlPath: "presets.artifacts_dynamic_version" },
          { label: "Source-linked deployment", value: "false", yamlPath: "presets.source_linked_deployment" },
          { label: "Tags", value: "2", lines: ["flag: false", "keep: 0"], yamlPath: "presets.tags" },
        ],
      },
      {
        title: "Artifact lib",
        named: { kind: "Artifact", name: "lib" },
        rows: [
          { label: "Type", value: "whl", yamlPath: "artifacts.lib.type" },
          { label: "Dynamic version", value: "false", yamlPath: "artifacts.lib.dynamic_version" },
        ],
      },
    ]);
    assertAllRowsHaveYamlPath(result);
  });

  test("resolves ${var.*} scalars, object variables, and JSON array variables, keeping unresolved expressions", () => {
    const vars: Record<string, string> = {
      "${var.cluster}": "0999-resolved",
      "${var.run_as}": JSON.stringify({ service_principal_name: "sp-target" }),
      "${var.perms}": JSON.stringify([{ group_name: "devs", level: "CAN_RUN" }]),
      "${var.tags}": JSON.stringify({ env: "prod" }),
      "${var.files}": JSON.stringify([{ source: "a.py" }, { source: "" }]),
      "${var.include}": JSON.stringify(["src/**"]),
      "${var.git}": JSON.stringify({ url: "https://git.test/repo", tag: "v1.0.0" }),
      "${var.resources}": JSON.stringify(["pkg:init"]),
    };
    const resolve = (value: string) => vars[value] ?? value;

    const resolved = bundleSettings(
      {
        bundle: { cluster_id: "${var.cluster}" },
        run_as: "${var.run_as}",
        permissions: "${var.perms}",
        presets: { name_prefix: "${var.unresolved_prefix}", tags: "${var.tags}" },
        artifacts: {
          app: {
            files: "${var.files}",
            include: "${var.include}",
            git: "${var.git}",
          },
        },
        python: { resources: "${var.resources}", mutators: "${var.unresolved_mutators}" },
      },
      { resolve },
    );

    expect(resolved.sections).toEqual([
      { title: "Cluster", rows: [{ label: "Cluster ID", value: "0999-resolved", yamlPath: "bundle.cluster_id" }] },
      { title: "Runs as", rows: [{ label: "Service principal", value: "sp-target", yamlPath: "run_as.service_principal_name" }] },
      { title: "Permissions", rows: [{ label: "devs", value: "Can run", yamlPath: "permissions[0]" }] },
      {
        title: "Presets",
        rows: [
          { label: "Name prefix", value: "${var.unresolved_prefix}", expression: true, yamlPath: "presets.name_prefix" },
          { label: "Tags", value: "1", lines: ["env: prod"], yamlPath: "presets.tags" },
        ],
      },
      {
        title: "Artifact app",
        named: { kind: "Artifact", name: "app" },
        rows: [
          { label: "Files", value: "1", lines: ["a.py"], yamlPath: "artifacts.app.files" },
          { label: "Include", value: "1", lines: ["src/**"], yamlPath: "artifacts.app.include" },
          { label: "Git", value: "url: https://git.test/repo, tag: v1.0.0", yamlPath: "artifacts.app.git" },
        ],
      },
      {
        title: "Python",
        rows: [
          { label: "Resources", value: "1", lines: ["pkg:init"], yamlPath: "python.resources" },
          { label: "Mutators", value: "${var.unresolved_mutators}", expression: true, yamlPath: "python.mutators" },
        ],
      },
    ]);
    assertAllRowsHaveYamlPath(resolved);
  });

  test("handles unresolvable top-level expressions, array entries, and object-as-variable maps", () => {
    const unresolved = bundleSettings({
      run_as: "${var.run_as}",
      permissions: "${var.perms}",
      presets: "${var.presets}",
      artifacts: "${var.artifacts}",
      python: "${var.python}",
    });

    expect(unresolved.sections).toEqual([
      { title: "Runs as", rows: [{ label: "Runs as", value: "${var.run_as}", expression: true, yamlPath: "run_as" }] },
      { title: "Permissions", rows: [{ label: "Permissions", value: "${var.perms}", expression: true, yamlPath: "permissions" }] },
      { title: "Presets", rows: [{ label: "Presets", value: "${var.presets}", expression: true, yamlPath: "presets" }] },
      { title: "Artifacts", rows: [{ label: "Artifacts", value: "${var.artifacts}", expression: true, yamlPath: "artifacts" }] },
      { title: "Python", rows: [{ label: "Python", value: "${var.python}", expression: true, yamlPath: "python" }] },
    ]);

    const mixedPermsAndArtifact = bundleSettings({
      permissions: [{ user_name: "a@b.com", level: "CAN_VIEW" }, "${var.extra_perm}"],
      artifacts: {
        from_var: "${var.one_artifact}",
        empty_obj: {},
        expr_fields: {
          files: "${var.files}",
          include: "${var.include}",
          git: "${var.git}",
        },
      },
    });
    expect(mixedPermsAndArtifact.sections).toEqual([
      {
        title: "Permissions",
        rows: [
          { label: "a@b.com", value: "Can view", yamlPath: "permissions[0]" },
          { label: "Entry 2", value: "${var.extra_perm}", expression: true, yamlPath: "permissions[1]" },
        ],
      },
      {
        title: "Artifact from_var",
        named: { kind: "Artifact", name: "from_var" },
        rows: [{ label: "Value", value: "${var.one_artifact}", expression: true, yamlPath: "artifacts.from_var" }],
      },
      {
        title: "Artifact empty_obj",
        named: { kind: "Artifact", name: "empty_obj" },
        rows: [{ label: "Artifact", value: "Configured", yamlPath: "artifacts.empty_obj" }],
      },
      {
        title: "Artifact expr_fields",
        named: { kind: "Artifact", name: "expr_fields" },
        rows: [
          { label: "Files", value: "${var.files}", expression: true, yamlPath: "artifacts.expr_fields.files" },
          { label: "Include", value: "${var.include}", expression: true, yamlPath: "artifacts.expr_fields.include" },
          { label: "Git", value: "${var.git}", expression: true, yamlPath: "artifacts.expr_fields.git" },
        ],
      },
    ]);
    assertAllRowsHaveYamlPath(unresolved);
    assertAllRowsHaveYamlPath(mixedPermsAndArtifact);
  });

  test("omits empty presets.tags and empty artifacts.<name>.git objects instead of emitting 0 or blank", () => {
    const result = bundleSettings({
      presets: {
        name_prefix: "dev_",
        tags: { env: undefined, owner: "" },
      },
      artifacts: {
        pkg: {
          type: "whl",
          git: { url: "", branch: undefined },
          files: [{ source: "" }, {}],
          include: ["", null],
        },
      },
    });

    expect(result.sections).toEqual([
      {
        title: "Presets",
        rows: [{ label: "Name prefix", value: "dev_", yamlPath: "presets.name_prefix" }],
      },
      {
        title: "Artifact pkg",
        named: { kind: "Artifact", name: "pkg" },
        rows: [{ label: "Type", value: "whl", yamlPath: "artifacts.pkg.type" }],
      },
    ]);
    assertAllRowsHaveYamlPath(result);
  });

  test("collects unknown presets and python keys in alsoSet with line and file hooks and resists prototype keys", () => {
    const tags = JSON.parse('{"__proto__":"p","constructor":"c","toString":"s"}') as Record<string, unknown>;
    const presets = JSON.parse(
      '{"name_prefix":"ok","__proto__":{"a":1},"custom_flag":true,"toString":"x"}',
    ) as Record<string, unknown>;
    const python = JSON.parse('{"venv_path":".venv","extra_list":["a","b"],"constructor":"y"}') as Record<string, unknown>;
    const artifacts = JSON.parse(
      '{"__proto__":{"type":"whl"},"constructor":{"type":"jar"},"real_art":{"type":"tgz"}}',
    ) as Record<string, unknown>;

    const targetFile = path.join("repo", "targets", "prod.yml");
    const primaryFile = path.join("repo", "databricks.yml");

    const result = bundleSettings(
      { presets, python, artifacts },
      {
        file: primaryFile,
        fieldLines: {
          "presets.custom_flag": 14,
          "python.extra_list": 22,
          "presets.__proto__": 18,
        },
        fieldFiles: {
          "presets.custom_flag": targetFile,
        },
      },
    );

    const presetTagsRow = result.sections.find((s) => s.title === "Presets")?.rows.find((r) => r.label === "Tags");
    expect(presetTagsRow).toBeUndefined();

    // Put prototype-named tags inside presets directly to verify safe Object.entries iteration
    const withProtoTags = bundleSettings({
      presets: { tags },
    });
    expect(withProtoTags.sections[0]!.rows[0]).toEqual({
      label: "Tags",
      value: "3",
      lines: ["__proto__: p", "constructor: c", "toString: s"],
      yamlPath: "presets.tags",
    });

    expect(result.sections.some((s) => s.title === "Artifact __proto__")).toBe(true);
    expect(result.sections.some((s) => s.title === "Artifact constructor")).toBe(true);
    expect(result.sections.some((s) => s.title === "Artifact real_art")).toBe(true);

    expect(result.alsoSet).toEqual([
      { field: "presets.__proto__", count: 1, line: 18 },
      { field: "presets.custom_flag", line: 14, file: targetFile },
      { field: "presets.toString" },
      { field: "python.constructor" },
      { field: "python.extra_list", count: 2, line: 22 },
    ]);
    assertAllRowsHaveYamlPath(result);
  });

  test("extractBundleGraph reads root settings for preview, target-resolved settings when targets are stripped, and preserves cluster_id alongside task swaps", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dbi-bundle-settings-"));
    try {
      writeFileSync(
        path.join(dir, "databricks.yml"),
        [
          "bundle:",
          "  name: settings-bundle",
          "  cluster_id: 1111-root-cluster",
          "presets:",
          "  name_prefix: root_",
          "run_as:",
          "  user_name: root@example.com",
        ].join("\n"),
      );
      writeFileSync(path.join(dir, "nb.py"), "# Databricks notebook source\nprint(1)\n");

      const previewConfig: ParsedBundleConfig = {
        bundle: { name: "settings-bundle", cluster_id: "1111-root-cluster" },
        presets: { name_prefix: "root_" },
        run_as: { user_name: "root@example.com" },
        targets: {
          prod: {
            presets: { name_prefix: "prod_" },
          },
        },
        resources: {
          jobs: {
            etl: {
              name: "etl",
              tasks: [{ task_key: "nb", notebook_task: { notebook_path: "./nb.py" } }],
            },
          },
        },
      };

      const previewGraph = await extractBundleGraph(previewConfig, dir);
      expect(previewGraph.bundle?.label).toBe("settings-bundle");
      expect(previewGraph.bundle?.settings.file).toBe(path.join(dir, "databricks.yml"));
      expect(previewGraph.bundle?.settings.sections).toEqual([
        { title: "Cluster", rows: [{ label: "Cluster ID", value: "1111-root-cluster", yamlPath: "bundle.cluster_id" }] },
        { title: "Runs as", rows: [{ label: "User", value: "root@example.com", yamlPath: "run_as.user_name" }] },
        { title: "Presets", rows: [{ label: "Name prefix", value: "root_", yamlPath: "presets.name_prefix" }] },
      ]);

      // Target-validated CLI output: targets stripped, cluster_id promoted, compute tasks swapped, sql_task/condition_task untouched
      const targetCliOutput: ParsedBundleConfig = {
        bundle: { name: "settings-bundle", target: "prod", cluster_id: "2222-prod-cluster" },
        presets: { name_prefix: "prod_", pipelines_development: false },
        run_as: { service_principal_name: "sp-prod" },
        permissions: [{ group_name: "prod-ops", level: "CAN_MANAGE" }],
        resources: {
          jobs: {
            etl: {
              name: "etl",
              tasks: [
                {
                  task_key: "with_env",
                  existing_cluster_id: "2222-prod-cluster",
                  environment_key: "default",
                  spark_python_task: { python_file: "./nb.py" },
                },
                {
                  task_key: "sql",
                  sql_task: { warehouse_id: "wh-1" },
                },
                {
                  task_key: "branch",
                  condition_task: { op: "EQUAL_TO", left: "1", right: "1" },
                },
              ],
            },
          },
        },
      };

      const targetGraph = await extractBundleGraph(targetCliOutput, dir, { target: "prod" });
      expect(targetGraph.bundle?.settings.sections).toEqual([
        { title: "Cluster", rows: [{ label: "Cluster ID", value: "2222-prod-cluster", yamlPath: "bundle.cluster_id" }] },
        { title: "Runs as", rows: [{ label: "Service principal", value: "sp-prod", yamlPath: "run_as.service_principal_name" }] },
        { title: "Permissions", rows: [{ label: "prod-ops", value: "Can manage", yamlPath: "permissions[0]" }] },
        {
          title: "Presets",
          rows: [
            { label: "Name prefix", value: "prod_", yamlPath: "presets.name_prefix" },
            { label: "Pipelines development", value: "false", yamlPath: "presets.pipelines_development" },
          ],
        },
      ]);
      const computeEdges = targetGraph.edges
        .filter((e) => e.kind === "uses")
        .map((e) => [e.source, e.target]);
      expect(computeEdges).toContainEqual(["resources.jobs.etl.tasks.with_env", "cluster:2222-prod-cluster"]);
      expect(computeEdges).toContainEqual(["resources.jobs.etl.tasks.sql", "warehouse:wh-1"]);
      expect(computeEdges.some(([source]) => source === "resources.jobs.etl.tasks.branch")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("extracts python block when validateBundleWithDependencies recovers stdout under DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION=1", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dbi-python-restricted-"));
    try {
      writeFileSync(
        path.join(dir, "databricks.yml"),
        [
          "bundle:",
          "  name: py-bundle",
          "python:",
          "  venv_path: .venv",
          "  resources:",
          "    - resources.py:load_resources",
        ].join("\n"),
      );

      const cliStdout = JSON.stringify({
        bundle: { name: "py-bundle" },
        python: {
          venv_path: ".venv",
          resources: ["resources.py:load_resources"],
          mutators: ["mutators.py:mutate"],
        },
      });

      const validation = await validateBundleWithDependencies(dir, undefined, {
        resolveDatabricksCli: async () => ({ ok: true, candidate: "databricks", versionOutput: "v1.30.0" }),
        execFileAsync: async (_file, _args, options) => {
          expect(options?.env?.DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION).toBe("1");
          const error = Object.assign(new Error("Command failed"), {
            code: 1,
            stdout: cliStdout,
            stderr: "Error: running python code is not allowed when DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION is set\n",
          });
          throw error;
        },
      });

      expect(validation.ok).toBe(true);
      if (!validation.ok) return;

      const graph = await extractBundleGraph(validation.data, dir);
      expect(graph.bundle?.settings.sections).toEqual([
        {
          title: "Python",
          rows: [
            { label: "Virtual environment", value: ".venv", yamlPath: "python.venv_path" },
            { label: "Resources", value: "1", lines: ["resources.py:load_resources"], yamlPath: "python.resources" },
            { label: "Mutators", value: "1", lines: ["mutators.py:mutate"], yamlPath: "python.mutators" },
          ],
        },
      ]);
      assertAllRowsHaveYamlPath(graph.bundle!.settings);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
