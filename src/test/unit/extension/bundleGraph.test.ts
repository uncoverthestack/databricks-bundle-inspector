import { describe, test, expect } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  extractBundleGraph,
  extractResourceNodes,
} from "../../../bundle/graph/bundleGraph.js";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

function createParsedBundle(): ParsedBundleConfig {
  return {
    bundle: {
      name: "demo-bundle",
    },
    resources: {
      jobs: {
        ingest_job: {
          name: "Ingest Job",
          trigger: {
            periodic: {
              interval: 2,
              unit: "DAYS",
            },
          },
          run_as: {
            service_principal_name: "spn-demo",
          },
          parameters: [
            { name: "env", default: "${var.env}" },
            { name: "limit", default: "25" },
          ],
          tasks: [
            {
              task_key: "extract",
              notebook_task: {
                notebook_path: "/Workspace/extract",
                base_parameters: {
                  env: "prod",
                  batch: 10,
                },
              } as { notebook_path?: string } & {
                base_parameters?: Record<string, unknown>;
              },
              job_cluster_key: "etl-cluster",
            },
            {
              task_key: "load",
              depends_on: [{ task_key: "extract" }],
              sql_task: {
                file: {
                  path: "queries/load.sql",
                },
                warehouse_id: "0123456789",
                base_parameters: {
                  mode: "append",
                },
              } as {
                file?: { path?: string };
                warehouse_id?: string;
                base_parameters?: Record<string, unknown>;
              },
            },
          ],
        },
      },
      pipelines: {
        bronze_pipeline: {
          name: "Bronze Pipeline",
        },
      },
    },
  };
}

describe("extractResourceNodes", () => {
  test("returns jobs and non-job resources", () => {
    const nodes = extractResourceNodes(createParsedBundle());

    expect(nodes).toHaveLength(2);
    expect(nodes.map((node) => node.id).sort()).toEqual([
      "resources.jobs.ingest_job",
      "resources.pipelines.bronze_pipeline",
    ]);
  });
});

describe("extractBundleGraph", () => {
  test("creates job, task, resource, and dependency nodes", async () => {
    const graph = await extractBundleGraph(createParsedBundle());

    expect(graph.nodes).toHaveLength(4);
    expect(graph.edges).toHaveLength(3);

    const jobNode = graph.nodes.find(
      (node) => node.id === "resources.jobs.ingest_job",
    );
    expect(jobNode).toBeDefined();
    expect(jobNode?.nodeType).toBe("job");
    expect(jobNode?.trigger).toBe("Every 2 days");
    expect(jobNode?.runAs).toBe("Service Principal / spn-demo");
    expect(jobNode?.compute).toEqual([
      { kind: "cluster", label: "etl-cluster", jobCluster: true },
      { kind: "sqlWarehouse", label: "0123456789" },
    ]);

    const extractTask = graph.nodes.find(
      (node) => node.id === "resources.jobs.ingest_job.tasks.extract",
    );
    expect(extractTask).toBeDefined();
    expect(extractTask?.taskTypeLabel).toBe("Notebook");
    expect(extractTask?.subtitle).toBe("/Workspace/extract");
    // Job parameters take precedence over task base_parameters.
    // Task entries appear first (in insertion order), then job-only entries are appended.
    expect(extractTask?.parameters).toEqual([
      { name: "env", value: "env", expression: "${var.env}" }, // job param overrides task "prod"
      { name: "batch", value: "10" },                          // task-only param
      { name: "limit", value: "25" },                          // job-only param
    ]);

    const loadTask = graph.nodes.find(
      (node) => node.id === "resources.jobs.ingest_job.tasks.load",
    );
    expect(loadTask).toBeDefined();
    expect(loadTask?.taskTypeLabel).toBe("SQL");
    expect(loadTask?.subtitle).toBe("queries/load.sql");
    expect(loadTask?.compute).toEqual([
      { kind: "sqlWarehouse", label: "0123456789" },
    ]);
    // Task-only param appears first, then job params (which also override matching task keys).
    expect(loadTask?.parameters).toEqual([
      { name: "mode", value: "append" },                       // task-only param
      { name: "env", value: "env", expression: "${var.env}" }, // job-only param
      { name: "limit", value: "25" },                          // job-only param
    ]);

    expect(
      graph.edges.some(
        (edge) =>
          edge.id ===
            "resources.jobs.ingest_job.tasks.extract->resources.jobs.ingest_job.tasks.load" &&
          edge.kind === "depends_on",
      ),
    ).toBe(true);

    const resourceNode = graph.nodes.find(
      (node) => node.id === "resources.pipelines.bronze_pipeline",
    );
    expect(resourceNode).toBeDefined();
    expect(resourceNode?.nodeType).toBe("resource");
    expect(resourceNode?.kind).toBe("pipeline");
  });

  test("includes the pause status and waits of legacy file triggers in the graph", async () => {
    const graph = await extractBundleGraph({ bundle: { name: "demo" }, resources: { jobs: {
      nightly: { trigger: { file_arrival: { url: "/Volumes/a/b/c", wait_after_last_change_seconds: 120 }, pause_status: "PAUSED" }, tasks: [] },
    } } }, "/tmp/bundle-root");
    const job = graph.nodes.find((node) => node.id === "resources.jobs.nightly");
    expect(job?.trigger).toBe("When new files arrive (paused) · /Volumes/a/b/c · Waits until no file activity for 2 minutes");
  });

  test("preserves the singular legacy periodic format in the exported graph", async () => {
    const graph = await extractBundleGraph({ bundle: { name: "demo" }, resources: { jobs: {
      nightly: { trigger: { periodic: { interval: 1, unit: "DAYS" }, pause_status: "PAUSED" }, tasks: [] },
    } } }, "/tmp/bundle-root");
    const job = graph.nodes.find((node) => node.id === "resources.jobs.nightly");
    expect(job?.trigger).toBe("Every 1 day (paused)");
    expect(job?.triggerWords?.short).toBe("Every day · Paused");
  });

  test("includes schedule pause status in job trigger summary", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        jobs: {
          scheduled_job: {
            name: "Scheduled Job",
            schedule: {
              quartz_cron_expression: "0 0 8 * * ?",
              timezone_id: "UTC",
              pause_status: "PAUSED",
            },
            tasks: [],
          },
        },
      },
    });

    const jobNode = graph.nodes.find(
      (node) => node.id === "resources.jobs.scheduled_job",
    );

    expect(jobNode?.trigger).toBe("Schedule: 0 0 8 * * ? (UTC) - PAUSED");
    expect(jobNode?.triggerTooltip).toContain("Status: PAUSED");
  });

  test("represents secret scope resources as first-class secret scope nodes", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        secret_scopes: {
          "jdbc-test": {
            initial_manage_principal: "users",
          },
        },
      },
    });

    const secretScopeNode = graph.nodes.find(
      (node) => node.id === "resources.secret_scopes.jdbc-test",
    );

    expect(secretScopeNode).toMatchObject({
      kind: "secret_scope",
      nodeType: "secret_scope",
      displayName: "jdbc-test",
      resourceGroup: "secret_scopes",
      resourceKey: "jdbc-test",
      data: {
        initial_manage_principal: "users",
      },
    });
  });

  test("preserves condition task dependency outcomes on edges", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        jobs: {
          conditional_job: {
            tasks: [
              {
                task_key: "check_score",
                condition_task: {
                  op: "GREATER_THAN",
                  left: "{{tasks.score.values.score}}",
                  right: "0.9",
                },
              },
              {
                task_key: "batch_predict",
                depends_on: [{ task_key: "check_score", outcome: "true" }],
                notebook_task: {
                  notebook_path: "/Workspace/batch_predict",
                },
              },
              {
                task_key: "retrain_model",
                depends_on: [{ task_key: "check_score", outcome: "false" }],
                notebook_task: {
                  notebook_path: "/Workspace/retrain_model",
                },
              },
            ],
          },
        },
      },
    });

    const trueEdge = graph.edges.find(
      (edge) =>
        edge.id ===
        "resources.jobs.conditional_job.tasks.check_score->resources.jobs.conditional_job.tasks.batch_predict[true]",
    );
    const falseEdge = graph.edges.find(
      (edge) =>
        edge.id ===
        "resources.jobs.conditional_job.tasks.check_score->resources.jobs.conditional_job.tasks.retrain_model[false]",
    );
    const conditionNode = graph.nodes.find(
      (node) =>
        node.id === "resources.jobs.conditional_job.tasks.check_score",
    );

    expect(conditionNode).toMatchObject({
      taskTypeLabel: "If/else",
      subtitle: "{{tasks.score.values.score}} > 0.9 - Greater than",
    });
    expect(trueEdge).toMatchObject({
      kind: "depends_on",
      data: { outcome: "true" },
    });
    expect(falseEdge).toMatchObject({
      kind: "depends_on",
      data: { outcome: "false" },
    });
  });

  test("keeps both lines when a task waits on both outcomes of one condition (#914)", async () => {
    const graph = await extractBundleGraph({
      bundle: { name: "demo-bundle" },
      resources: {
        jobs: {
          j: {
            tasks: [
              { task_key: "gate", condition_task: { op: "EQUAL_TO", left: "a", right: "a" } },
              {
                task_key: "down",
                depends_on: [
                  { task_key: "gate", outcome: "true" },
                  { task_key: "gate", outcome: "false" },
                ],
                notebook_task: { notebook_path: "/Workspace/down" },
              },
            ],
          },
        },
      },
    });
    const outcomes = graph.edges
      .filter((edge) => edge.kind === "depends_on" && edge.target === "resources.jobs.j.tasks.down")
      .map((edge) => edge.data?.outcome);
    expect(outcomes).toEqual(["true", "false"]);
  });

  test("keeps an outcome of spaces alone (#915)", async () => {
    const graph = await extractBundleGraph({
      bundle: { name: "demo-bundle" },
      resources: {
        jobs: {
          j: {
            tasks: [
              { task_key: "gate", condition_task: { op: "EQUAL_TO", left: "a", right: "a" } },
              { task_key: "down", depends_on: [{ task_key: "gate", outcome: "   " }], notebook_task: { notebook_path: "/Workspace/down" } },
            ],
          },
        },
      },
    });
    const edge = graph.edges.find((e) => e.kind === "depends_on" && e.target === "resources.jobs.j.tasks.down");
    expect(edge?.data?.outcome).toBe("   ");
  });

  test("keeps a wrongly spelled outcome as written (#915)", async () => {
    const graph = await extractBundleGraph({
      bundle: { name: "demo-bundle" },
      resources: {
        jobs: {
          j: {
            tasks: [
              { task_key: "gate", condition_task: { op: "EQUAL_TO", left: "a", right: "a" } },
              {
                task_key: "down",
                depends_on: [{ task_key: "gate", outcome: " False " }],
                notebook_task: { notebook_path: "/Workspace/down" },
              },
            ],
          },
        },
      },
    });
    const edge = graph.edges.find((e) => e.kind === "depends_on" && e.target === "resources.jobs.j.tasks.down");
    expect(edge?.data?.outcome).toBe(" False ");
  });

  test("formats Databricks condition task expression in the task subtitle", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        jobs: {
          repair_job: {
            tasks: [
              {
                task_key: "condition_task",
                condition_task: {
                  op: "LESS_THAN",
                  left: "{{job.repair_count}}",
                  right: "5",
                },
              },
            ],
          },
        },
      },
    });

    const conditionNode = graph.nodes.find(
      (node) =>
        node.id === "resources.jobs.repair_job.tasks.condition_task",
    );

    expect(conditionNode).toMatchObject({
      taskTypeLabel: "If/else",
      subtitle: "{{job.repair_count}} < 5 - Less than",
    });
  });

  test("renders empty-string right operand as quoted empty string", async () => {
    const graph = await extractBundleGraph({
      bundle: { name: "demo-bundle" },
      resources: {
        jobs: {
          empty_right_job: {
            tasks: [
              {
                task_key: "check_dataset",
                condition_task: {
                  op: "GREATER_THAN",
                  left: "{{job.parameters.dataset}}",
                  right: "",
                },
              },
            ],
          },
        },
      },
    });

    const conditionNode = graph.nodes.find(
      (node) => node.id === "resources.jobs.empty_right_job.tasks.check_dataset",
    );

    expect(conditionNode).toMatchObject({
      taskTypeLabel: "If/else",
      subtitle: `{{job.parameters.dataset}} > "" - Greater than`,
    });
  });

  test.each([
    ["EQUAL_TO", "==", "Equal to"],
    ["NOT_EQUAL", "!=", "Not equal"],
    ["GREATER_THAN", ">", "Greater than"],
    ["GREATER_THAN_OR_EQUAL", ">=", "Greater than or equal"],
    ["LESS_THAN", "<", "Less than"],
    ["LESS_THAN_OR_EQUAL", "<=", "Less than or equal"],
  ])(
    "formats condition operator %s with symbol and readable label",
    async (op, symbol, label) => {
      const graph = await extractBundleGraph({
        bundle: {
          name: "demo-bundle",
        },
        resources: {
          jobs: {
            condition_operator_job: {
              tasks: [
                {
                  task_key: "condition_task",
                  condition_task: {
                    op,
                    left: "{{job.repair_count}}",
                    right: "5",
                  },
                },
              ],
            },
          },
        },
      });

      const conditionNode = graph.nodes.find(
        (node) =>
          node.id ===
          "resources.jobs.condition_operator_job.tasks.condition_task",
      );

      expect(conditionNode?.subtitle).toBe(
        `{{job.repair_count}} ${symbol} 5 - ${label}`,
      );
    },
  );

  test.each([
    [" EQUAL_TO ", "a", "a", 'a " EQUAL_TO " a'],
    ["equal_to", "a", "a", 'a "equal_to" a'],
    ["EQUAL_TO", "a == b", "c", '"a == b" == c - Equal to'],
    ["EQUAL_TO", "a", "b == c", 'a == "b == c" - Equal to'],
    ["EQUAL_TO", "{{ job.parameters.x }}", "y", "{{ job.parameters.x }} == y - Equal to"],
    ["${var.op}", "a", "b", "a ${var.op} b"],
  ])("shows op %j with %j and %j apart, as deploy reads them (#929)", async (op, left, right, subtitle) => {
    const graph = await extractBundleGraph({
      bundle: { name: "demo-bundle" },
      resources: { jobs: { j: { tasks: [{ task_key: "c", condition_task: { op, left, right } }] } } },
    });
    expect(graph.nodes.find((node) => node.id === "resources.jobs.j.tasks.c")?.subtitle).toBe(subtitle);
  });

  test("ignores dependency outcomes when the dependency source is not a condition task", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        jobs: {
          invalid_outcome_job: {
            tasks: [
              {
                task_key: "extract",
                notebook_task: {
                  notebook_path: "/Workspace/extract",
                },
              },
              {
                task_key: "load",
                depends_on: [{ task_key: "extract", outcome: "true" }],
                notebook_task: {
                  notebook_path: "/Workspace/load",
                },
              },
            ],
          },
        },
      },
    });

    const edge = graph.edges.find(
      (item) =>
        item.id ===
        "resources.jobs.invalid_outcome_job.tasks.extract->resources.jobs.invalid_outcome_job.tasks.load",
    );

    expect(edge).toMatchObject({ kind: "depends_on" });
    expect(edge?.data).toBeUndefined();
  });

  test("falls back to default compute and generated task keys", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        jobs: {
          unnamed_job: {
            tasks: [
              {
                spark_python_task: {
                  python_file: "main.py",
                },
              },
            ],
          },
        },
      },
    });

    const jobNode = graph.nodes.find(
      (node) => node.id === "resources.jobs.unnamed_job",
    );
    expect(jobNode).toBeDefined();
    expect(jobNode?.compute).toEqual([
      { kind: "cluster", label: "Serverless / inherited compute" },
    ]);

    const generatedTask = graph.nodes.find(
      (node) => node.id === "resources.jobs.unnamed_job.tasks.task-1",
    );
    expect(generatedTask).toBeDefined();
    expect(generatedTask?.displayName).toBe("task-1");
    expect(generatedTask?.taskTypeLabel).toBe("Python script");
  });

  test("attaches job cluster details to job_cluster_key compute", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      variables: {
        node_type_id: { default: "Standard_DS3_v2" },
      },
      resources: {
        jobs: {
          validation_job: {
            job_clusters: [
              {
                job_cluster_key: "job_cluster",
                new_cluster: {
                  spark_version: "15.4.x-scala2.12",
                  node_type_id: "${var.node_type_id}",
                  data_security_mode: "USER_ISOLATION",
                  autoscale: {
                    min_workers: 1,
                    max_workers: 2,
                  },
                },
              },
            ],
            tasks: [
              {
                task_key: "validate",
                job_cluster_key: "job_cluster",
                notebook_task: {
                  notebook_path: "notebook.py",
                },
              },
            ],
          },
        },
      },
    });

    const task = graph.nodes.find(
      (node) => node.id === "resources.jobs.validation_job.tasks.validate",
    );

    expect(task?.compute).toEqual([
      {
        kind: "cluster",
        label: "job_cluster",
        jobCluster: true,
        details: [
          { label: "Spark", value: "15.4.x-scala2.12" },
          {
            label: "Node type",
            value: "node_type_id",
            expression: "${var.node_type_id}",
          },
          { label: "Autoscale", value: "1 - 2 workers" },
          { label: "Security", value: "USER_ISOLATION" },
        ],
      },
    ]);
  });

  test("attaches top-level cluster resource details to existing_cluster_id references", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        clusters: {
          shared_cluster: {
            spark_version: "15.4.x-scala2.12",
            node_type_id: "i3.xlarge",
            num_workers: 2,
            data_security_mode: "SINGLE_USER",
          },
        },
        jobs: {
          validation_job: {
            tasks: [
              {
                task_key: "validate",
                existing_cluster_id: "${resources.clusters.shared_cluster.id}",
                notebook_task: {
                  notebook_path: "notebook.py",
                },
              },
            ],
          },
        },
      },
    });

    const task = graph.nodes.find(
      (node) => node.id === "resources.jobs.validation_job.tasks.validate",
    );

    expect(task?.compute).toEqual([
      {
        kind: "cluster",
        label: "shared_cluster",
        expression: "${resources.clusters.shared_cluster.id}",
        details: [
          { label: "Spark", value: "15.4.x-scala2.12" },
          { label: "Node type", value: "i3.xlarge" },
          { label: "Workers", value: "2" },
          { label: "Security", value: "SINGLE_USER" },
        ],
      },
    ]);
  });

  test("attaches pipeline resource details to pipeline tasks", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        pipelines: {
          bronze_pipeline: {
            name: "Bronze Pipeline",
            catalog: "main",
            schema: "bronze",
            channel: "CURRENT",
            edition: "CORE",
            photon: true,
            clusters: [
              {
                label: "default",
                node_type_id: "i3.xlarge",
                autoscale: {
                  min_workers: 1,
                  max_workers: 3,
                },
              },
            ],
          },
        },
        jobs: {
          validation_job: {
            tasks: [
              {
                task_key: "run_pipeline",
                pipeline_task: {
                  pipeline_id: "${resources.pipelines.bronze_pipeline.id}",
                },
              },
            ],
          },
        },
      },
    });

    const task = graph.nodes.find(
      (node) => node.id === "resources.jobs.validation_job.tasks.run_pipeline",
    );

    expect(task?.compute).toEqual([
      {
        kind: "pipeline",
        label: "bronze_pipeline",
        expression: "${resources.pipelines.bronze_pipeline.id}",
        details: [
          { label: "Name", value: "Bronze Pipeline" },
          { label: "Catalog", value: "main" },
          { label: "Schema", value: "bronze" },
          { label: "Channel", value: "CURRENT" },
          { label: "Edition", value: "CORE" },
          { label: "Photon", value: "true" },
          { label: "Cluster", value: "default" },
          { label: "Node type", value: "i3.xlarge" },
          { label: "Autoscale", value: "1 - 3 workers" },
        ],
      },
    ]);
  });

  test("infers compute by Databricks task type", async () => {
    const graph = await extractBundleGraph({
      bundle: {
        name: "demo-bundle",
      },
      resources: {
        jobs: {
          compute_job: {
            tasks: [
              {
                task_key: "if_else",
                condition_task: {
                  op: "EQUAL_TO",
                  left: "a",
                  right: "b",
                },
              },
              {
                task_key: "pipeline",
                pipeline_task: {
                  pipeline_id: "pipeline-id",
                },
              },
              {
                task_key: "dashboard",
                dashboard_task: {
                  dashboard_id: "dashboard-id",
                  warehouse_id: "dashboard-warehouse",
                },
              },
              {
                task_key: "dbt",
                dbt_task: {
                  commands: ["dbt run"],
                  warehouse_id: "dbt-warehouse",
                },
              },
              {
                task_key: "sql_default",
                sql_task: {
                  file: {
                    path: "query.sql",
                  },
                },
              },
              {
                task_key: "jar",
                spark_jar_task: {
                  main_class_name: "com.acme.Main",
                },
              },
              {
                task_key: "wheel",
                python_wheel_task: {
                  package_name: "demo",
                },
              },
              {
                task_key: "notebook",
                notebook_task: {
                  notebook_path: "notebook.py",
                },
              },
            ],
          },
        },
      },
    });

    function taskCompute(taskKey: string) {
      return graph.nodes.find(
        (node) => node.id === `resources.jobs.compute_job.tasks.${taskKey}`,
      )?.compute;
    }

    expect(taskCompute("if_else")).toEqual([]);
    expect(taskCompute("pipeline")).toEqual([
      { kind: "cluster", label: "Serverless / inherited compute" },
    ]);
    expect(taskCompute("dashboard")).toEqual([
      { kind: "sqlWarehouse", label: "dashboard-warehouse" },
    ]);
    expect(taskCompute("dbt")).toEqual([
      { kind: "sqlWarehouse", label: "dbt-warehouse" },
    ]);
    expect(taskCompute("sql_default")).toEqual([
      { kind: "sqlWarehouse", label: "Serverless / inherited SQL warehouse" },
    ]);
    expect(taskCompute("jar")).toEqual([
      { kind: "cluster", label: "Serverless / inherited compute" },
    ]);
    expect(taskCompute("wheel")).toEqual([
      { kind: "cluster", label: "Serverless / inherited compute" },
    ]);
    expect(taskCompute("notebook")).toEqual([
      { kind: "cluster", label: "Serverless / inherited compute" },
    ]);
  });
});

describe("extractBundleGraph: task labels", () => {
  async function taskNodes(tasks: Array<Record<string, unknown>>) {
    const graph = await extractBundleGraph({
      bundle: { name: "demo-bundle" },
      resources: { jobs: { j: { name: "J", tasks } } },
    } as ParsedBundleConfig);
    return graph.nodes.filter((node) => node.nodeType === "task");
  }

  test("labels task types added to the bundle schema since 0.1.0", async () => {
    const nodes = await taskNodes([
      { task_key: "alert", alert_task: { workspace_path: "/Workspace/alerts/a.alert.json" } },
      { task_key: "power_bi", power_bi_task: { connection_resource_name: "pbi_conn" } },
      { task_key: "dbt_cloud", dbt_cloud_task: { dbt_cloud_job_id: 456 } },
      { task_key: "dbt_platform", dbt_platform_task: { dbt_platform_job_id: "123" } },
      { task_key: "clean_room", clean_rooms_notebook_task: { clean_room_name: "cr", notebook_name: "nb1" } },
      { task_key: "ai_runtime", ai_runtime_task: { code_source_path: "../src/ai" } },
      { task_key: "gen_ai", gen_ai_compute_task: { training_script_path: "../src/train.py" } },
      { task_key: "python_operator", python_operator_task: { main: "../src/op.py" } },
      { task_key: "ai_function", ai_function_task: { ai_extract: {}, output: { table: "t" } } },
      { task_key: "ai_function_bare", ai_function_task: { output: { table: "t" } } },
    ]);

    expect(
      nodes.map((node) => [node.displayName, node.taskTypeLabel, node.subtitle]),
    ).toEqual([
      ["alert", "Alert", "/Workspace/alerts/a.alert.json"],
      ["power_bi", "Power BI", "pbi_conn"],
      ["dbt_cloud", "dbt Cloud", "456"],
      ["dbt_platform", "dbt platform (Beta)", "123"],
      ["clean_room", "Clean room", "nb1"],
      ["ai_runtime", "AI Runtime", "../src/ai"],
      ["gen_ai", "Gen AI compute", "../src/train.py"],
      ["python_operator", "Python operator", "../src/op.py"],
      ["ai_function", "AI function", "ai_extract"],
      ["ai_function_bare", "AI function", undefined],
    ]);
  });

  test("names each task type in words, never a short code (issue 400)", async () => {
    const nodes = await taskNodes([
      { task_key: "dbt", dbt_task: {} },
      { task_key: "jar", spark_jar_task: {} },
      { task_key: "alert", alert_task: {} },
      { task_key: "power_bi", power_bi_task: {} },
      { task_key: "ai_runtime", ai_runtime_task: {} },
      { task_key: "python_operator", python_operator_task: {} },
      { task_key: "ai_function", ai_function_task: {} },
      // These three all showed "J" before; their names tell them apart.
      { task_key: "if_else", condition_task: { op: "EQUAL_TO", left: "1", right: "1" } },
      { task_key: "loop", for_each_task: { inputs: "[1]", task: { task_key: "inner", notebook_task: { notebook_path: "./a.py" } } } },
      { task_key: "run", run_job_task: { job_id: 1 } },
      { task_key: "future", brand_new_task: {} },
    ]);

    expect(nodes.map((node) => [node.displayName, node.taskTypeLabel])).toEqual([
      ["dbt", "dbt"],
      ["jar", "JAR"],
      ["alert", "Alert"],
      ["power_bi", "Power BI"],
      ["ai_runtime", "AI Runtime"],
      ["python_operator", "Python operator"],
      ["ai_function", "AI function"],
      ["if_else", "If/else"],
      ["loop", "For each"],
      ["run", "Run Job"],
      ["future", "Task"],
    ]);
    expect(nodes.some((node) => "taskTypeBadge" in node)).toBe(false);
  });

  test("shows an unrecognised task type by its key", async () => {
    const [node] = await taskNodes([{ task_key: "future", brand_new_task: {} }]);
    expect(node).toMatchObject({ taskTypeLabel: "Task", subtitle: "brand_new_task" });
  });
});

// Shapes from the Databricks CLI's acceptance bundles that used to crash the graph.
describe("extractBundleGraph: unusual but valid bundles", () => {
  test("handles a job declared with no body", async () => {
    const graph = await extractBundleGraph({
      bundle: { name: "undefined-job" },
      resources: { jobs: { "undefined-job": null, test: { name: "Test Job" } } },
    } as unknown as ParsedBundleConfig);
    expect(graph.nodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(["resources.jobs.undefined-job", "resources.jobs.test"]),
    );
  });

  test("handles a run_job_task whose job_id is a number", async () => {
    const graph = await extractBundleGraph({
      bundle: { name: "big-id" },
      resources: {
        jobs: {
          caller: { tasks: [{ task_key: "run", run_job_task: { job_id: 9223372036854775807 } }] },
        },
      },
    } as unknown as ParsedBundleConfig, "/tmp/bundle-root");
    // IDs above 2^53 are rounded by JSON.parse, as in the CLI output, so only the edge is checked.
    expect(graph.edges.some((edge) => edge.target.startsWith("external-job:"))).toBe(true);
  });

  // The structural preview leaves a complex variable as its text, where a list is expected.
  test("handles list fields set by a complex variable", async () => {
    const graph = await extractBundleGraph({
      bundle: { name: "list-variables" },
      resources: {
        jobs: {
          vars: {
            parameters: "${var.parameters}",
            job_clusters: "${var.clusters}",
            trigger: { table_update: { table_names: "${var.tables}" } },
            tasks: [
              { task_key: "dbt", dbt_task: { commands: "${var.commands}" } },
              { task_key: "submit", spark_submit_task: { parameters: "${var.args}" }, job_cluster_key: "c" },
            ],
          },
          old_trigger: {
            trigger: { table: { table_names: "${var.tables}" } },
            tasks: [{ task_key: "t", notebook_task: { notebook_path: "/Workspace/nb" } }],
          },
        },
      },
    } as unknown as ParsedBundleConfig, "/tmp/bundle-root");
    const job = graph.nodes.find((node) => node.id === "resources.jobs.vars");
    // A table update trigger with its tables in a variable is still one (#261).
    expect(job?.trigger).toBe("When a table is updated");
    expect(job?.parameters).toEqual([]);
    const task = (key: string) => graph.nodes.find((node) => node.id === `resources.jobs.vars.tasks.${key}`);
    expect(task("dbt")).toMatchObject({ taskTypeLabel: "dbt" });
    expect(task("dbt")?.subtitle).toBeUndefined();
    expect(task("submit")).toMatchObject({ taskTypeLabel: "Spark Submit" });
    expect(graph.nodes.find((node) => node.id === "resources.jobs.old_trigger")?.trigger).toBe("When a table is updated");
  });
});

describe("extractBundleGraph: for_each_task cluster secret references (#605)", () => {
  test("links secret scopes from job_clusters, new_cluster, and resources.clusters on for_each_task.task", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "bdi-foreach-secrets-"));
    try {
      const bundleFile = path.join(root, "databricks.yml");
      writeFileSync(
        bundleFile,
        [
          "bundle:",
          "  name: foreach-secrets",
          "resources:",
          "  secret_scopes:",
          "    app_scope:",
          "      name: app-secrets",
          "  clusters:",
          "    shared:",
          "      spark_version: 15.4.x-scala2.12",
          "      spark_env_vars:",
          '        SHARED_TOKEN: "{{secrets/shared-scope/shared_key}}"',
          "  jobs:",
          "    j:",
          "      job_clusters:",
          "        - job_cluster_key: jc",
          "          new_cluster:",
          "            spark_version: 15.4.x-scala2.12",
          "            spark_conf:",
          '              spark.jc.secret: "{{secrets/jc-scope/jc_key}}"',
          "      tasks:",
          "        - task_key: loop_jc",
          "          for_each_task:",
          '            inputs: "[1]"',
          "            task:",
          "              task_key: inner_jc",
          "              job_cluster_key: jc",
          "              notebook_task:",
          "                notebook_path: /Workspace/nb",
          "        - task_key: loop_new",
          "          for_each_task:",
          '            inputs: "[1]"',
          "            task:",
          "              task_key: inner_new",
          "              new_cluster:",
          "                spark_version: 15.4.x-scala2.12",
          "                spark_env_vars:",
          '                  DB_PASSWORD: "{{secrets/app_scope/db_pw}}"',
          "              notebook_task:",
          "                notebook_path: /Workspace/nb",
          "        - task_key: loop_existing",
          "          for_each_task:",
          '            inputs: "[1]"',
          "            task:",
          "              task_key: inner_existing",
          '              existing_cluster_id: "${resources.clusters.shared.id}"',
          "              notebook_task:",
          "                notebook_path: /Workspace/nb",
          "        - task_key: loop_plain",
          "          for_each_task:",
          '            inputs: "[1]"',
          "            task:",
          "              task_key: inner_plain",
          "              notebook_task:",
          "                notebook_path: /Workspace/nb",
        ].join("\n"),
        "utf8",
      );

      // Reorder tasks relative to YAML to verify sourceIndex lookup in yamlLocationMaps.
      const config: ParsedBundleConfig = {
        bundle: { name: "foreach-secrets" },
        resources: {
          secret_scopes: { app_scope: { name: "app-secrets" } },
          clusters: {
            shared: {
              spark_version: "15.4.x-scala2.12",
              spark_env_vars: { SHARED_TOKEN: "{{secrets/shared-scope/shared_key}}" },
            },
          },
          jobs: {
            j: {
              job_clusters: [
                {
                  job_cluster_key: "jc",
                  new_cluster: {
                    spark_version: "15.4.x-scala2.12",
                    spark_conf: { "spark.jc.secret": "{{secrets/jc-scope/jc_key}}" },
                  },
                },
              ],
              tasks: [
                {
                  task_key: "loop_existing",
                  for_each_task: Object.assign(
                    { inputs: "[1]" },
                    {
                      task: {
                        task_key: "inner_existing",
                        existing_cluster_id: "${resources.clusters.shared.id}",
                        notebook_task: { notebook_path: "/Workspace/nb" },
                      },
                    },
                  ),
                },
                {
                  task_key: "loop_new",
                  for_each_task: Object.assign(
                    { inputs: "[1]" },
                    {
                      task: {
                        task_key: "inner_new",
                        new_cluster: {
                          spark_version: "15.4.x-scala2.12",
                          spark_env_vars: { DB_PASSWORD: "{{secrets/app_scope/db_pw}}" },
                        },
                        notebook_task: { notebook_path: "/Workspace/nb" },
                      },
                    },
                  ),
                },
                {
                  task_key: "loop_jc",
                  for_each_task: Object.assign(
                    { inputs: "[1]" },
                    {
                      task: {
                        task_key: "inner_jc",
                        job_cluster_key: "jc",
                        notebook_task: { notebook_path: "/Workspace/nb" },
                      },
                    },
                  ),
                },
                {
                  task_key: "loop_plain",
                  for_each_task: Object.assign(
                    { inputs: "[1]" },
                    {
                      task: {
                        task_key: "inner_plain",
                        notebook_task: { notebook_path: "/Workspace/nb" },
                      },
                    },
                  ),
                },
                {
                  task_key: "loop_target_only",
                  for_each_task: Object.assign(
                    { inputs: "[1]" },
                    {
                      task: {
                        task_key: "inner_target_only",
                        new_cluster: {
                          spark_version: "15.4.x-scala2.12",
                          spark_env_vars: { TARGET_ONLY: "{{secrets/target-only-scope/tok}}" },
                        },
                        notebook_task: { notebook_path: "/Workspace/nb" },
                      },
                    },
                  ),
                },
              ],
            },
          },
        },
      };

      const graph = await extractBundleGraph(config, root);
      const secretEdges = graph.edges.filter((edge) => edge.target.startsWith("secret:") && edge.kind === "references");

      expect(secretEdges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: "resources.jobs.j.tasks.loop_jc",
            target: "secret:jc-scope",
            data: expect.objectContaining({
              key: "jc_key",
              yamlPath: "resources.jobs.j.job_clusters[0].new_cluster.spark_conf.spark.jc.secret",
              file: bundleFile,
              line: 19,
            }),
          }),
          expect.objectContaining({
            source: "resources.jobs.j.tasks.loop_new",
            target: "secret:app_scope",
            data: expect.objectContaining({
              key: "db_pw",
              yamlPath: "resources.jobs.j.tasks[1].for_each_task.task.new_cluster.spark_env_vars.DB_PASSWORD",
              file: bundleFile,
              line: 37,
            }),
          }),
          expect.objectContaining({
            source: "resources.jobs.j.tasks.loop_existing",
            target: "secret:shared-scope",
            data: expect.objectContaining({
              key: "shared_key",
              yamlPath: "resources.clusters.shared.spark_env_vars.SHARED_TOKEN",
              file: bundleFile,
              line: 11,
            }),
          }),
          expect.objectContaining({
            source: "resources.clusters.shared",
            target: "secret:shared-scope",
          }),
        ]),
      );

      // Target-only for_each_task has sourceIndex === undefined, so it links the secret without a misattributed line.
      const targetOnlyEdge = secretEdges.find((edge) => edge.source === "resources.jobs.j.tasks.loop_target_only");
      expect(targetOnlyEdge).toBeDefined();
      expect(targetOnlyEdge?.target).toBe("secret:target-only-scope");
      expect(targetOnlyEdge?.data?.line).toBeUndefined();

      // Plain for_each_task produces no secret edges.
      expect(secretEdges.some((edge) => edge.source === "resources.jobs.j.tasks.loop_plain")).toBe(false);

      // Resource key misuse in for_each_task.task.new_cluster produces the expected warning at the exact yamlPath.
      const issues = buildInspectorIssues(graph, config, [], root).filter(
        (issue) => issue.kind === "secret_scope_name_mismatch",
      );
      expect(issues).toEqual([
        expect.objectContaining({
          taskId: "resources.jobs.j.tasks.loop_new",
          taskName: "loop_new",
          yamlPath: "resources.jobs.j.tasks[1].for_each_task.task.new_cluster.spark_env_vars.DB_PASSWORD",
          file: bundleFile,
          line: 37,
        }),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
