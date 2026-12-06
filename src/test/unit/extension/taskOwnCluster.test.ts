import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildBundleOverview, type OverviewItem } from "../../../bundle/bundleOverview.js";
import { buildJobUses } from "../../../bundle/jobUses.js";
import { resolveExpressionForTarget } from "../../../bundle/targetResolution.js";
import { itemNote, sourceSentence } from "../../../webview/lib/overviewView.js";

// The task-own-cluster fixture (#610), from the Databricks CLI's own output for the structural
// preview (CLI v1.28.0). See its databricks.yml for the cases.
const ROOT = path.resolve("src/test/fixtures/task-own-cluster");
const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

/** The preview shows `${...}` as written; a picked target resolves it. */
const preview = (value: string) => value;
const resolved = (value: string) => resolveExpressionForTarget(value, bundle, "default").value;

async function overview(resolve: (value: string) => string) {
  const graph = await extractBundleGraph(bundle, ROOT);
  const built = buildBundleOverview(graph, [], resolve);
  const clusters = built.groups.flatMap((group) => group.items).filter((item) => item.kind === "cluster");
  const box = (id: string) => clusters.find((item) => item.id === id)!;
  const rows = (item: OverviewItem) => item.settings?.sections.find((section) => section.title === "Settings")?.rows ?? [];
  return { graph, built, clusters, box, rows };
}

const OWN = "cluster:resources.jobs.j.tasks.own_cluster.new_cluster";
const OTHER_OWN = "cluster:resources.jobs.other.tasks.own_cluster.new_cluster";

describe("a task's own new_cluster (#610)", () => {
  test("is the task's compute in the graph, not serverless", async () => {
    const { graph } = await overview(preview);
    const usesOf = (taskId: string) =>
      graph.edges.filter((edge) => edge.source === taskId && edge.kind === "uses").map((edge) => edge.target);

    expect(usesOf("resources.jobs.j.tasks.own_cluster")).toEqual([OWN]);
    expect(usesOf("resources.jobs.j.tasks.on_job_cluster")).toEqual(["cluster:shared"]);
    expect(usesOf("resources.jobs.j.tasks.serverless")).toEqual(["cluster:Serverless / inherited compute"]);
    expect(graph.nodes.find((node) => node.id === OWN)).toMatchObject({
      displayName: "own_cluster",
      data: {
        taskCluster: true,
        details: [
          { label: "Spark", value: "15.4.x-scala2.12" },
          { label: "Node type", value: "i3.xlarge" },
          { label: "Workers", value: "2" },
        ],
      },
    });
  });

  test("beside a job_cluster_key, is dropped as Databricks drops it", async () => {
    const { graph, clusters } = await overview(preview);
    const uses = graph.edges.filter((edge) => edge.source === "resources.jobs.j.tasks.both_compute" && edge.kind === "uses");
    expect(uses.map((edge) => edge.target)).toEqual(["cluster:shared"]);
    expect(clusters.some((item) => item.id.includes("tasks.both_compute"))).toBe(false);
  });

  test("is in the job's Uses row, named by the task key", async () => {
    const { graph } = await overview(preview);
    const clusters = buildJobUses(graph, "resources.jobs.j").filter((item) => item.kind === "cluster");
    expect(clusters.map((item) => [item.label, item.source, item.taskCluster ?? false, item.taskNames])).toEqual([
      ["from_variable", "bundle", true, ["from_variable"]],
      ["own_cluster", "bundle", true, ["own_cluster"]],
      ["Serverless or inherited", "default", false, ["serverless"]],
      ["shared", "bundle", false, ["on_job_cluster", "both_compute"]],
      ["unset_scale", "bundle", true, ["unset_scale"]],
    ]);
  });

  test("gets its own box on the overview, one per job even with the same task key", async () => {
    const { built, box } = await overview(preview);
    const own = box(OWN);
    expect(own).toMatchObject({ label: "own_cluster", source: "task_cluster", definedIn: "resources.jobs.j" });
    expect(itemNote(built, own)).toBe("cluster · defined in task own_cluster of j");
    expect(sourceSentence(own)).toBe("A cluster defined inside the task.");
    expect(itemNote(built, box(OTHER_OWN))).toBe("cluster · defined in task own_cluster of other");
  });

  test("its settings show as a cluster's, with the other fields under Also set", async () => {
    const { box, rows } = await overview(preview);
    expect(rows(box(OWN)).map((row) => [row.label, row.value])).toEqual([
      ["Runtime", "15.4.x-scala2.12"],
      ["Worker type", "i3.xlarge"],
      ["Workers", "2"],
    ]);
    expect(box(OWN).settings?.alsoSet).toEqual([{ field: "spark_conf", count: 1, line: 35 }]);
    expect(rows(box(OTHER_OWN)).map((row) => [row.label, row.value])).toEqual([
      ["Runtime", "16.4.x-scala2.12"],
      ["Worker type", "i3.xlarge"],
      ["Workers", "3"],
    ]);
  });

  test("the serverless box no longer counts it", async () => {
    const { built, box } = await overview(preview);
    const serverless = built.groups.flatMap((group) => group.items).find((item) => item.source === "default")!;
    expect(itemNote(built, serverless)).toBe("compute · 1 task");
    const taskRows = box(serverless.id).settings?.sections.flatMap((section) => section.rows).filter((row) => row.label === "Tasks");
    expect(taskRows?.map((row) => row.value)).toEqual(["serverless"]);
  });

  test("written as one variable: settings once the target resolves it", async () => {
    expect((await overview(preview)).box("cluster:resources.jobs.j.tasks.from_variable.new_cluster").settings).toBeUndefined();
    const { box, rows } = await overview(resolved);
    expect(rows(box("cluster:resources.jobs.j.tasks.from_variable.new_cluster")).map((row) => [row.label, row.value])).toEqual([
      ["Runtime", "15.4.x-scala2.12"],
      ["Worker type", "i3.xlarge"],
      ["Workers", "1"],
    ]);
  });
});

describe("autoscale written as a variable (#610)", () => {
  const workers = (rows: Array<{ label: string; value: string; expression?: boolean }>) =>
    rows.find((row) => row.label === "Workers");

  test("shows the range once resolved, on a job cluster and a clusters resource", async () => {
    const { box, rows } = await overview(resolved);
    expect(workers(rows(box("resources.jobs.j.job_clusters.shared")))).toEqual({ label: "Workers", value: "1 – 4, autoscaling" });
    expect(workers(rows(box("resources.clusters.c")))).toEqual({ label: "Workers", value: "1 – 4, autoscaling" });
  });

  test("shows the variable as written, in grey, when it has no value", async () => {
    const { box, rows } = await overview(preview);
    expect(workers(rows(box("resources.jobs.j.job_clusters.shared")))).toEqual({
      label: "Workers",
      value: "${var.scale}, autoscaling",
      expression: true,
    });
    const unset = (await overview(resolved)).box("cluster:resources.jobs.j.tasks.unset_scale.new_cluster");
    expect(workers(rows(unset))).toEqual({ label: "Workers", value: "${var.scale_unset}, autoscaling", expression: true });
  });

  test("the job graph's cluster details keep it as written", async () => {
    const { graph } = await overview(preview);
    expect(graph.nodes.find((node) => node.id === "cluster:shared")?.data?.details).toContainEqual({
      label: "Autoscale",
      value: "scale",
      expression: "${var.scale}",
    });
  });

  test("shows inner cluster settings when a for_each_task and its inner task share the same task_key", () => {
    const clusterId = "cluster:resources.jobs.j.tasks.process.for_each_task.task.new_cluster";
    const built = buildBundleOverview(
      {
        nodes: [
          {
            id: "resources.jobs.j",
            nodeType: "job",
            displayName: "j",
            resourceGroup: "jobs",
            resourceKey: "j",
            data: {
              tasks: [
                {
                  task_key: "process",
                  for_each_task: {
                    inputs: '["a"]',
                    task: {
                      task_key: "process",
                      new_cluster: { spark_version: "15.4.x-scala2.12", num_workers: 2 },
                      notebook_task: { notebook_path: "nb.py" },
                    },
                  },
                },
              ],
            },
          },
          { id: "resources.jobs.j.tasks.process", nodeType: "task", displayName: "process", parentId: "resources.jobs.j" },
          { id: clusterId, nodeType: "cluster", displayName: "process", data: { taskCluster: true } },
        ],
        edges: [
          { source: "resources.jobs.j.tasks.process", target: clusterId, kind: "uses" },
        ],
      },
      [],
    );
    const box = built.groups.flatMap((group) => group.items).find((item) => item.id === clusterId);
    const rows = box?.settings?.sections.find((section) => section.title === "Settings")?.rows ?? [];
    expect(rows.map((row) => [row.label, row.value])).toEqual([
      ["Runtime", "15.4.x-scala2.12"],
      ["Workers", "2"],
    ]);
  });
});
