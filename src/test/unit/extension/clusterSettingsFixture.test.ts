import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildBundleOverview, type OverviewItem } from "../../../bundle/bundleOverview.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { itemNote } from "../../../webview/lib/overviewView.js";

// The cluster-settings fixture (#752, #753), from the Databricks CLI's own output for the
// structural preview (CLI v1.28.0). Live results: docs/checks.md#cluster_setting_dropped.
const ROOT = path.resolve("src/test/fixtures/cluster-settings");
const bundle = JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

async function inspect() {
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, ROOT));
  const issues = buildInspectorIssues(graph, bundle, [], ROOT);
  const overview = buildBundleOverview(graph, issues);
  const boxes = overview.groups.flatMap((group) => group.items);
  return { graph, issues, overview, boxes };
}

function dropped(issues: Awaited<ReturnType<typeof inspect>>["issues"]) {
  return issues
    .filter((issue) => issue.kind === "cluster_setting_dropped")
    .map((issue) => ({
      task: issue.taskName ?? null,
      severity: issue.severity,
      at: readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!.trim(),
      title: issue.title,
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

const workers = (item: OverviewItem | undefined) =>
  item?.settings?.sections.flatMap((section) => section.rows).find((row) => row.label === "Workers")?.value;

describe("cluster_setting_dropped (#752)", () => {
  test("a task with job_cluster_key and new_cluster, and both sizes on a task's or a job's cluster, are reported", async () => {
    expect(dropped((await inspect()).issues)).toEqual([
      {
        task: "both_compute",
        severity: "warning",
        at: "new_cluster: { spark_version: 12.2.x-scala2.12, node_type_id: i3.xlarge, num_workers: 2 }",
        title: 'Remove new_cluster or job_cluster_key from task "both_compute": Databricks may keep only job_cluster_key.',
      },
      {
        task: null,
        severity: "warning",
        at: "num_workers: 2",
        title: 'Remove num_workers or autoscale from job cluster "sized": Databricks may keep only autoscale.',
      },
      {
        task: "task_sizes",
        severity: "warning",
        at: "num_workers: 2",
        title: 'Remove num_workers or autoscale from task "task_sizes"\'s cluster: Databricks may keep only autoscale.',
      },
    ]);
  });

  test("near miss (cluster_setting_dropped): one setting each, autoscale as a variable, and a clusters resource stay quiet", async () => {
    const tasks = new Set(dropped((await inspect()).issues).map((finding) => finding.task));
    for (const quiet of ["own_only", "job_cluster_only", "autoscale_only", "autoscale_variable"]) expect(tasks.has(quiet)).toBe(false);
    expect(dropped((await inspect()).issues)).toHaveLength(3);
  });

  test("the Workers row shows the autoscale range Databricks keeps, on a job's clusters only", async () => {
    const { boxes } = await inspect();
    expect(workers(boxes.find((item) => item.id === "resources.jobs.j.job_clusters.sized"))).toBe("1 – 4, autoscaling");
    expect(workers(boxes.find((item) => item.id === "cluster:resources.jobs.j.tasks.task_sizes.new_cluster"))).toBe("1 – 4, autoscaling");
    // A clusters resource with both wasn't tested live, so it keeps showing what is written first.
    expect(workers(boxes.find((item) => item.id === "resources.clusters.c"))).toBe("2");
  });

  test("a task cluster Databricks drops gets no runtime end-of-support finding", async () => {
    const { issues } = await inspect();
    expect(issues.filter((issue) => issue.kind === "runtime_end_of_support" && issue.taskName === "both_compute")).toEqual([]);
  });
});

describe("a for-each task's inner compute (#753)", () => {
  test("the for-each task uses its inner task's own cluster, job cluster or serverless", async () => {
    const { graph } = await inspect();
    const usesOf = (taskKey: string) =>
      graph.edges
        .filter((edge) => edge.source === `resources.jobs.j.tasks.${taskKey}` && edge.kind === "uses")
        .map((edge) => edge.target);
    expect(usesOf("loop_own")).toEqual(["cluster:resources.jobs.j.tasks.loop_own.for_each_task.task.new_cluster"]);
    expect(usesOf("loop_shared")).toEqual(["cluster:shared"]);
    expect(usesOf("loop_serverless")).toEqual(["cluster:Serverless / inherited compute"]);
  });

  test("the inner task's own cluster is a box named by the inner task's key, with its settings", async () => {
    const { overview, boxes } = await inspect();
    const box = boxes.find((item) => item.id === "cluster:resources.jobs.j.tasks.loop_own.for_each_task.task.new_cluster")!;
    expect(itemNote(overview, box)).toBe("cluster · defined in task loop_own_inner of j");
    expect(workers(box)).toBe("3");
  });

  test("serverless compute lists the inner task's environment", async () => {
    const { boxes } = await inspect();
    const serverless = boxes.find((item) => item.source === "default")!;
    expect(serverless.settings!.sections).toEqual([
      { title: "Environment e", rows: [{ label: "Version", value: "4" }, { label: "Tasks", value: "loop_serverless" }] },
    ]);
  });
});
