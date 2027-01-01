import { describe, expect, test } from "@jest/globals";
import { BundleDiffSchema, type Wire, type WireEnd } from "../../../bundle/diff/bundleDiff.js";
import { compareVersions, type VersionToCompare } from "../../../bundle/diff/compareVersions.js";
import { VariableFiller } from "../../../bundle/diff/resolvedResources.js";
import { startOf, wireFollower } from "../../../bundle/diff/followWires.js";
import { WrittenBundle } from "../../../bundle/diff/writtenBundle.js";
import { signedOutConfig } from "../../signedOutCli.js";

function version(name: "old" | "new", text: string): VersionToCompare {
  const config = signedOutConfig([text]);
  const written = new WrittenBundle(name, [{ file: "databricks.yml", text }], (value, target) => String(new VariableFiller(config, target).text(value)));
  return { config, written, warnings: [] };
}
function compare(old: string, now = old) {
  const result = compareVersions({ old: version("old", old), new: version("new", now), cliVersion: "v1.33.0" });
  BundleDiffSchema.parse({ schemaVersion: 1, status: "compared", base: { commit: "c" }, ...result });
  return result;
}
const nameOf = ({ key, part }: WireEnd) => (part ? `${key}/${part.kind === "task" ? part.task : part.name}` : key);
const inWords = ({ from, to, kind }: Wire) => `${nameOf(from)} ${kind === "uses" ? ">" : "then"} ${nameOf(to)}`;
const wiresOf = (text: string) => compare(text).wires.map(inWords).sort();
/** What a change in the new version leads to, with how far away each is. */
function reached(old: string, now: string, which: "old" | "new" = "new", target?: string): string[] {
  const { changes, wires } = compare(old, now);
  expect(changes).toHaveLength(1);
  return wireFollower(wires, which, target)(startOf(changes[0]!)).map(({ end, steps }) => `${steps} ${nameOf(end)}`);
}

const TARGETS = "targets: { dev: {}, prod: {} }\n";
const resources = (text: string, more = TARGETS) => `${more}resources:\n${text.replace(/^/gm, "  ")}\n`;

const SHOP = `schemas: { sales: { name: sales, catalog_name: main } }
volumes: { raw: { name: raw, catalog_name: main, schema_name: "\${resources.schemas.sales.name}" } }
pipelines: { clean: { name: clean, catalog: main, schema: sales } }
jobs:
  nightly:
    name: nightly
    job_clusters: [{ job_cluster_key: big, new_cluster: { num_workers: 2 } }]
    tasks:
      - { task_key: load, job_cluster_key: big, max_retries: 1 }
      - { task_key: refresh, depends_on: [{ task_key: load }], pipeline_task: { pipeline_id: "\${resources.pipelines.clean.id}" } }
      - { task_key: report, depends_on: [{ task_key: refresh }], job_cluster_key: big }
  weekly: { tasks: [{ task_key: all, run_job_task: { job_id: "\${resources.jobs.nightly.id}" } }] }`;

describe("what is joined to what", () => {
  test("resources, tasks, shared compute and jobs that run jobs, from what is used to what uses it", () => {
    expect(wiresOf(resources(SHOP))).toEqual([
      "clean > nightly/refresh",
      "nightly > weekly/all",
      "nightly/big > nightly/load",
      "nightly/big > nightly/report",
      "nightly/load then nightly/refresh",
      "nightly/refresh then nightly/report",
      "sales > clean",
      "sales > raw",
    ]);
  });

  test("a reference anywhere in a resource, but not in text the CLI leaves alone, to itself, or to nothing", () => {
    const text = `sql_warehouses: { w: { name: w } }
instance_pools: { p: { instance_pool_name: p } }
alerts: { a: { display_name: "$\${resources.sql_warehouses.w.id}", warehouse_id: "\${resources.sql_warehouses.gone.id}" } }
dashboards: { d: { display_name: d, warehouse_id: "\${resources.sql_warehouses.w.id}" } }
jobs:
  j:
    parameters: [{ name: me, default: "\${resources.jobs.j.id}" }, { name: d, default: "id-\${resources.dashboards.d.id}" }]
    job_clusters: [{ job_cluster_key: c, new_cluster: { instance_pool_id: "\${resources.instance_pools.p.id}" } }]
    tasks:
      - { task_key: each, for_each_task: { inputs: "[1]", task: { task_key: in, job_cluster_key: c, sql_task: { warehouse_id: "\${resources.sql_warehouses.w.id}" } } } }`;
    expect(wiresOf(resources(text))).toEqual(["d > j", "j/c > j/each", "p > j/c", "w > d", "w > j/each"]);
  });

  test("an environment that tasks share", () => {
    const text = `jobs: { j: { environments: [{ environment_key: e, spec: { dependencies: [pandas] } }], tasks: [{ task_key: a, environment_key: e }, { task_key: b, environment_key: other }, { task_key: c }] } }`;
    expect(wiresOf(resources(text))).toEqual(["j/e > j/a"]);
  });

  test("names in plain text, with variables filled in", () => {
    const text = `catalogs: { main: { name: main } }
schemas: { sales: { name: "\${var.schema}", catalog_name: main } }
volumes: { raw: { name: raw, catalog_name: main, schema_name: sales } }
secret_scopes: { keys: { name: Vault } }
model_serving_endpoints: { chat: { name: chat, ai_gateway: { inference_table_config: { catalog_name: main, schema_name: sales } } } }
quality_monitors: { q: { table_name: main.sales.t, output_schema_name: main.sales } }
vector_search_indexes: { v: { name: main.sales.index } }
clusters: { shared: { spark_env_vars: { KEY: "{{secrets/vault/key}}" } } }
pipelines: { p: { catalog: main, target: sales, clusters: [{ spark_conf: { a.b: "{{secrets/VAULT/key}}" } }] }, other: { catalog: dev, schema: sales } }
jobs: { j: { tasks: [{ task_key: t, new_cluster: { spark_conf: { a: "{{secrets/vault/key}}" } } }] } }
apps: { site: { name: site, resources: [{ name: files, uc_securable: { securable_type: VOLUME, securable_full_name: main.sales.raw } }, { name: s, secret: { scope: vault, key: k } }, { name: m, serving_endpoint: { name: chat } }] } }`;
    expect(wiresOf(resources(text, `variables: { schema: { default: sales } }\n${TARGETS}`))).toEqual(
      [
        ...["sales", "raw", "chat", "q", "v", "p"].map((user) => `main > ${user}`),
        ...["raw", "chat", "q", "v", "p"].map((user) => `sales > ${user}`),
        ...["shared", "p", "j/t", "site"].map((user) => `keys > ${user}`),
        "chat > site",
        "raw > site",
      ].sort(),
    );
  });

  test("a full name that is partly a reference, and a name with too many or too few parts", () => {
    const text = `schemas: { sales: { name: sales, catalog_name: main } }
volumes: { raw: { name: raw, catalog_name: main, schema_name: "\${resources.schemas.sales.name}" } }
apps: { site: { name: site, resources: [{ name: files, uc_securable: { securable_type: VOLUME, securable_full_name: main.sales.raw } }] } }
quality_monitors: { more: { output_schema_name: main.sales.x }, fewer: { output_schema_name: sales } }
vector_search_indexes: { v: { name: main.sales } }
model_services: { m: { parent: main.sales } }`;
    expect(wiresOf(resources(text))).toEqual(["raw > site", "sales > raw"]);
  });

  test("a value of another kind where a name belongs doesn't stop the comparison", () => {
    const text = `alerts: { a: { warehouse_id: 123 }, b: { warehouse_id: { lookup: x } } }
schemas: { s: { name: 1, catalog_name: 2 }, t: }
volumes: { v: { name: [], catalog_name: {}, schema_name: null } }
apps: { site: { resources: [null, 3, { name: n, uc_securable: null }, { name: m, secret: 4 }] } }
jobs: { j: { job_clusters: x, tasks: [null, 5, { depends_on: x }, { task_key: t, depends_on: [null, { task_key: 6 }], for_each_task: 7 }] }, k: }`;
    expect(wiresOf(resources(text))).toEqual([]);
  });

  test("each wire names the targets that have it, in each version", () => {
    const job = (schema: string, more: string) => `resources: { schemas: { s: { name: x, catalog_name: c } }, volumes: { v: { name: v, catalog_name: c, schema_name: ${schema} } } }\ntargets: { dev: {}, prod: ${more} }\n`;
    const own = "{ resources: { dashboards: { d: { display_name: \"${resources.schemas.s.name}\" } } } }";
    const { wires } = compare(job("x", own), job("other", own));
    expect(wires.map((wire) => [inWords(wire), wire.old, wire.new])).toEqual([
      ["s > v", ["dev", "prod"], undefined],
      ["s > d", ["prod"], ["prod"]],
    ]);
  });

  test("two versions without a target in common still have wires", () => {
    const text = (target: string) => resources(SHOP, `targets: { ${target}: {} }\n`);
    const { targets, wires, preview } = compare(text("one"), text("two"));
    expect([targets, wires]).toEqual([[], []]);
    expect(preview.wires).toHaveLength(8);
    expect(preview.wires[0]).toMatchObject({ old: [], new: [] });
  });
});

describe("following the wires from a change", () => {
  const shop = resources(SHOP);

  test("a schema leads to what uses it, then to the task that runs it, the task after that, and what runs the job", () => {
    expect(reached(shop, shop.replace("sales: { name: sales,", "sales: { name: sales, comment: new,"))).toEqual(["1 raw", "1 clean", "2 nightly/refresh", "3 nightly/report", "3 weekly/all"]);
  });

  test("a task leads to later tasks and what runs the job, never to earlier ones", () => {
    expect(reached(shop, shop.replace("max_retries: 1", "max_retries: 2"))).toEqual(["1 nightly/refresh", "1 weekly/all", "2 nightly/report"]);
    expect(reached(shop, shop.replace("- { task_key: report,", "- { task_key: report, max_retries: 2,"))).toEqual(["1 weekly/all"]);
  });

  test("a dependency leads on from the task that waits", () => {
    expect(reached(shop, shop.replace("depends_on: [{ task_key: load }], ", ""))).toEqual(["1 nightly/report", "1 weekly/all"]);
  });

  test("shared compute leads to the tasks on it first", () => {
    expect(reached(shop, shop.replace("num_workers: 2", "num_workers: 8"))).toEqual(["1 nightly/load", "1 nightly/report", "2 nightly/refresh", "2 weekly/all"]);
  });

  test("a setting of the job leads to what runs it, not to its tasks", () => {
    expect(reached(shop, shop.replace("name: nightly\n", "name: every night\n"))).toEqual(["1 weekly/all"]);
  });

  test("something removed leads to what used it, in the old version", () => {
    const without = shop.replace("schemas: { sales: { name: sales, catalog_name: main } }", "schemas: {}").replace("${resources.schemas.sales.name}", "sales");
    const { changes, wires } = compare(shop, without);
    const schema = changes.find(({ resource }) => resource.type === "schemas")!;
    expect(schema).toMatchObject({ change: "removed", warning: "mayBeDeleted" });
    expect(wireFollower(wires, "old")(startOf(schema)).map(({ end }) => nameOf(end))).toEqual(["raw", "clean", "nightly/refresh", "nightly/report", "weekly/all"]);
    expect(wireFollower(wires, "new")(startOf(schema))).toEqual([]);
  });

  test("jobs that run each other end, and only one target's wires are followed", () => {
    const text = (retries: number) => `targets: { dev: {}, prod: { resources: { jobs: { c: { tasks: [{ task_key: t, run_job_task: { job_id: "\${resources.jobs.a.id}" } }] } } } } }
resources:
  jobs:
    a: { tasks: [{ task_key: t, max_retries: ${retries}, run_job_task: { job_id: "\${resources.jobs.b.id}" } }] }
    b: { tasks: [{ task_key: t, run_job_task: { job_id: "\${resources.jobs.a.id}" } }] }`;
    expect(reached(text(1), text(2), "new", "dev")).toEqual(["1 b/t"]);
    expect(reached(text(1), text(2), "new", "prod")).toEqual(["1 b/t", "1 c/t"]);
  });
});

describe("what still has the old name", () => {
  const pipeline = (schema: string) => `pipelines: { clean: { name: clean, catalog: main, schema: ${schema} } }`;
  const schema = (name: string, key = "s") => `schemas: { ${key}: { name: ${name}, catalog_name: main } }`;
  const leftIn = (old: string, now: string) =>
    compare(old, now).changes.flatMap(({ resource, oldNameIn }) => (oldNameIn ?? []).map((place) => `${resource.key}: ${place.resource.key} ${place.path.map((part) => (typeof part === "string" ? part : part.value)).join(".")} line ${place.location?.line}`));

  test("a renamed schema marks the pipeline that wasn't updated, and its line", () => {
    const [old, forgot, done] = [
      resources(`${schema("sales")}\n${pipeline("sales")}`),
      resources(`${schema("sales_v2")}\n${pipeline("sales")}`),
      resources(`${schema("sales_v2")}\n${pipeline("sales_v2")}`),
    ];
    expect(leftIn(old, forgot)).toEqual(["s: clean schema line 4"]);
    expect(leftIn(old, done)).toEqual([]);
    expect(leftIn(forgot, old)).toEqual([]);
  });

  test("a removed schema marks what still names it", () => {
    expect(leftIn(resources(`${schema("sales")}\n${pipeline("sales")}`), resources(pipeline("sales")))).toEqual(["s: clean schema line 3"]);
  });

  test("a new key for the same schema, and a pipeline that never had the name, mark nothing", () => {
    expect(leftIn(resources(`${schema("sales")}\n${pipeline("sales")}`), resources(`${schema("sales", "renamed")}\n${pipeline("sales")}`))).toEqual([]);
    expect(leftIn(resources(`${schema("sales")}\n${pipeline("x")}`), resources(`${schema("sales_v2")}\n${pipeline("sales")}`))).toEqual([]);
    expect(leftIn(resources(`${schema("sales")}\n${pipeline("sales")}`), resources(`${schema("Sales")}\n${pipeline("sales")}`))).toEqual([]);
  });

  test("a catalog, schema or volume written in other capitals is the same one", () => {
    const text = (catalog: string) => resources(`catalogs: { c: { name: ${catalog} } }\nschemas: { s: { name: Orders, catalog_name: SALES } }\npipelines: { p: { catalog: Sales, schema: ORDERS } }`);
    expect(wiresOf(text("sales"))).toEqual(["c > p", "c > s", "s > p"]);
    expect(leftIn(text("sales"), text("sales_v2"))).toEqual(["c: s catalog_name line 4", "c: p catalog line 5"]);
    expect(leftIn(text("sales"), text("SALES"))).toEqual([]);
  });

  test("near miss: names the CLI compares as written still need the same capitals", () => {
    const text = (instance: string) => resources(`database_instances: { d: { name: main } }\napps: { a: { name: a, resources: [{ name: r, database: { instance_name: ${instance}, database_name: x } }] } }`);
    expect(wiresOf(text("main"))).toEqual(["d > a"]);
    expect(wiresOf(text("MAIN"))).toEqual([]);
  });

  test("a reference or a variable takes the new name by itself", () => {
    const named = (name: string) => resources(`${schema("\"${var.n}\"")}\n${pipeline("\"${var.n}\"")}\nvolumes: { v: { name: v, catalog_name: main, schema_name: "\${resources.schemas.s.name}" } }`, `variables: { n: { default: ${name} } }\n${TARGETS}`);
    expect(leftIn(named("sales"), named("sales_v2"))).toEqual([]);
  });

  test("only the change to the name has the mark, and only for the targets it holds for", () => {
    const text = (name: string, comment: string) => `resources:
  schemas: { s: { name: ${name}, comment: ${comment}, catalog_name: main } }
  pipelines: { clean: { catalog: main, schema: sales } }
targets: { dev: { resources: { pipelines: { clean: { schema: mine } } } }, prod: {} }\n`;
    const { changes } = compare(text("sales", "one"), text("sales_v2", "two"));
    expect(changes.map(({ path, targets, oldNameIn }) => [path, targets, oldNameIn?.length])).toEqual([
      [["name"], ["dev"], undefined],
      [["comment"], ["dev", "prod"], undefined],
      [["name"], ["prod"], 1],
    ]);
  });

  describe("a schema that gets another name and another catalog", () => {
    const text = (catalog: string, name: string, pipelineAt: string, more = "") => resources(`schemas: { s: { name: ${name}, catalog_name: ${catalog} } }\n${more}pipelines: { clean: { ${pipelineAt} } }`);
    const old = text("shop", "sales", "catalog: shop, schema: sales");
    const marks = (before: string, now: string) =>
      compare(before, now).changes.flatMap(({ resource, path, oldNameIn }) => (oldNameIn ?? []).map((place) => `${resource.key}.${path.join(".")}: ${place.resource.key} ${place.path.map((part) => (typeof part === "string" ? part : part.value)).join(".")}`));

    test("a setting that took only one of the two is marked, on the one it didn't take", () => {
      expect(marks(old, text("store", "sales_v2", "catalog: store, schema: sales"))).toEqual(["s.name: clean schema"]);
      expect(marks(old, text("store", "sales_v2", "catalog: shop, schema: sales_v2"))).toEqual(["s.catalog_name: clean catalog"]);
      expect(marks(old, text("store", "sales_v2", "catalog: shop, schema: sales")).sort()).toEqual(["s.catalog_name: clean catalog", "s.name: clean schema"]);
      expect(marks(old, text("store", "sales_v2", "catalog: store, schema: sales_v2"))).toEqual([]);
    });

    test("only one of the two changed: the mark is on the setting that has it", () => {
      expect(marks(old, text("store", "sales", "catalog: shop, schema: sales"))).toEqual(["s.catalog_name: clean catalog"]);
      expect(marks(old, text("shop", "sales_v2", "catalog: shop, schema: sales"))).toEqual(["s.name: clean schema"]);
    });

    test("a catalog in a variable moves everything, and the name written by hand is still found", () => {
      const inVariable = (catalog: string, name: string) =>
        resources(
          `schemas: { s: { name: ${name}, catalog_name: "\${var.catalog}" } }\npipelines: { clean: { catalog: "\${var.catalog}", target: sales }, follows: { catalog: "\${var.catalog}", schema: "\${resources.schemas.s.name}" } }`,
          `variables: { catalog: { default: ${catalog} } }\n${TARGETS}`,
        );
      expect(marks(inVariable("shop", "sales"), inVariable("store", "sales_v2"))).toEqual(["s.name: clean target"]);
      expect(marks(inVariable("shop", "sales"), inVariable("store", "sales"))).toEqual([]);
    });

    test("a name in one setting, inside a block, or with the current user in it", () => {
      const monitor = (name: string) => `quality_monitors: { m: { table_name: t, output_schema_name: ${name} } }\n`;
      const before = text("shop", "sales", "name: p", monitor("shop.sales"));
      expect(marks(before, text("store", "sales_v2", "name: p", monitor("store.sales")))).toEqual(["s.name: m output_schema_name"]);
      expect(marks(before, text("store", "sales_v2", "name: p", monitor("shop.sales_v2")))).toEqual(["s.catalog_name: m output_schema_name"]);

      const serving = (catalog: string, schema: string) => `model_serving_endpoints: { e: { name: e, ai_gateway: { inference_table_config: { catalog_name: ${catalog}, schema_name: ${schema} } } } }\n`;
      expect(marks(text("shop", "sales", "name: p", serving("shop", "sales")), text("store", "sales_v2", "name: p", serving("shop", "sales_v2")))).toEqual([
        "s.catalog_name: e ai_gateway.inference_table_config.catalog_name",
      ]);

      const mine = (name: string) => `"\${workspace.current_user.short_name}_${name}"`;
      expect(marks(text("shop", mine("sales"), `catalog: shop, schema: ${mine("sales")}`), text("store", mine("orders"), `catalog: store, schema: ${mine("sales")}`))).toEqual(["s.name: clean schema"]);
    });

    test("a volume has three parts, and each one can be left behind", () => {
      const volume = (catalog: string, schema: string, name: string, path: string) =>
        resources(`volumes: { v: { catalog_name: ${catalog}, schema_name: ${schema}, name: ${name} } }\ngenie_agents: { g: { definition: { resources: { volumes: [{ path: ${path} }] } } } }`);
      const from = volume("shop", "sales", "raw", "/Volumes/shop/sales/raw/in");
      const at = (path: string) => marks(from, volume("store", "orders", "files", path)).map((mark) => mark.split(":")[0]);
      expect(at("/Volumes/store/orders/raw/in")).toEqual(["v.name"]);
      expect(at("/Volumes/store/sales/files/in")).toEqual(["v.schema_name"]);
      expect(at("/Volumes/shop/sales/files/in").sort()).toEqual(["v.catalog_name", "v.schema_name"]);
      expect(at("/Volumes/shop/sales/raw/in").sort()).toEqual(["v.catalog_name", "v.name", "v.schema_name"]);
      expect(at("/Volumes/store/orders/files/in")).toEqual([]);
      expect(at("/Volumes/other/sales/raw/in")).toEqual([]);
    });

    test("near misses: a choice, a name the bundle has, and a name that is only written in other capitals", () => {
      const now = (pipelineAt: string, more = "") => text("store", "sales_v2", pipelineAt).replace("schemas: { ", `schemas: { ${more}`);
      // Moved to a third catalog or schema.
      expect(marks(old, now("catalog: archive, schema: sales"))).toEqual([]);
      expect(marks(old, now("catalog: store, schema: other"))).toEqual([]);
      // Another schema of the bundle, new or there before, has the name.
      const other = "o: { name: sales, catalog_name: store }, ";
      expect(marks(old, now("catalog: store, schema: sales", other))).toEqual([]);
      expect(marks(old.replace("schemas: { ", `schemas: { ${other}`), now("catalog: store, schema: sales", other))).toEqual([]);
      // It never named the schema.
      expect(marks(text("shop", "sales", "catalog: x, schema: sales"), now("catalog: store, schema: sales"))).toEqual([]);
      // Databricks ignores capitals: only the catalog is another one.
      expect(marks(old, text("store", "SALES", "catalog: store, schema: sales"))).toEqual([]);
      expect(marks(old, text("store", "sales_v2", "catalog: STORE, schema: Sales"))).toEqual(["s.name: clean schema"]);
      expect(marks(old, text("SHOP", "sales_v2", "catalog: shop, schema: sales"))).toEqual(["s.name: clean schema"]);
      const app = (instance: string) => resources(`database_instances: { d: { name: ${instance} } }\napps: { a: { name: a, resources: [{ name: r, database: { instance_name: main, database_name: x } }] } }`);
      expect(marks(app("main"), app("MAIN"))).toEqual([]);
      expect(marks(app("main"), app("other"))).toHaveLength(1);
    });

    test("a removed schema has no new catalog to compare with: only its whole old name counts", () => {
      const gone = (pipelineAt: string) => resources(`pipelines: { clean: { ${pipelineAt} } }`);
      expect(marks(old, gone("catalog: shop, schema: sales"))).toEqual(["s.: clean schema"]);
      expect(marks(old, gone("catalog: store, schema: sales"))).toEqual([]);
    });

    test("only for the targets where the setting is left behind", () => {
      const perTarget = (name: string, catalog: string) => `resources:
  schemas: { s: { name: ${name}, catalog_name: ${catalog} } }
  pipelines: { clean: { catalog: ${catalog}, schema: sales } }
targets: { dev: { resources: { pipelines: { clean: { schema: ${name} } } } }, prod: {} }\n`;
      const { changes } = compare(perTarget("sales", "shop"), perTarget("sales_v2", "store"));
      expect(changes.filter(({ resource }) => resource.key === "s").map(({ path, targets, oldNameIn }) => [path.join("."), targets, oldNameIn?.length])).toEqual(
        expect.arrayContaining([["name", ["dev"], undefined], ["name", ["prod"], 1], ["catalog_name", ["dev", "prod"], undefined]]),
      );
    });
  });

  test("a secret scope under another name marks each cluster setting that has the old one", () => {
    const text = (name: string) => resources(`secret_scopes: { k: { name: ${name} } }
pipelines: { p: { clusters: [{ label: default, spark_conf: { a.b: "{{secrets/keys/x}}" } }] } }
jobs: { j: { job_clusters: [{ job_cluster_key: c, new_cluster: { spark_env_vars: { K: "{{secrets/KEYS/x}}" } } }], tasks: [{ task_key: t, job_cluster_key: c }] } }`);
    expect(leftIn(text("keys"), text("vault"))).toEqual(["k: p clusters.default.spark_conf.a.b line 4", "k: j job_clusters.c.new_cluster.spark_env_vars.K line 5"]);
    expect(leftIn(text("keys"), text("KEYS"))).toEqual([]);
  });

  test("code isn't searched for the old name, and the output says so", () => {
    const codeEntry = (old: string, now: string) => compare(old, now).notAnalyzed.filter(({ code }) => code === "oldNameInCode");
    expect(codeEntry(resources(schema("a")), resources(schema("b")))).toEqual([{ code: "oldNameInCode", resources: [{ type: "schemas", key: "s" }] }]);
    expect(codeEntry(resources(schema("a")), resources(schema("a").replace("name: a", "name: a, comment: c")))).toEqual([]);
  });
});

test("a bundle with 1,000 jobs and 10,000 tasks stays fast", () => {
  const jobs = Object.fromEntries(
    Array.from({ length: 1000 }, (_, job) => [
      `j${job}`,
      { tasks: Array.from({ length: 10 }, (_, task) => ({ task_key: `t${task}`, ...(task ? { depends_on: [{ task_key: `t${task - 1}` }] } : {}), notebook_task: { notebook_path: "/n", base_parameters: { s: "${resources.schemas.s.name}" } } })) },
    ]),
  );
  const config = { bundle: { name: "b" }, resources: { schemas: { s: { name: "x", catalog_name: "c" } }, jobs }, targets: { dev: {} } } as unknown as VersionToCompare["config"];
  const side = (name: "old" | "new"): VersionToCompare => ({ config, written: new WrittenBundle(name, []), warnings: [] });
  const start = performance.now();
  const { wires } = compareVersions({ old: side("old"), new: side("new") });
  const found = wireFollower(wires, "new", "dev")({ type: "schemas", key: "s" });
  expect(wires).toHaveLength(19_000);
  expect(found).toHaveLength(10_000);
  expect(performance.now() - start).toBeLessThan(5_000);
});

test("a field of a variable that is another variable is filled in, and a loop ends", () => {
  const config = signedOutConfig(["variables: { small: { default: { node: m5d.large, tags: { team: data } } }, cluster: { default: '${var.small}' }, a: { default: '${var.b}' }, b: { default: '${var.a}' } }"]);
  const filler = new VariableFiller(config, undefined);
  expect(filler.text("${var.cluster.node}!")).toBe("m5d.large!");
  expect(filler.value("${var.cluster.tags}")).toEqual({ team: "data" });
  expect(filler.text("${var.cluster.nope}")).toBe("${var.cluster.nope}");
  expect(filler.text("${var.a.x}")).toBe("${var.a.x}");
});
