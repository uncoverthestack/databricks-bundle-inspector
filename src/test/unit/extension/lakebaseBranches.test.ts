import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildBundleOverview } from "../../../bundle/bundleOverview.js";
import { resolveExpressionForPreview, resolveExpressionForTarget } from "../../../bundle/targetResolution.js";
import { itemNote } from "../../../webview/lib/overviewView.js";
import {
  branchById,
  branchCountWords,
  branchStates,
  buildLakebaseProjects,
  cadenceWords,
  durationWords,
  holdsWords,
  parseLakebasePath,
  sourceWords,
  type LakebaseProject,
} from "../../../bundle/lakebaseBranches.js";

// The fixture passed `bundle validate` on CLI v1.28.0 (structural preview and target dev, see its
// README), and the validate output keeps every `${resources...}` reference as written, so the
// YAML stands in for the CLI output.
const bundleRoot = path.resolve(__dirname, "../../fixtures/lakebase-branches");

async function projectsFrom(yaml: string, resolve?: (value: string) => string): Promise<LakebaseProject[]> {
  const config = { bundle: { name: "lakebase_branches" }, resources: (parse(yaml) as { resources: ParsedBundleConfig["resources"] }).resources } as ParsedBundleConfig;
  const graph = await extractBundleGraph(config, bundleRoot);
  return buildLakebaseProjects(graph.nodes, graph.edges, resolve);
}

const fixtureYaml = () => readFileSync(path.join(bundleRoot, "resources/lakebase.yml"), "utf8").replace(/\r\n/g, "\n");

/** The tree as `depth label (source) [states]`, one line per branch. */
function treeLines(project: LakebaseProject): string[] {
  return project.tree.map(({ id, depth }) => {
    const branch = branchById(project, id)!;
    const tags = [branch.isDefault ? "default" : "", branch.isProtected ? "protected" : ""].filter(Boolean);
    const states = branchStates(branch);
    return `${"  ".repeat(depth)}${branch.label}${tags.length ? ` <${tags.join(", ")}>` : ""} | ${sourceWords(branch)} | ${holdsWords(branch)}${states.length ? ` | ${states.join("; ")}` : ""}`;
  });
}

describe("Lakebase branches (issue 543)", () => {
  test("the fixture's project: each branch under the one it was made from, the snapshot branch apart", async () => {
    const [project, ...others] = await projectsFrom(fixtureYaml());
    expect(others).toEqual([]);
    expect(project!.key).toBe("orders_db");
    expect(project!.pgVersion).toBe("17");
    expect(project!.history).toBe("7 days");
    expect(treeLines(project!)).toEqual([
      "production <default> | Made with the project | app_db · orders · used by orders_app",
      "  dev | From production |  | Expires 7 days after it's created",
      "    feature_x | From dev at LSN 0/1A2B3C |  | No read-write endpoint in this bundle",
    ]);
    expect(project!.fromSnapshot.map((id) => branchById(project!, id)!.label)).toEqual(["restore"]);
    expect(sourceWords(branchById(project!, "resources.postgres_branches.restore")!)).toBe("From snapshot daily-20261123");
    expect(branchCountWords(project!)).toBe("3 branches · 1 from a snapshot");
  });

  test("dev's state says when it expires; its endpoint is read-write with its size and suspend time", async () => {
    const [project] = await projectsFrom(fixtureYaml());
    const dev = branchById(project!, "resources.postgres_branches.dev")!;
    expect(branchStates(dev)).toEqual(["Expires 7 days after it's created"]);
    expect(dev.endpoints).toEqual([
      expect.objectContaining({ label: "dev_rw", readWrite: true, typeWords: "read-write", capacity: "0.5 to 2 CU", suspend: "suspends after 5 min" }),
    ]);
    expect(dev.source).toEqual({ kind: "branch", branchId: `${project!.id}#branch:production`, label: "production", implicit: false });
  });

  test("the first branch holds what names it by path, and the app uses it through app_db", async () => {
    const [project] = await projectsFrom(fixtureYaml());
    const production = branchById(project!, `${project!.id}#branch:production`)!;
    expect(production.origin).toBe("project");
    expect(production.endpoints.map((endpoint) => endpoint.label)).toEqual(["prod_rw"]);
    expect(production.held.map((held) => `${held.group}:${held.label}:${held.detail ?? ""}`)).toEqual([
      "postgres_databases:app_db:database app_db",
      "postgres_roles:app_owner:role app_owner",
      "postgres_synced_tables:orders:synced from main.sales.orders, triggered",
    ]);
    expect(production.schedules).toEqual([expect.objectContaining({ label: "daily", cadences: ["Daily at 03:00 UTC, kept 7 days"] })]);
    expect(production.usedBy).toEqual([{ id: "resources.apps.orders_app", label: "orders_app", through: "app_db" }]);
  });

  test("a synced table's sync mode follows where it syncs from (#737)", async () => {
    const detailWith = async (yaml: string) => {
      const [project] = await projectsFrom(yaml);
      return branchById(project!, `${project!.id}#branch:production`)!.held.find((held) => held.group === "postgres_synced_tables")?.detail;
    };
    expect(fixtureYaml()).toContain("scheduling_policy: TRIGGERED");
    expect(await detailWith(fixtureYaml().replace("scheduling_policy: TRIGGERED", "scheduling_policy: continuous"))).toBe(
      "synced from main.sales.orders, continuous",
    );
    // Near miss: a mode the schema doesn't list, or none, is not shown.
    expect(await detailWith(fixtureYaml().replace("scheduling_policy: TRIGGERED", "scheduling_policy: SOMETIMES"))).toBe("synced from main.sales.orders");
    expect(await detailWith(fixtureYaml().replace("      scheduling_policy: TRIGGERED\n", ""))).toBe("synced from main.sales.orders");
  });

  test("a branch in a project the bundle doesn't define stays out, so it keeps its own box", async () => {
    const [project] = await projectsFrom(fixtureYaml());
    expect(project!.memberIds).not.toContain("resources.postgres_branches.reports");
    expect(project!.memberIds.sort()).toEqual(
      [
        "resources.postgres_branches.dev",
        "resources.postgres_branches.feature_x",
        "resources.postgres_branches.restore",
        "resources.postgres_databases.app_db",
        "resources.postgres_endpoints.dev_rw",
        "resources.postgres_endpoints.prod_rw",
        "resources.postgres_roles.app_owner",
        "resources.postgres_snapshot_schedules.daily",
        "resources.postgres_synced_tables.orders",
      ].sort(),
    );
  });

  test("plain paths work like references, and a branch ID with a variable matches once resolved", async () => {
    const yaml = `resources:
  postgres_projects:
    p:
      project_id: shop-\${var.env}
      default_branch: projects/shop-\${var.env}/branches/main
  postgres_branches:
    main:
      parent: projects/shop-\${var.env}
      branch_id: main
      is_protected: true
    dev:
      parent: projects/shop-dev
      branch_id: dev-\${workspace.current_user.short_name}
      expire_time: "2026-12-31T00:00:00Z"
    hotfix:
      parent: projects/shop-dev
      branch_id: hotfix
      source_branch: projects/shop-dev/branches/staging
      source_branch_time: "2026-11-20T08:00:00Z"
  postgres_endpoints:
    rw:
      parent: projects/shop-dev/branches/dev-alice
      endpoint_id: rw
      endpoint_type: ENDPOINT_TYPE_READ_WRITE
      no_suspension: true
`;
    const resolve = (value: string) => value.replace("${var.env}", "dev").replace("${workspace.current_user.short_name}", "alice");
    const [project] = await projectsFrom(yaml, resolve);
    expect(treeLines(project!)).toEqual([
      "main <default, protected> | The project's default branch | ",
      "  dev | From main |  | Expires 2026-12-31T00:00:00Z",
      "staging | Not in this bundle | ",
      "  hotfix | From staging at 2026-11-20T08:00:00Z |  | No read-write endpoint in this bundle",
    ]);
    const dev = branchById(project!, "resources.postgres_branches.dev")!;
    expect(dev.endpoints).toEqual([expect.objectContaining({ label: "rw", suspend: "never suspends" })]);
    expect(branchStates(dev)).toEqual(["Expires 2026-12-31T00:00:00Z"]);
    expect(dev.source).toEqual(expect.objectContaining({ kind: "branch", label: "main", implicit: true }));
  });

  test("without a resolver, a project ID with a variable still matches the same text", async () => {
    const yaml = `resources:
  postgres_projects:
    p:
      project_id: shop-\${var.env}
  postgres_branches:
    b:
      parent: projects/shop-\${var.env}
      branch_id: b
`;
    const [project] = await projectsFrom(yaml);
    expect(project!.memberIds).toEqual(["resources.postgres_branches.b"]);
  });

  test("branches made from each other in a loop are all still listed", async () => {
    const yaml = `resources:
  postgres_projects:
    p:
      project_id: p
  postgres_branches:
    a:
      parent: \${resources.postgres_projects.p.id}
      branch_id: a
      source_branch: \${resources.postgres_branches.b.id}
    b:
      parent: \${resources.postgres_projects.p.id}
      branch_id: b
      source_branch: \${resources.postgres_branches.a.id}
`;
    const [project] = await projectsFrom(yaml);
    expect(project!.tree.map(({ id }) => branchById(project!, id)!.label).sort()).toEqual(["a", "b", "production"]);
  });

  test("a catalog on a branch and a Data API on a database fold in too", async () => {
    const yaml = `resources:
  postgres_projects:
    p:
      project_id: p
  postgres_databases:
    db:
      parent: projects/p/branches/production
      database_id: db
  postgres_catalogs:
    cat:
      catalog_id: shop
      branch: projects/p/branches/production
      postgres_database: db
  postgres_data_apis:
    api:
      parent: projects/p/branches/production/databases/db
    api_by_reference:
      parent: \${resources.postgres_databases.db.id}
`;
    const [project] = await projectsFrom(yaml);
    expect(project!.memberIds.sort()).toEqual([
      "resources.postgres_catalogs.cat",
      "resources.postgres_data_apis.api",
      "resources.postgres_data_apis.api_by_reference",
      "resources.postgres_databases.db",
    ]);
    expect(branchById(project!, `${project!.id}#branch:production`)!.held.map((held) => held.label)).toEqual(["db", "cat", "api", "api_by_reference"]);
  });

  test("no projects, no model", async () => {
    expect(await projectsFrom("resources:\n  postgres_branches:\n    b:\n      parent: projects/x\n")).toEqual([]);
  });

  test("resolves variable expressions in parent, default_branch, source_branch, source_snapshot, database parent, and ON_BRANCH fields (#609)", async () => {
    const yaml = `bundle:
  name: shop
variables:
  env:
    default: dev
  proj_path:
    default: projects/shop-\${var.env}
  def_branch:
    default: \${var.proj_path}/branches/main
  snap_path:
    default: \${var.proj_path}/snapshots/snap-1
  src_branch:
    default: \${var.proj_path}/branches/main
  ep_parent:
    default: \${var.proj_path}/branches/feat
  db_parent:
    default: \${var.proj_path}/branches/main
  lsn_val:
    default: "0/ABCD"
resources:
  postgres_projects:
    p:
      project_id: shop-\${var.env}
      default_branch: \${var.def_branch}
  postgres_branches:
    feat:
      parent: \${var.proj_path}
      branch_id: feat
      source_branch: \${var.src_branch}
      source_branch_lsn: \${var.lsn_val}
    from_snap:
      parent: \${var.proj_path}
      branch_id: from_snap
      source_snapshot: \${var.snap_path}
  postgres_databases:
    db:
      parent: \${var.db_parent}
      database_id: app_db
  postgres_endpoints:
    ep:
      parent: \${var.ep_parent}
      endpoint_id: ep
      endpoint_type: ENDPOINT_TYPE_READ_WRITE
  postgres_data_apis:
    api:
      parent: \${resources.postgres_databases.db.id}
`;
    const config: ParsedBundleConfig = parse(yaml);
    const graph = await extractBundleGraph(config, bundleRoot);
    const resolve = (value: string) => resolveExpressionForTarget(value, config, null).value;
    const [project] = buildLakebaseProjects(graph.nodes, graph.edges, resolve);

    expect(project!.projectId).toBe("shop-dev");
    expect(treeLines(project!)).toEqual([
      "main <default> | Made with the project | db",
      "  feat | From main at LSN 0/ABCD | ",
    ]);
    expect(branchById(project!, `${project!.id}#branch:main`)!.held.map((held) => held.label)).toEqual(["db", "api"]);
    expect(project!.fromSnapshot.map((id) => branchById(project!, id)!.label)).toEqual(["from_snap"]);
    expect(sourceWords(branchById(project!, "resources.postgres_branches.from_snap")!)).toBe("From snapshot snap-1");
    expect(branchById(project!, "resources.postgres_branches.feat")!.endpoints).toHaveLength(1);

    const overview = buildBundleOverview(graph, [], undefined, resolve);
    const lakebase = overview.groups.find((group) => group.id === "lakebase")!;
    expect(lakebase.items.map((item) => item.id)).toEqual(["resources.postgres_projects.p"]);
    expect(itemNote(overview, lakebase.items[0]!)).toBe("Postgres project · 3 branches");
  });

  test("rejects unresolved variable placeholders from creating bogus literal project/branch/snapshot IDs (#609)", async () => {
    const yaml = `resources:
  postgres_projects:
    p:
      project_id: orders
      default_branch: projects/orders/branches/\${var.missing_default}
  postgres_branches:
    b:
      parent: projects/orders
      branch_id: dev
      source_branch: projects/orders/branches/\${var.missing_src}
    snap_b:
      parent: projects/orders
      branch_id: snap_b
      source_snapshot: projects/orders/snapshots/\${var.missing_snap}
  postgres_endpoints:
    ep:
      parent: projects/orders/branches/\${var.missing_ep_branch}
      endpoint_id: ep
      endpoint_type: ENDPOINT_TYPE_READ_WRITE
`;
    const [project] = await projectsFrom(yaml);
    const labels = project!.branches.map((branch) => branch.label);
    expect(labels).not.toContain("${var.missing_default}");
    expect(labels).not.toContain("${var.missing_src}");
    expect(labels).not.toContain("${var.missing_ep_branch}");
    expect(branchById(project!, "resources.postgres_branches.b")!.source).toEqual({ kind: "none" });
    expect(branchById(project!, "resources.postgres_branches.snap_b")!.source).toEqual({ kind: "none" });
  });
});

describe("Lakebase on the overview (issue 543)", () => {
  test("one box per project, which takes the lines and problems of what folds into it", async () => {
    const config = { bundle: { name: "lakebase_branches" }, resources: (parse(fixtureYaml()) as { resources: ParsedBundleConfig["resources"] }).resources } as ParsedBundleConfig;
    const graph = await extractBundleGraph(config, bundleRoot);
    const overview = buildBundleOverview(graph, [
      { severity: "warning", resourceId: "resources.postgres_endpoints.dev_rw" },
      { severity: "error", resourceId: "resources.postgres_branches.reports" },
    ]);
    const lakebase = overview.groups.find((group) => group.id === "lakebase")!;
    expect(lakebase.items.map((item) => item.label)).toEqual(["orders_db", "reports"]);
    const project = lakebase.items[0]!;
    expect(itemNote(overview, project)).toBe("Postgres project · 4 branches");
    expect(project.problems).toEqual({ errors: 0, warnings: 1 });
    expect(lakebase.items[1]!.problems).toEqual({ errors: 1, warnings: 0 });
    expect(overview.links.map((link) => `${link.from} -> ${link.to}`)).toEqual(["resources.apps.orders_app -> resources.postgres_projects.orders_db"]);
  });
});

describe("Lakebase words", () => {
  test("paths", () => {
    expect(parseLakebasePath("${resources.postgres_projects.p.id}/branches/production")).toEqual({ projectKey: "p", branchText: "production" });
    expect(parseLakebasePath("${resources.postgres_branches.dev.name}")).toEqual({ branchKey: "dev" });
    expect(parseLakebasePath("projects/a/branches/b/databases/c")).toEqual({ projectText: "a", branchText: "b", databaseText: "c" });
    expect(parseLakebasePath("projects/a/snapshots/s1")).toEqual({ projectText: "a", snapshotText: "s1" });
    expect(parseLakebasePath("${resources.jobs.j.id}")).toBeUndefined();
    expect(parseLakebasePath("main")).toBeUndefined();
    expect(parseLakebasePath(3)).toBeUndefined();
  });

  test("durations", () => {
    expect(durationWords("604800s")).toBe("7 days");
    expect(durationWords("86400s")).toBe("1 day");
    expect(durationWords("7200s")).toBe("2 hours");
    expect(durationWords("300s")).toBe("5 min");
    expect(durationWords("45s")).toBe("45 seconds");
    expect(durationWords("${var.ttl}")).toBe("${var.ttl}");
    expect(durationWords(undefined)).toBeUndefined();
  });

  test("snapshot cadences", () => {
    expect(cadenceWords({ daily_schedule: { hour: 3 }, retention: "604800s" })).toBe("Daily at 03:00 UTC, kept 7 days");
    expect(cadenceWords({ weekly_schedule: { day_of_week: "SUNDAY", hour: 22 } })).toBe("Weekly on Sunday at 22:00 UTC");
    expect(cadenceWords({ monthly_schedule: { day: 1 } })).toBe("Monthly on day 1");
    expect(cadenceWords({ retention: "60s" })).toBeUndefined();
  });
});

describe("Lakebase page with no target: a value no target deploys stays as written", () => {
  const nodes = [
    { id: "resources.postgres_projects.app", resourceGroup: "postgres_projects", resourceKey: "app", nodeType: "resource", data: { project_id: "app" } },
    {
      id: "resources.postgres_endpoints.rw",
      resourceGroup: "postgres_endpoints",
      resourceKey: "rw",
      nodeType: "resource",
      data: { parent: "${resources.postgres_projects.app.name}/branches/production", endpoint_type: "ENDPOINT_TYPE_READ_WRITE", autoscaling_limit_max_cu: "${var.max_cu}" },
    },
  ];
  const capacity = (config: ParsedBundleConfig, target: string | null) => {
    const [project] = buildLakebaseProjects(nodes as never, [], (value) => resolveExpressionForPreview(value, config, target));
    return project?.branches.flatMap((branch) => branch.endpoints)[0]?.capacity;
  };

  test("every target replaces the default: not shown as 1 CU, which no target deploys", () => {
    const config: ParsedBundleConfig = {
      bundle: { name: "lb" },
      variables: { max_cu: { default: "1" } },
      targets: { dev: { variables: { max_cu: "2" } }, prod: { variables: { max_cu: "8" } } },
    };
    expect(capacity(config, null)).toBe("up to ${var.max_cu} CU");
    expect(capacity(config, "prod")).toBe("up to 8 CU");
  });

  test("control: a target that keeps the default shows it", () => {
    const config: ParsedBundleConfig = {
      bundle: { name: "lb" },
      variables: { max_cu: { default: "1" } },
      targets: { dev: {}, prod: { variables: { max_cu: "8" } } },
    };
    expect(capacity(config, null)).toBe("up to 1 CU");
  });
});
