import { afterAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildJobUses } from "../../../bundle/jobUses.js";
import { buildBundleOverview } from "../../../bundle/bundleOverview.js";
import { taskRuntimeSecrets } from "../../../bundle/runtimeSecrets.js";

// Expected answers: the joining rule from issue 535, with Databricks' parameter order (a job
// parameter wins over a task parameter of the same name, docs.databricks.com/aws/en/jobs/job-parameters).
// The structural preview, `bundle validate --target __bundle_inspector_probe__` on CLI v1.27.0,
// returns this fixture's YAML unchanged, `${var.scope}` included, so the YAML stands in for it.
const bundleRoot = path.resolve(__dirname, "../../fixtures/runtime-secrets");
const JOB = "resources.jobs.runtime_secrets";

function fixtureConfig(fill?: Record<string, string>): ParsedBundleConfig {
  let text = readFileSync(path.join(bundleRoot, "resources/job.yml"), "utf8");
  // A picked target: the CLI fills variables in its output, as `bundle validate -t dev` did here.
  for (const [from, to] of Object.entries(fill ?? {})) text = text.replaceAll(from, to);
  const parsed = parse(text) as { resources: ParsedBundleConfig["resources"] };
  return { bundle: { name: "runtime_secrets" }, include: ["resources/job.yml"], resources: parsed.resources } as ParsedBundleConfig;
}

async function uses(fill?: Record<string, string>) {
  const config = fixtureConfig(fill);
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
  const secrets = buildJobUses(graph, JOB).filter((item) => item.kind === "secret_scope");
  return { graph, secrets: secrets.map((item) => `${item.label} [${item.source}] ${item.taskNames.join(",")}${item.byDefault ? " by default" : ""}`) };
}

describe("secret scopes set at run time (issue 535)", () => {
  test("structural preview: unknown scopes are never joined, except through one job parameter", async () => {
    expect((await uses()).secrets).toEqual([
      "billing-kv [workspace] e_literal by default",
      "From job parameter shared_scope [runtime] c_shared,d_shared",
      "From parameter task_scope [runtime] f_variable",
      "Set at run time [runtime] a_built",
      "Set at run time [runtime] b_built",
    ]);
  });

  test("a picked target fills the variable: the scope joins the bundle's own, by default", async () => {
    expect((await uses({ "${var.scope}": "app-dev-kv" })).secrets).toEqual([
      "app-dev-kv [bundle] c_shared,d_shared,f_variable by default",
      "billing-kv [workspace] e_literal by default",
      "Set at run time [runtime] a_built",
      "Set at run time [runtime] b_built",
    ]);
  });

  test("the overview lists unknown scopes in the job's details and draws no box for them", async () => {
    const { graph } = await uses();
    const overview = buildBundleOverview(graph, []);
    const job = overview.groups.flatMap((group) => group.items).find((item) => item.id === JOB)!;
    expect(job.runtimeSecrets).toEqual([
      { label: "From job parameter shared_scope", taskNames: ["c_shared", "d_shared"] },
      { label: "From parameter task_scope", taskNames: ["f_variable"] },
      { label: "Set at run time", taskNames: ["a_built"] },
      { label: "Set at run time", taskNames: ["b_built"] },
    ]);
    const boxes = overview.groups.flatMap((group) => group.items.map((item) => item.label));
    expect(boxes.filter((label) => /run time|parameter/.test(label))).toEqual([]);
    // The scope a task parameter gives by default is a real box, linked to its job.
    expect(overview.links.some((link) => link.from === JOB && link.to === "secret:billing-kv")).toBe(true);
  });
});

describe("scope names given by a parameter (issue 535)", () => {
  test("a parameter that gives a scope's resource key, not its name, gets the name warning", async () => {
    const { buildInspectorIssues } = await import("../../../bundle/issues.js");
    // e_literal's parameter set to "app", the key of the scope named app-dev-kv.
    const config = fixtureConfig({ "billing-kv": "app" });
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
    const found = buildInspectorIssues(graph, config, [], bundleRoot)
      .filter((issue) => issue.kind === "secret_scope_name_mismatch")
      .map((issue) => `${issue.taskName}: ${issue.title} @ ${path.basename(issue.file ?? "")}:${issue.line}`);
    expect(found).toEqual(['e_literal: Secret scope "app" may not exist. Did you mean "app-dev-kv"? @ task_scope.py:2']);
  });
});

describe("for_each_task and job parameter overrides (#591)", () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  function createTempBundle(files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(tmpdir(), "dbi-591-"));
    tempDirs.push(dir);
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(path.join(dir, name), content, "utf8");
    }
    return dir;
  }

  test("resolves parameter-driven secret scopes inside for_each_task inner notebook tasks", async () => {
    const dir = createTempBundle({
      "nb.py": [
        "# Databricks notebook source",
        's = dbutils.widgets.get("target_scope")',
        'val = dbutils.secrets.get(scope=s, key="api-key")',
      ].join("\n"),
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "for_each_secrets" },
      resources: {
        secret_scopes: { primary: { name: "billing-kv" } },
        jobs: {
          j: {
            name: "j",
            parameters: [{ name: "job_scope", default: "job-kv" }],
            tasks: [
              {
                task_key: "loop_literal",
                for_each_task: Object.assign(
                  { inputs: '["a", "b"]' },
                  {
                    task: {
                      task_key: "inner_literal",
                      notebook_task: Object.assign(
                        { notebook_path: "./nb.py" },
                        { base_parameters: { target_scope: "billing-kv" } },
                      ),
                    },
                  },
                ),
              },
              {
                task_key: "loop_template",
                for_each_task: Object.assign(
                  { inputs: '["a"]' },
                  {
                    task: {
                      task_key: "inner_template",
                      notebook_task: Object.assign(
                        { notebook_path: "./nb.py" },
                        { base_parameters: { target_scope: "{{job.parameters.job_scope}}" } },
                      ),
                    },
                  },
                ),
              },
              {
                task_key: "loop_input",
                for_each_task: Object.assign(
                  { inputs: '["kv1", "kv2"]' },
                  {
                    task: {
                      task_key: "inner_input",
                      notebook_task: Object.assign(
                        { notebook_path: "./nb.py" },
                        { base_parameters: { target_scope: "{{input}}" } },
                      ),
                    },
                  },
                ),
              },
            ],
          },
        },
      },
    };

    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, dir));
    const secrets = buildJobUses(graph, "resources.jobs.j")
      .filter((item) => item.kind === "secret_scope")
      .map((item) => `${item.label} [${item.source}] ${item.taskNames.join(",")}${item.byDefault ? " by default" : ""}`);

    expect(secrets).toEqual([
      "billing-kv [bundle] loop_literal by default",
      "job-kv [workspace] loop_template by default",
      "From parameter target_scope [runtime] loop_input",
    ]);
  });

  test("uses effectiveValue over value for {{job.parameters.*}} overrides and keeps empty effectiveValue falsy", async () => {
    const dir = createTempBundle({
      "nb.py": [
        "# Databricks notebook source",
        's = dbutils.widgets.get("target_scope")',
        'val = dbutils.secrets.get(scope=s, key="api-key")',
      ].join("\n"),
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "job_param_override_secrets" },
      resources: {
        jobs: {
          j: {
            name: "j",
            parameters: [
              { name: "filled_scope", default: "prod-kv" },
              { name: "empty_scope", default: "" },
              { name: "unset_scope" },
              { name: "target_scope", default: "" },
            ],
            tasks: [
              {
                task_key: "via_filled_template",
                notebook_task: Object.assign(
                  { notebook_path: "./nb.py" },
                  { base_parameters: { target_scope: "{{job.parameters.filled_scope}}" } },
                ),
              },
              {
                task_key: "via_empty_template",
                notebook_task: Object.assign(
                  { notebook_path: "./nb.py" },
                  { base_parameters: { target_scope: "{{job.parameters.empty_scope}}" } },
                ),
              },
              {
                task_key: "via_unset_template",
                notebook_task: Object.assign(
                  { notebook_path: "./nb.py" },
                  { base_parameters: { target_scope: "{{job.parameters.unset_scope}}" } },
                ),
              },
              {
                task_key: "shadowed_empty_default",
                notebook_task: Object.assign(
                  { notebook_path: "./nb.py" },
                  { base_parameters: { target_scope: "ignored-kv" } },
                ),
              },
            ],
          },
        },
      },
    };

    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, dir));
    // Remove job-level `target_scope` from tasks 1-3 in a dedicated graph check vs direct taskRuntimeSecrets:
    // Here `target_scope` is a job parameter with `default: ""`, so every task gets `From job parameter target_scope [runtime]`!
    const allWithSameNameJobParam = buildJobUses(graph, "resources.jobs.j")
      .filter((item) => item.kind === "secret_scope")
      .map((item) => `${item.label} [${item.source}] ${item.taskNames.join(",")}`);
    expect(allWithSameNameJobParam).toEqual([
      "From job parameter target_scope [runtime] via_filled_template,via_empty_template,via_unset_template,shadowed_empty_default",
    ]);

    // Without a same-name job parameter, `{{job.parameters.*}}` templates resolve through `effectiveValue`!
    const configDistinctNames: ParsedBundleConfig = {
      bundle: { name: "job_param_template_secrets" },
      resources: {
        jobs: {
          j: {
            name: "j",
            parameters: [
              { name: "filled_scope", default: "prod-kv" },
              { name: "empty_scope", default: "" },
              { name: "unset_scope" },
            ],
            tasks: [
              {
                task_key: "via_filled_template",
                notebook_task: Object.assign(
                  { notebook_path: "./nb.py" },
                  { base_parameters: { target_scope: "{{job.parameters.filled_scope}}" } },
                ),
              },
              {
                task_key: "via_empty_template",
                notebook_task: Object.assign(
                  { notebook_path: "./nb.py" },
                  { base_parameters: { target_scope: "{{job.parameters.empty_scope}}" } },
                ),
              },
              {
                task_key: "via_unset_template",
                notebook_task: Object.assign(
                  { notebook_path: "./nb.py" },
                  { base_parameters: { target_scope: "{{job.parameters.unset_scope}}" } },
                ),
              },
            ],
          },
        },
      },
    };

    const graph2 = await enrichGraphWithFileContent(await extractBundleGraph(configDistinctNames, dir));
    const distinctSecrets = buildJobUses(graph2, "resources.jobs.j")
      .filter((item) => item.kind === "secret_scope")
      .map((item) => `${item.label} [${item.source}] ${item.taskNames.join(",")}${item.byDefault ? " by default" : ""}`);
    expect(distinctSecrets).toEqual([
      "prod-kv [workspace] via_filled_template by default",
      "From parameter target_scope [runtime] via_empty_template",
      "From parameter target_scope [runtime] via_unset_template",
    ]);
  });

  test("taskRuntimeSecrets directly handles nestedTask, effectiveValue, and empty effectiveValue", () => {
    const graph = {
      nodes: [
        {
          id: "file:/b/nb.py",
          nodeType: "file",
          data: { resolvedPath: "/b/nb.py", referenceType: "notebook" },
          codeFacts: { runtimeSecrets: [{ line: 3, parameter: "scope_param" }] },
        },
        {
          id: "t_nested",
          nodeType: "task",
          taskData: {
            taskParameterReferences: [],
            nestedTask: {
              taskParameterReferences: [{ name: "scope_param", value: "{{job.parameters.s}}", effectiveValue: "nested-kv" }],
            },
          },
        },
        {
          id: "t_empty_effective",
          nodeType: "task",
          taskData: {
            taskParameterReferences: [{ name: "scope_param", value: "stale-kv", effectiveValue: "" }],
          },
        },
        {
          id: "t_value_fallback",
          nodeType: "task",
          taskData: {
            taskParameterReferences: [{ name: "scope_param", value: "fallback-kv" }],
          },
        },
      ],
      edges: [
        { source: "t_nested", target: "file:/b/nb.py", kind: "references" },
        { source: "t_empty_effective", target: "file:/b/nb.py", kind: "references" },
        { source: "t_value_fallback", target: "file:/b/nb.py", kind: "references" },
      ],
    };

    expect(taskRuntimeSecrets(graph, "t_nested")).toEqual([
      { taskId: "t_nested", file: "/b/nb.py", line: 3, parameter: "scope_param", scope: "nested-kv" },
    ]);
    expect(taskRuntimeSecrets(graph, "t_empty_effective")).toEqual([
      { taskId: "t_empty_effective", file: "/b/nb.py", line: 3, parameter: "scope_param" },
    ]);
    expect(taskRuntimeSecrets(graph, "t_value_fallback")).toEqual([
      { taskId: "t_value_fallback", file: "/b/nb.py", line: 3, parameter: "scope_param", scope: "fallback-kv" },
    ]);
  });
});
