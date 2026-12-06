import { describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { buildJobUses, jobUsesIndex } from "../../../bundle/jobUses.js";
import { detectSecretInNotebook } from "../../../bundle/taskFileDetections.js";

// Hand-worked cases: which notebook parameter a secret's scope comes from (issue 535). A name
// is traced only when the file shows its value plainly; anything else stays unknown.
async function scopes(code: string): Promise<string[]> {
  const dir = mkdtempSync(path.join(tmpdir(), "runtime-secret-"));
  try {
    const file = path.join(dir, "nb.py");
    writeFileSync(file, `# Databricks notebook source\n${code}\n`);
    return (await detectSecretInNotebook(file)).map((d) => d.scope ?? (d.scopeParameter ? `param:${d.scopeParameter}` : "unknown"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the parameter a secret's scope comes from", () => {
  test.each([
    ['dbutils.secrets.get(scope="kv", key="pw")', ["kv"]],
    ['dbutils.secrets.get(scope=dbutils.widgets.get("env_scope"), key="pw")', ["param:env_scope"]],
    ['dbutils.secrets.get(dbutils.widgets.get("env_scope"), "pw")', ["param:env_scope"]],
    ['dbutils.secrets.get(dbutils.widgets.getArgument("env_scope"), "pw")', ["param:env_scope"]],
    ['s = dbutils.widgets.get("env_scope")\ndbutils.secrets.get(scope=s, key="pw")', ["param:env_scope"]],
    ['w = dbutils.widgets\ns = w.get("env_scope")\ndbutils.secrets.get(s, "pw")', ["param:env_scope"]],
    // Not plain: changed after reading, set twice, built, or a function's own argument.
    ['s = dbutils.widgets.get("env_scope").strip()\ndbutils.secrets.get(s, "pw")', ["unknown"]],
    ['s = dbutils.widgets.get("a")\ns = dbutils.widgets.get("b")\ndbutils.secrets.get(s, "pw")', ["unknown"]],
    ['s = dbutils.widgets.get("a")\ns += "-kv"\ndbutils.secrets.get(s, "pw")', ["unknown"]],
    ['team = dbutils.widgets.get("team")\ndbutils.secrets.get(f"{team}-kv", "pw")', ["unknown"]],
    ['s = dbutils.widgets.get("a")\ndef read(s):\n    return dbutils.secrets.get(s, "pw")', ["unknown"]],
    ['s = dbutils.widgets.get("a")\nfor s in ["x", "y"]:\n    dbutils.secrets.get(s, "pw")', ["unknown"]],
    ['s = dbutils.widgets.get("a")\nwith open("f") as s:\n    dbutils.secrets.get(s, "pw")', ["unknown"]],
    ['dbutils.secrets.get(scope=get_scope(), key="pw")', ["unknown"]],
    ['dbutils.secrets.get(scope=dbutils.widgets.get(name), key="pw")', ["unknown"]],
  ])("%s", async (code, expected) => {
    expect(await scopes(code)).toEqual(expected);
  });
});

describe("tuple targets", () => {
  test("a name unpacked from a tuple is unknown; a keyword argument is not a tuple", async () => {
    expect(await scopes('s = dbutils.widgets.get("a")\ns, t = 1, 2\ndbutils.secrets.get(s, "pw")')).toEqual(["unknown"]);
    expect(await scopes('s = dbutils.widgets.get("a")\nprint(x, s, y)\ndbutils.secrets.get(scope=s, key="pw")')).toEqual(["param:a"]);
  });
});

describe("case-insensitive parameter-driven secret scope matching (#605)", () => {
  test("matches bundle scopes case-insensitively in jobUses and secretScopeNameIssues while preserving display casing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "runtime-secret-case-"));
    try {
      const nbFile = path.join(dir, "nb.py");
      writeFileSync(
        nbFile,
        [
          "# Databricks notebook source",
          's = dbutils.widgets.get("scope_param")',
          'val = dbutils.secrets.get(scope=s, key="api-key")',
        ].join("\n"),
        "utf8",
      );
      const config: ParsedBundleConfig = {
        bundle: { name: "runtime-secret-case" },
        resources: {
          secret_scopes: {
            app_scope: { name: "App-Secrets" },
            same_scope: { name: "SAME" },
          },
          jobs: {
            j: {
              name: "j",
              tasks: [
                {
                  task_key: "by_name",
                  notebook_task: Object.assign(
                    { notebook_path: "./nb.py" },
                    { base_parameters: { scope_param: "app-secrets" } },
                  ),
                },
                {
                  task_key: "same_name_and_key",
                  notebook_task: Object.assign(
                    { notebook_path: "./nb.py" },
                    { base_parameters: { scope_param: "same" } },
                  ),
                },
                {
                  task_key: "by_key",
                  notebook_task: Object.assign(
                    { notebook_path: "./nb.py" },
                    { base_parameters: { scope_param: "APP_SCOPE" } },
                  ),
                },
                {
                  task_key: "workspace_scope",
                  notebook_task: Object.assign(
                    { notebook_path: "./nb.py" },
                    { base_parameters: { scope_param: "Team-Workspace-Scope" } },
                  ),
                },
                {
                  // The same workspace scope in another spelling: one row, not two.
                  task_key: "workspace_scope_lower",
                  notebook_task: Object.assign(
                    { notebook_path: "./nb.py" },
                    { base_parameters: { scope_param: "team-workspace-scope" } },
                  ),
                },
              ],
            },
          },
        },
      };

      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, dir));
      const index = jobUsesIndex(graph);
      expect(index.ownScopeByName.get("app-secrets")?.id).toBe("resources.secret_scopes.app_scope");
      expect(index.ownScopeByName.get("same")?.id).toBe("resources.secret_scopes.same_scope");

      const secretUses = buildJobUses(graph, "resources.jobs.j", undefined, index).filter(
        (item) => item.kind === "secret_scope",
      );
      expect(secretUses).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "resources.secret_scopes.app_scope",
            label: "App-Secrets",
            source: "bundle",
            taskNames: ["by_name"],
          }),
          expect.objectContaining({
            id: "resources.secret_scopes.same_scope",
            label: "SAME",
            source: "bundle",
            taskNames: ["same_name_and_key"],
          }),
          expect.objectContaining({
            id: "secret:app_scope",
            label: "APP_SCOPE",
            source: "workspace",
            taskNames: ["by_key"],
          }),
          expect.objectContaining({
            id: "secret:team-workspace-scope",
            label: "Team-Workspace-Scope",
            source: "workspace",
            taskNames: ["workspace_scope", "workspace_scope_lower"],
          }),
        ]),
      );
      expect(secretUses).toHaveLength(4);

      const issues = buildInspectorIssues(graph, config, [], dir).filter(
        (issue) => issue.kind === "secret_scope_name_mismatch",
      );
      expect(issues).toEqual([
        expect.objectContaining({
          taskId: "resources.jobs.j.tasks.by_key",
          taskName: "by_key",
          title: 'Secret scope "APP_SCOPE" may not exist. Did you mean "App-Secrets"?',
          file: nbFile,
          line: 3,
        }),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
