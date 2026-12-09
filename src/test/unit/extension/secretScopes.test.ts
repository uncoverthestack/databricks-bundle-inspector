import { afterAll, beforeAll, describe, test, expect } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  findClusterSecretReferences,
  matchSecretScope,
} from "../../../bundle/resources/secretScope.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { extractBundleGraph, type BundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";

const scopes = [
  { id: "resources.secret_scopes.app_scope", resourceKey: "app_scope", name: "app-secrets" },
];

describe("matchSecretScope", () => {
  test("matches a bundle scope by its name", () => {
    expect(matchSecretScope("app-secrets", scopes)).toEqual({
      nodeId: "resources.secret_scopes.app_scope",
    });
  });

  test("flags a use of the resource key, which is not a real scope name", () => {
    expect(matchSecretScope("app_scope", scopes)).toEqual({
      nodeId: "secret:app_scope",
      resourceKeyMisuse: { resourceId: "resources.secret_scopes.app_scope", scopeName: "app-secrets" },
    });
  });

  test("treats any other name as a scope outside the bundle", () => {
    expect(matchSecretScope("shared-team-scope", scopes)).toEqual({
      nodeId: "secret:shared-team-scope",
    });
  });

  test("a scope whose key and name are the same matches by name", () => {
    expect(
      matchSecretScope("same", [{ id: "resources.secret_scopes.same", resourceKey: "same", name: "same" }]),
    ).toEqual({ nodeId: "resources.secret_scopes.same" });
  });

  test("matches scope names and resource keys case-insensitively, preferring name over key (#605)", () => {
    const mixedScopes = [
      { id: "resources.secret_scopes.app_scope", resourceKey: "App_Scope", name: "App-Secrets" },
      { id: "resources.secret_scopes.other", resourceKey: "other_key", name: "app_scope" },
    ];
    expect(matchSecretScope("APP-SECRETS", mixedScopes)).toEqual({
      nodeId: "resources.secret_scopes.app_scope",
    });
    expect(matchSecretScope("APP_SCOPE", mixedScopes)).toEqual({
      nodeId: "resources.secret_scopes.other",
    });
    expect(
      matchSecretScope("APP_SCOPE", [
        { id: "resources.secret_scopes.app_scope", resourceKey: "App_Scope", name: "App-Secrets" },
      ]),
    ).toEqual({
      nodeId: "secret:app_scope",
      resourceKeyMisuse: { resourceId: "resources.secret_scopes.app_scope", scopeName: "App-Secrets" },
    });
    expect(matchSecretScope("Shared-Team-Scope", mixedScopes)).toEqual({
      nodeId: "secret:shared-team-scope",
    });
    // A workspace scope read in two spellings is one scope, so one node.
    expect(matchSecretScope("shared-team-scope", mixedScopes).nodeId).toBe(
      matchSecretScope("SHARED-TEAM-SCOPE", mixedScopes).nodeId,
    );
  });
});

describe("case-insensitive secret scope matching in graph and issues (#605)", () => {
  test("matches mixed-case scope name without false mismatch and flags mixed-case resource key", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "bdi-secret-case-"));
    try {
      writeFileSync(
        path.join(root, "nb.py"),
        [
          "# Databricks notebook source",
          'ok = dbutils.secrets.get(scope="APP-SECRETS", key="a")',
          'bad = dbutils.secrets.get(scope="APP_SCOPE", key="b")',
        ].join("\n"),
      );
      const config: ParsedBundleConfig = {
        bundle: { name: "case-bundle" },
        resources: {
          secret_scopes: { app_scope: { name: "App-Secrets" } },
          jobs: {
            j: {
              name: "j",
              tasks: [
                {
                  task_key: "t",
                  notebook_task: { notebook_path: "./nb.py" },
                  new_cluster: {
                    spark_version: "15.4.x-scala2.12",
                    spark_env_vars: { OK: "{{secrets/app-secrets/c}}", BAD: "{{secrets/App_Scope/d}}" },
                  },
                },
              ],
            },
          },
        },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
      const scopeNode = graph.nodes.find((node) => node.id === "resources.secret_scopes.app_scope");
      expect(scopeNode?.displayName).toBe("App-Secrets");

      // Both notebook and cluster references to App-Secrets (any case) link to the bundle scope node.
      const bundleScopeEdges = graph.edges.filter((edge) => edge.target === "resources.secret_scopes.app_scope");
      expect(bundleScopeEdges).toHaveLength(2);

      // Resource key used in any casing triggers secret_scope_name_mismatch preserving original casing.
      const mismatches = buildInspectorIssues(graph, config, [], root).filter(
        (issue) => issue.kind === "secret_scope_name_mismatch",
      );
      expect(mismatches.map((issue) => ({ title: issue.title, yamlPath: issue.yamlPath, line: issue.line }))).toEqual([
        {
          title: 'Secret scope "App_Scope" may not exist. Did you mean "App-Secrets"?',
          yamlPath: "resources.jobs.j.tasks[0].new_cluster.spark_env_vars.BAD",
          line: undefined,
        },
        {
          title: 'Secret scope "APP_SCOPE" may not exist. Did you mean "App-Secrets"?',
          yamlPath: undefined,
          line: 3,
        },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("findClusterSecretReferences", () => {
  test("finds {{secrets/scope/key}} in spark_conf and spark_env_vars", () => {
    expect(
      findClusterSecretReferences({
        spark_conf: {
          "spark.hadoop.fs.azure.account.key": "{{secrets/conf-scope/storage_key}}",
          "spark.plain": "not a secret",
        },
        spark_env_vars: {
          DB_PASSWORD: "{{ secrets/env-scope/db_password }}",
          JDBC_URL: "jdbc:x?user={{secrets/env-scope/user}}&pw={{secrets/env-scope/pw}}",
        },
        custom_tags: { owner: "{{secrets/ignored/not-a-spark-setting}}" },
      }),
    ).toEqual([
      { scope: "conf-scope", key: "storage_key", path: "spark_conf.spark.hadoop.fs.azure.account.key" },
      { scope: "env-scope", key: "db_password", path: "spark_env_vars.DB_PASSWORD" },
      { scope: "env-scope", key: "user", path: "spark_env_vars.JDBC_URL" },
      { scope: "env-scope", key: "pw", path: "spark_env_vars.JDBC_URL" },
    ]);
  });

  test("ignores a missing or malformed cluster spec", () => {
    expect(findClusterSecretReferences(undefined)).toEqual([]);
    expect(findClusterSecretReferences({ spark_env_vars: "x" })).toEqual([]);
  });
});

describe("secret scope name warning", () => {
  test("warns at the code line where the resource key is used, owned by the task", () => {
    const graph: BundleGraph = {
      nodes: [
        { id: "resources.jobs.j.tasks.t", kind: "notebook", nodeType: "task", displayName: "t", data: {} },
        { id: "file:/b/src/nb.py", kind: "file", nodeType: "file", displayName: "nb.py", data: {} },
        {
          id: "secret:app_scope",
          kind: "secret_scope",
          nodeType: "secret_scope",
          displayName: "app_scope",
          data: {
            scope: "app_scope",
            resourceKeyMisuse: { resourceId: "resources.secret_scopes.app_scope", scopeName: "app-secrets" },
          },
        },
      ],
      edges: [
        { id: "e1", source: "resources.jobs.j.tasks.t", target: "file:/b/src/nb.py", kind: "references" },
        {
          id: "e2",
          source: "file:/b/src/nb.py",
          target: "secret:app_scope",
          kind: "references",
          data: { line: 2, key: "k", file: "/b/src/nb.py" },
        },
      ],
    };

    expect(buildInspectorIssues(graph, { bundle: { name: "b" } }, [], "/b")).toEqual([
      {
        id: "secret-scope-name:secret:app_scope:/b/src/nb.py:2",
        severity: "warning",
        kind: "secret_scope_name_mismatch",
        title: 'Secret scope "app_scope" may not exist. Did you mean "app-secrets"?',
        taskId: "resources.jobs.j.tasks.t",
        taskName: "t",
        fixHint:
          '"app_scope" is the resource key of the bundle\'s secret scope named "app-secrets". Unless a scope called "app_scope" exists outside this bundle, use "app-secrets".',
        file: "/b/src/nb.py",
        line: 2,
      },
    ]);
  });
});

describe("a wrong secret scope on several lines of one notebook (#463)", () => {
  let root: string;
  let graph: BundleGraph;

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "bdi-secret-lines-"));
    writeFileSync(
      path.join(root, "nb.py"),
      [
        "# Databricks notebook source",
        'a = dbutils.secrets.get(scope="kv", key="a")',
        'b = dbutils.secrets.get("kv", "b")',
        'c = dbutils.secrets.get(scope="real-scope-name", key="c")',
        'd = dbutils.secrets.get(scope="kv", key="d")',
      ].join("\n"),
    );
    const config = {
      bundle: { name: "b" },
      resources: {
        secret_scopes: { kv: { name: "real-scope-name" } },
        jobs: { j: { name: "j", tasks: [{ task_key: "t", notebook_task: { notebook_path: "./nb.py" } }] } },
      },
    } as unknown as ParsedBundleConfig;
    graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("each line that uses the resource key gets its own warning", () => {
    const issues = buildInspectorIssues(graph, { bundle: { name: "b" } } as ParsedBundleConfig, [], root).filter(
      (issue) => issue.kind === "secret_scope_name_mismatch",
    );
    expect(issues.map((issue) => [issue.line, issue.taskName])).toEqual([
      [2, "t"],
      [3, "t"],
      [5, "t"],
    ]);
  });

  test("the graph still links the notebook to the scope once", () => {
    const toScope = graph.edges.filter(
      (edge) => edge.source.startsWith("file:") && graph.nodes.find((node) => node.id === edge.target)?.nodeType === "secret_scope",
    );
    expect(toScope.map((edge) => edge.data?.lines)).toEqual([[2, 3, 5], [4]]);
  });
});

describe("a secret scope named by a variable, in the structural preview (#959)", () => {
  async function run(variable: Record<string, unknown>, reads: string[]) {
    const root = mkdtempSync(path.join(os.tmpdir(), "bdi-secret-var-"));
    try {
      writeFileSync(
        path.join(root, "nb.py"),
        ["# Databricks notebook source", ...reads.map((scope, index) => `v${index} = dbutils.secrets.get("${scope}", "token")`)].join("\n"),
      );
      const config: ParsedBundleConfig = {
        bundle: { name: "var-scope", target: "__bundle_inspector_probe__" },
        variables: { scope_name: variable },
        resources: {
          secret_scopes: { app: { name: "${var.scope_name}" } },
          jobs: { j: { name: "j", tasks: [{ task_key: "t", notebook_task: { notebook_path: "./nb.py" } }] } },
        },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
      const titles = buildInspectorIssues(graph, config, [], root)
        .filter((issue) => issue.kind === "secret_scope_name_mismatch")
        .map((issue) => issue.title);
      const targets = graph.edges.filter((edge) => edge.source.startsWith("file:")).map((edge) => edge.target).sort();
      return { titles, targets };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  test("a read of the filled-in name links to the bundle's scope, with no warning", async () => {
    expect(await run({ default: "app" }, ["app"])).toEqual({ titles: [], targets: ["resources.secret_scopes.app"] });
    expect(await run({ default: "real-scope" }, ["real-scope"])).toEqual({ titles: [], targets: ["resources.secret_scopes.app"] });
  });

  test("a read of the key suggests the filled-in name, not the expression", async () => {
    expect((await run({ default: "real-scope" }, ["app"])).titles).toEqual([
      'Secret scope "app" may not exist. Did you mean "real-scope"?',
    ]);
  });

  test("near miss (secret_scope_name_mismatch): a name that can't be filled in gives no warning", async () => {
    expect((await run({ description: "set at deploy" }, ["app"])).titles).toEqual([]);
  });
});
