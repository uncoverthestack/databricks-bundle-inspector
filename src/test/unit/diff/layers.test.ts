import { describe, expect, test } from "@jest/globals";
import { parse } from "yaml";
import type { PathPart } from "../../../bundle/diff/bundleDiff.js";
import { compareVersions, type VersionToCompare } from "../../../bundle/diff/compareVersions.js";
import { LAYER_LISTS, LAYER_OF_SETTING, layerOf, type Layer } from "../../../bundle/diff/layers.js";
import { RESOURCE_NAMES } from "../../../bundle/resources/resourceNames.js";
import { WrittenBundle } from "../../../bundle/diff/writtenBundle.js";

function version(name: "old" | "new", text: string): VersionToCompare {
  return { config: parse(text), written: new WrittenBundle(name, [{ file: "databricks.yml", text }], (value) => value), warnings: [] };
}
/** The layer and mark of each change, by its setting. */
function layers(old: string, now: string): Record<string, string> {
  const { preview: { changes } } = compareVersions({ old: version("old", old), new: version("new", now), cliVersion: "v1.33.0" });
  return Object.fromEntries(
    changes.map(({ resource, path, layer, warning }) => [
      [resource.key, ...path.map((part) => (typeof part === "string" ? part : part.value))].join("."),
      warning ? `${layer}, ${warning}` : layer,
    ]),
  );
}
const one = (type: string, settings: string) => `resources: { ${type}: { a: ${settings} } }`;
const task = (settings: string) => one("jobs", `{ tasks: [{ task_key: t, ${settings} }] }`);

describe("the layer of a change", () => {
  test("a whole resource or a whole task", () => {
    expect(layers(one("volumes", "{ name: v }"), one("schemas", "{ name: s }"))).toEqual({ a: "addedOrRemoved" });
    expect(layers(one("jobs", "{ tasks: [{ task_key: t }] }"), one("jobs", "{ tasks: [{ task_key: t }, { task_key: u, notebook_task: { notebook_path: n } }] }"))).toEqual({
      "a.tasks.u": "addedOrRemoved",
    });
  });

  test.each<[string, string, string, Record<string, string>]>([
    ["a job's settings", "jobs", "{ name: N, schedule: { quartz_cron_expression: N }, max_concurrent_runs: N, run_as: { user_name: N }, timeout_seconds: N, parameters: [{ name: p, default: N }] }", {
      "a.name": "names", "a.schedule.quartz_cron_expression": "schedule", "a.max_concurrent_runs": "schedule", "a.run_as.user_name": "access", "a.timeout_seconds": "other", "a.parameters.p.default": "code",
    }],
    ["a cluster", "jobs", "{ job_clusters: [{ job_cluster_key: k, new_cluster: { num_workers: N, spark_conf: { x.y: N }, custom_tags: { t: N }, data_security_mode: N, aws_attributes: { zone_id: N, instance_profile_arn: N } } }] }", {
      "a.job_clusters.k.new_cluster.num_workers": "compute", "a.job_clusters.k.new_cluster.spark_conf.x.y": "compute", "a.job_clusters.k.new_cluster.custom_tags.t": "other",
      "a.job_clusters.k.new_cluster.data_security_mode": "access", "a.job_clusters.k.new_cluster.aws_attributes.zone_id": "compute",
      "a.job_clusters.k.new_cluster.aws_attributes.instance_profile_arn": "access",
    }],
    ["a pipeline", "pipelines", "{ catalog: N, channel: N, continuous: N, configuration: { k: N }, notifications: [{ email_recipients: [N] }], permissions: [{ user_name: u, level: N }] }", {
      "a.catalog": "names", "a.channel": "compute", "a.continuous": "schedule", "a.configuration.k": "code", "a.notifications": "other", "a.permissions": "access",
    }],
  ])("%s", (_, type, settings, expected) => {
    expect(layers(one(type, settings.replaceAll("N", "1")), one(type, settings.replaceAll("N", "2")))).toEqual(expected);
  });

  test("a task: what runs, what it runs on, and what it waits for", () => {
    const before = task('sql_task: { file: { path: "a.sql" }, warehouse_id: w }, libraries: [{ pypi: { package: "p==1" } }], max_retries: 1');
    const after = task('sql_task: { file: { path: "b.sql" }, warehouse_id: x }, libraries: [{ pypi: { package: "p==2" } }], max_retries: 2, depends_on: [{ task_key: u }], run_if: ALL_DONE');
    expect(layers(before, after)).toEqual({
      "a.tasks.t.sql_task.file.path": "code",
      "a.tasks.t.sql_task.warehouse_id": "compute",
      "a.tasks.t.libraries": "compute",
      "a.tasks.t.max_retries": "other",
      "a.tasks.t.depends_on.u": "order",
      "a.tasks.t.run_if": "order",
    });
  });

  test("a pipeline's libraries are its code, or packages", () => {
    const change = (item: string) => layers(one("pipelines", "{ serverless: true }"), one("pipelines", `{ serverless: true, libraries: [${item}] }`));
    expect(change("{ notebook: { path: n } }")).toEqual({ "a.libraries": "code" });
    expect(change("{ glob: { include: src/** } }")).toEqual({ "a.libraries": "code" });
    expect(change("{ whl: dist/p.whl }")).toEqual({ "a.libraries": "compute" });
  });

  test("the task a for_each_task repeats is sorted like any other", () => {
    const inEach = (settings: string) => task(`for_each_task: { inputs: "[1]", concurrency: 1, task: { task_key: each, ${settings} } }`);
    const settings = (value: number) => `notebook_task: { notebook_path: n${value} }, new_cluster: { num_workers: ${value} }, timeout_seconds: ${value}`;
    const inside = (all: Record<string, string>, block: string) => Object.fromEntries(Object.entries(all).map(([name, layer]) => [name.replace(block, ""), layer]));
    const found = inside(layers(inEach(settings(1)), inEach(settings(2))), "for_each_task.task.");
    expect(found).toEqual(layers(task(settings(1)), task(settings(2))));
    expect(Object.values(found)).toEqual(["code", "compute", "other"]);
    expect(layerOf("jobs", ["tasks", { key: "task_key", value: "t" }, "for_each_task", "concurrency"])).toBe("order");
    expect(layerOf("jobs", ["tasks", { key: "task_key", value: "t" }, "for_each_task", "task"])).toBe("code");
  });

  test("a layer doesn't take a mark away", () => {
    expect(layers(one("volumes", "{ name: v, catalog_name: c }"), one("volumes", "{ name: v, catalog_name: d }"))).toEqual({ "a.catalog_name": "names, mayBeRecreated" });
    expect(layers(one("volumes", "{ name: v }"), "resources: {}")).toEqual({ a: "addedOrRemoved, mayBeDeleted" });
  });

  test("what the lists don't have is other, never a guess from its name", () => {
    expect(layerOf("jobs", ["cluster_schedule_name"])).toBe("other");
    expect(layerOf("jobs", ["tasks", { key: "task_key", value: "t" }, "new_warehouse_id"])).toBe("other");
    expect(layerOf("new_type", ["name"])).toBe("other");
    for (const name of ["constructor", "__proto__", "toString"]) expect([layerOf(name, ["name"]), layerOf("jobs", [name])]).toEqual(["other", "other"]);
  });
});

describe("the lists", () => {
  test("no setting is in two layers", () => {
    for (const [type, list] of Object.entries(LAYER_LISTS)) {
      const settings = Object.values(list).flatMap((names) => names.split(" "));
      expect([type, settings.filter((name, index) => settings.indexOf(name) !== index)]).toEqual([type, []]);
    }
  });

  test("a cluster is sorted the same wherever it is written", () => {
    const clusterIn = (type: string, ...block: PathPart[]) =>
      [...LAYER_OF_SETTING.clusters!.keys()]
        .filter((setting) => LAYER_OF_SETTING.jobs!.has(`job_clusters.new_cluster.${setting}`))
        .map((setting): [string, Layer] => [setting, layerOf(type, [...block, ...setting.split(".")])]);
    const list = clusterIn("clusters");
    expect(list.length).toBeGreaterThan(40);
    expect(clusterIn("jobs", "job_clusters", { key: "job_cluster_key", value: "k" }, "new_cluster")).toEqual(list);
    expect(clusterIn("jobs", "tasks", { key: "task_key", value: "t" }, "new_cluster")).toEqual(list);
    expect(clusterIn("pipelines", "clusters", { key: "label", value: "default" })).toEqual(list);
  });

  test("every setting that is part of the name others use is in Names", () => {
    const parts = ["name", "catalog_name", "schema_name", "parent", "model_service_id", "branch_id", "database_id"];
    for (const [type, nameOf] of Object.entries(RESOURCE_NAMES)) {
      const resource = Object.fromEntries(parts.map((part) => [part, "schemas/a.b"]));
      const inName = parts.filter((part) => nameOf({ ...resource, [part]: "schemas/c.d" }) !== nameOf(resource));
      expect(inName.length).toBeGreaterThan(0);
      expect(inName.map((part) => [type, part, layerOf(type, [part])])).toEqual(inName.map((part) => [type, part, "names"]));
    }
  });
});
