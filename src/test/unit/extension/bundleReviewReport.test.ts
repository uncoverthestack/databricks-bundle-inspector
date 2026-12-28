import { describe, expect, test } from "@jest/globals";
import { parse } from "yaml";
import { bundleReviewReport, bundleShortSummary, type BundleReviewContext } from "../../../bundle/bundleReviewReport.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import type { InspectorIssue } from "../../../bundle/issues.js";
import { REVIEW_REPORT_MAX_CHARACTERS, jobReviewReport } from "../../../bundle/reviewReport.js";
import { reportLocation } from "../../../bundle/reportLocation.js";
import { buildPipelineView, pipelineReviewSummary } from "../../../webview/lib/pipelineView.js";

const context: BundleReviewContext = {
  bundleRoot: "/repo", targetLabel: "structural preview", structuralPreview: true,
  cliVersion: "1.26.0", extensionVersion: "0.7.0", checkedAt: new Date("2026-11-12T12:00:00Z"),
};
const fixture = (): ParsedBundleConfig => ({
  bundle: { name: "sales" },
  variables: { schema: { default: "daily" }, unresolved: {} },
  resources: {
    jobs: {
      clean: { name: "Clean", tasks: [] },
      daily: { name: "Daily", tasks: [{ task_key: "load", pipeline_task: { pipeline_id: "${resources.pipelines.ingest.id}" } }] },
    },
    pipelines: { ingest: { name: "Ingest", catalog: "main", schema: "${resources.schemas.data.name}", libraries: [] } },
    catalogs: { main: { name: "main" } },
    schemas: { data: { name: "${var.schema}", catalog_name: "main" } },
    volumes: { raw: { name: "raw", catalog_name: "main", schema_name: "daily" } },
    sql_warehouses: { wh: { name: "Warehouse" } },
    clusters: { shared: { cluster_name: "Shared" } },
    secret_scopes: { scope: { name: "Scope" } },
    dashboards: { dash: { display_name: "Dashboard" } },
  },
} as ParsedBundleConfig);
const problem = (n = 1, severity: InspectorIssue["severity"] = "error"): InspectorIssue => ({
  id: String(n), kind: "missing_file", severity, title: `Problem ${n}`, detail: `Full explanation ${n}`,
  taskId: "resources.jobs.daily.tasks.load", taskName: "load", file: "/repo/resources/daily.yml", line: n,
});
async function report(parsed = fixture(), issues: InspectorIssue[] = [], ctx = context) {
  const graph = await extractBundleGraph(parsed);
  return bundleReviewReport(parsed, graph, issues, ctx);
}

describe("the whole bundle's short summary (#1312)", () => {
  const short = async (parsed = fixture(), issues: InspectorIssue[] = [], ctx = context) =>
    bundleShortSummary(parsed, await extractBundleGraph(parsed), issues, ctx);

  test("a clean bundle: what it holds, no issues, and what wasn't checked", async () => {
    expect((await short()).split("\n")).toEqual([
      "## Databricks Bundle Review", "",
      "Bundle: sales",
      "Target: structural preview",
      "Holds: 2 jobs, 1 pipeline, 1 catalog, 1 schema, 1 volume, 1 SQL warehouse, 1 cluster, 1 secret scope, 1 dashboard, 2 variables", "",
      "### Issues",
      "- No issues detected in this bundle.", "",
      "### Not checked",
      "- The workspace: this structural preview reads the bundle's files without a login.",
      "- Resource types with no checks yet: catalogs, SQL warehouses.",
    ]);
  });

  test("errors come first, each with its job, task, file and line, and the rest are counted", async () => {
    const markdown = await short(fixture(), [problem(1, "warning"), ...Array.from({ length: 14 }, (_, i) => problem(i + 2))]);
    expect(markdown).toContain("### Issues (14 errors, 1 warning)");
    const rows = markdown.split("\n").filter((line) => /^- \*\*/.test(line));
    expect(rows).toHaveLength(12);
    expect(rows[0]).toBe("- **Error** · daily / load: Problem 2: Full explanation 2 (resources/daily.yml:2)");
    expect(markdown).toContain("- ...and 3 more.");
    expect(markdown).not.toMatch(/\| |<details>|mermaid/);
  });

  test("the same finding in three places is one row, in two places it is two, and the count left stays right", async () => {
    const same = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ ...problem(from + i), title: `Same ${from}`, detail: "x" }));
    const markdown = await short(fixture(), [...same(3, 1), ...same(2, 10), ...Array.from({ length: 12 }, (_, i) => problem(i + 20))]);
    expect(markdown).toContain("- **Error** · daily / load and 2 more places: Same 1: x (resources/daily.yml:1)");
    expect(markdown.match(/Same 10/g)).toHaveLength(2);
    // 17 findings: 3 on the first row, then 11 rows of one.
    expect(markdown).toContain("- ...and 3 more.");
  });

  test("from a graph that is out of date, the summary and the report say so first", async () => {
    const afterTitle = (text: string) => text.slice(text.indexOf("\n"));
    const line = "\n\n**Out of date:** the last check didn't finish. This is the last version that could be checked.\n\n";
    const outOfDate = { ...context, outOfDate: "notChecked" } as const;
    expect(afterTitle(await short(fixture(), [], outOfDate)).startsWith(line)).toBe(true);
    expect(afterTitle(await report(fixture(), [], outOfDate)).startsWith(line)).toBe(true);
    expect(await short(fixture(), [])).not.toContain("Out of date");
  });

  test("notes and ignored findings are counted, and what wasn't checked is no issue", async () => {
    const notChecked = { ...problem(2, "info"), kind: "path_not_checked", title: "Path set by a variable" } as InspectorIssue;
    const markdown = await short(fixture(), [problem(1, "info"), notChecked], { ...context, ignored: [problem(3)] });
    expect(markdown).toContain("- No issues detected in this bundle.\n- 1 note not listed here.\n- 1 ignored by a `dabi-ignore` comment.");
    expect(markdown.split("### Not checked")[1]).toContain("- Path set by a variable (resources/daily.yml:2)");
  });

  test("code that isn't read in several tasks is one line, and a job only one target has is named", async () => {
    const parsed = fixture();
    const wheel = (task_key: string) => ({ task_key, python_wheel_task: { package_name: "p", entry_point: "e" } });
    parsed.resources!.jobs = { daily: { name: "Daily", tasks: [wheel("a"), wheel("b")] } } as never;
    const graph = await extractBundleGraph(parsed, "/repo");
    graph.targetOnlyJobs = [{ jobKey: "nightly", targets: ["prod"] }];
    const markdown = bundleShortSummary(parsed, graph, [], context);
    expect(markdown.match(/wheel code isn't read/g)).toHaveLength(1);
    expect(markdown).toContain("- Python wheel code isn't read (several tasks).");
    expect(markdown).toContain('- Job "nightly" is only in target "prod": pick prod to check it.');
  });

  test("private values are left out and bundle text stays text", async () => {
    const parsed = fixture();
    parsed.bundle.name = "sales @team <b>[x](https://evil)";
    parsed.variables = { outside: { default: "d", value: "PRIVATE-OUTSIDE" } } as never;
    parsed.workspace = { host: "https://private-host", current_user: { userName: "alice@private.org" } } as never;
    const markdown = await short(parsed, [{ ...problem(), detail: "PRIVATE-OUTSIDE https://private-host alice@private.org" }], {
      ...context, structuralPreview: false, targetName: "dev", targetLabel: "dev", outsideVariables: [{ name: "outside", source: "environment" }],
    });
    expect(markdown).not.toMatch(/PRIVATE-|private-host|private\.org|@team|<b>|\]\(https:\/\//);
    expect(markdown).not.toContain("The workspace:");
  });
});

describe("the short summary: cases found by trying to break it (#1312)", () => {
  const summary = async (parsed: ParsedBundleConfig, issues: InspectorIssue[] = [], ctx = context) => {
    return bundleShortSummary(parsed, await extractBundleGraph(parsed), issues, ctx);
  };
  const onDev = (value: string) => {
    const parsed = fixture();
    parsed.variables = { env: { default: "q", value } } as never;
    return [parsed, [], { ...context, structuralPreview: false, targetLabel: "dev", targetName: "dev", outsideVariables: [{ name: "env", source: "environment" }] }] as const;
  };

  test("an outside value that equals the target's name doesn't hide the target", async () => {
    const [parsed, , ctx] = onDev("dev");
    const short = await summary(parsed, [], ctx as BundleReviewContext);
    expect(short).toContain("Target: dev\n");
  });

  test("a target named after the signed-in user stays hidden", async () => {
    const parsed = fixture();
    parsed.workspace = { current_user: { short_name: "alice" } } as never;
    const short = await summary(parsed, [], { ...context, structuralPreview: false, targetLabel: "alice", targetName: "alice" });
    expect(short).not.toContain("alice");
  });

  test.each(["1", "2", "job", "app"])("an outside value %s doesn't hide the summary's own counts and words", async (value) => {
    const [parsed, , ctx] = onDev(value);
    expect(await summary(parsed, [], ctx as BundleReviewContext)).toContain("Holds: 2 jobs, 1 pipeline, 1 catalog,");
  });

  test("very long messages give way, and the count of what is left stays right", async () => {
    const short = await summary(fixture(), Array.from({ length: 14 }, (_, i) => ({ ...problem(i + 1), detail: `${i}${"x".repeat(9_000)}` })));
    expect(short.length).toBeLessThanOrEqual(REVIEW_REPORT_MAX_CHARACTERS);
    const rows = short.split("\n").filter((line) => line.startsWith("- **Error**")).length;
    expect(rows).toBeGreaterThan(0);
    expect(short).toContain(`- ...and ${14 - rows} more.`);
  });

  test("jobs defined in Python are said to be unchecked, so an empty bundle never reads as clean", async () => {
    const short = await summary(Object.assign(fixture(), { resources: {}, variables: {}, python: { resources: ["resources:load"] } }));
    expect(short).toContain("Holds: no resources");
    expect(short.split("### Not checked")[1]).toContain("- Jobs and pipelines defined in Python (python: resources:) aren't checked");
  });

  test("one notebook mistake run by two tasks counts once, as in the status bar", async () => {
    const mistake = (task: string) => ({ ...problem(1), id: `run-target:${task}`, title: "Can't find it", taskName: task });
    const short = await summary(fixture(), [mistake("load"), mistake("clean_up")]);
    expect(short).toContain("### Issues (1 error, 0 warnings)");
    expect(short).toContain("- **Error** · load and 1 more task: ");
  });

  test("a message over several lines stays one row", async () => {
    const short = await summary(fixture(), [{ ...problem(1), detail: "one\r\n- two\n### three" }]);
    expect(short).toContain("Problem 1: one - two ### three (");
  });
});

describe("what the whole-bundle review says about its target and Python (#1311)", () => {
  const onTarget = (target: string): BundleReviewContext => ({
    ...context, structuralPreview: false, targetLabel: target, targetName: target, outsideVariables: [{ name: "env", source: "environment" }],
  });

  test("an outside value that equals the target's name doesn't hide the target", async () => {
    const markdown = await report(Object.assign(fixture(), { variables: { env: { default: "q", value: "dev" } } }), [], onTarget("dev"));
    expect(markdown).toContain("| Target | dev |");
    expect(markdown).toContain("| env | omitted |");
  });

  test("a target named after the signed-in user stays hidden", async () => {
    const markdown = await report(Object.assign(fixture(), { workspace: { current_user: { short_name: "alice" } } }), [], onTarget("alice"));
    expect(markdown).not.toContain("alice");
  });

  test("jobs defined in Python are said to be unchecked", async () => {
    const line = "- Jobs and pipelines defined in Python (python: resources:) aren't checked";
    expect((await report(Object.assign(fixture(), { python: { resources: ["resources:load"] } }))).split("### Not checked")[1]).toContain(line);
    expect(await report()).not.toContain(line);
  });
});

describe("whole-bundle review (#410)", () => {
  test("inventories every resource kind, variables, relationships, counts and provenance", async () => {
    const markdown = await report();
    for (const heading of ["Jobs", "Pipelines", "Catalogs", "Schemas", "Volumes", "SQL warehouses", "Clusters", "Secret scopes", "Other resources: dashboards", "Variables"]) expect(markdown).toContain(`#### ${heading}`);
    expect(markdown).toContain("10 resources, 2 variables");
    expect(markdown).toContain("| Databricks CLI | 1.26.0 |");
    expect(markdown).toContain("| Checked | 2026-11-12T12:00:00.000Z |");
    expect(markdown).toContain("main.daily.raw");
    expect(markdown).toContain("schemas.data");
    expect(markdown).toContain("not checked yet");
    expect(markdown).toContain("unresolved");
    expect(markdown).not.toContain("Selected job");
    expect(markdown.indexOf("### Inventory")).toBeLessThan(markdown.indexOf("### Not checked"));
    expect(markdown.indexOf("### Not checked")).toBeLessThan(markdown.indexOf("### Bundle diagram"));
    // The pipeline's schema link (#403) is in the shared overview model.
    const schemaTable = markdown.split("#### Schemas")[1]!.split("#### Volumes")[0]!;
    expect(schemaTable).toContain("ingest");
  });

  test("problem rows lead each table, clean rows fold, summaries stop at three, details include every finding", async () => {
    const markdown = await report(fixture(), Array.from({ length: 16 }, (_, i) => problem(i + 1, i === 0 ? "warning" : "error")));
    const jobs = markdown.split("#### Jobs")[1]!.split("#### Pipelines")[0]!;
    expect(jobs.indexOf("| daily |")).toBeLessThan(jobs.indexOf("<details>"));
    expect(jobs.indexOf("<details>")).toBeLessThan(jobs.indexOf("| clean |"));
    expect(jobs).toContain("and 13 more");
    expect(markdown).toContain("Full explanation 16");
    expect(markdown).toContain("resources/daily.yml:16");
    expect(markdown).toContain("**daily / load**");
    expect(markdown.indexOf("### Errors")).toBeLessThan(markdown.indexOf("### Warnings"));
    expect(markdown).toContain("Files with problems");
  });

  test("a clean bundle says none for checked resources and explicitly names unchecked groups", async () => {
    const markdown = await report();
    expect(markdown).toContain("**0 errors, 0 warnings**");
    expect(markdown).toContain("<summary>2 jobs with no reported problems</summary>");
    expect(markdown).toContain("Resource groups with no checks yet: catalogs, sql\\_warehouses.");
    expect(markdown).toContain("Resource groups with only some settings checked: schemas (name), volumes (name), dashboards (file).");
    const row = (key: string) => markdown.split("\n").find((line) => line.startsWith(`| ${key} |`));
    expect(row("raw")).toMatch(/\| none \|$/);
    // This dashboard names no file, so nothing of it was checked.
    expect(row("dash")).toMatch(/\| not checked yet \|$/);
    expect(markdown).toContain("| scope | Scope |");
  });

  test("file totals include the bundle definition and includes that define no resources", async () => {
    const markdown = await report(fixture(), [], { ...context, bundleFiles: ["/repo/databricks.yml", "/repo/variables.yml"] });
    expect(markdown).toContain("2 files.");
    expect(markdown).toContain("2 files with no reported problems.");
  });

  test.each([50, 51])("a diagram is drawn through 50 resources, not 51 (%i)", async count => {
    const parsed = { bundle: { name: "many" }, resources: { jobs: Object.fromEntries(Array.from({ length: count }, (_, i) => [`j${i}`, { tasks: [] }])) } } as ParsedBundleConfig;
    const markdown = await report(parsed);
    expect(markdown.includes("```mermaid")).toBe(count === 50);
    if (count === 51) expect(markdown).toContain("51 resources, more than 50");
  });

  test("the picture uses error and warning styles and links only known resources", async () => {
    const markdown = await report(fixture(), [problem(), { ...problem(2, "warning"), taskId: undefined, resourceId: "resources.pipelines.ingest" } as unknown as InspectorIssue]);
    expect(markdown).toMatch(/\["jobs: daily"\]:::error/);
    expect(markdown).toMatch(/\["pipelines: ingest"\]:::warn/);
    expect(markdown).toMatch(/r\d+ --> r\d+/);
  });

  test("real-target values retain default, target and lookup provenance; outside values are omitted everywhere", async () => {
    const parsed = fixture();
    parsed.bundle = { ...parsed.bundle, target: "dev", mode: "development" } as ParsedBundleConfig["bundle"];
    parsed.variables = {
      ordinary: { default: "repository", value: "repository" },
      target: { default: "target-value", value: "target-value" },
      lookup: { lookup: { warehouse: "shared" }, value: "warehouse-id" },
      external: { default: "default", value: "PRIVATE-OUTSIDE" },
      noDefault: { value: "PRIVATE-NODEFAULT" },
      complex: { type: "complex", value: { token: "PRIVATE-NESTED" } },
    };
    parsed.targets = { dev: { variables: { target: "target-value" } } };
    parsed.workspace = { host: "https://private-host", current_user: { userName: "private-user@example.org", short_name: "private-user", displayName: "Private Person" } };
    parsed.resources!.schemas = { d: { catalog_name: "main", name: "dev_private-user_daily" } };
    parsed.resources!.jobs = { daily: { name: "[dev private-user] PRIVATE-OUTSIDE-PRIVATE-NODEFAULT-PRIVATE-NESTED", tasks: [] } };
    const markdown = await report(parsed, [{ ...problem(), detail: "PRIVATE-OUTSIDE https://private-host Private Person" }], { ...context, structuralPreview: false, targetName: "dev", targetLabel: "dev" });
    expect(markdown).toContain("| Mode | development |");
    expect(markdown).toContain("| ordinary | repository | default |");
    expect(markdown).toContain("| target | target-value | target |");
    expect(markdown).toContain("| lookup | warehouse-id | lookup |");
    expect(markdown).toContain("outside repository; value omitted");
    expect(markdown).not.toMatch(/PRIVATE-|private-host|private-user|Private Person/);
  });

  test("preview values stay as written, including expressions, and no workspace is implied", async () => {
    const parsed = fixture();
    parsed.variables = { derived: { default: "${var.schema}_suffix" } };
    const markdown = await report(parsed);
    expect(markdown).toContain("${var.schema}");
    expect(markdown).toContain("as written; unresolved");
    expect(markdown).toContain("without a login");
  });

  test("variable consumers include target-only declarations and other variables, labelled as written", async () => {
    const parsed = fixture();
    parsed.variables = { v: { default: "value", value: "value" }, derived: { default: "${var.v}-suffix" } };
    parsed.targets = { dev: { resources: { jobs: { daily: { name: "${var.v}" } } } } };
    const markdown = await report(parsed, [], { ...context, structuralPreview: false, targetName: "dev", targetLabel: "dev" });
    expect(markdown).toContain("Used by (as written)");
    expect(markdown).toContain("jobs.daily (dev override), variable derived");
  });

  test("a short outside value is omitted where it stands alone, not inside other words or line numbers", async () => {
    const outside = (value: string, jobName: string) => {
      const parsed = fixture();
      parsed.variables = { outside: { default: "old", value } };
      parsed.resources!.jobs = { daily: { name: jobName, tasks: [{ task_key: "load", pipeline_task: { pipeline_id: "x" } }] } } as never;
      return report(parsed, [{ ...problem(12), detail: `Full explanation ${value}` }], { ...context, structuralPreview: false, targetName: "dev" });
    };
    const one = await outside("1", "Daily orders 1");
    expect(one).toContain("resources/daily.yml:12");
    expect(one).toContain("Daily orders \\[omitted\\]");
    expect(one).toContain("| outside | omitted | outside repository; value omitted |");
    const letter = await outside("r", "Daily orders");
    expect(letter).toContain("Daily orders");
    expect(letter).toContain("resources/daily.yml:12");
    // Joined to other text by _ or -, a short value is still its own word.
    const word = await outside("dev", "dev_sales dev-x devices");
    expect(word).toContain("\\[omitted\\]\\_sales \\[omitted\\]-x devices");
  });

  test("a longer outside value is omitted wherever it appears, even inside a word", async () => {
    const parsed = fixture();
    parsed.variables = { outside: { default: "old", value: "Tok9x" } };
    parsed.resources!.jobs = { daily: { name: "a-Tok9x-b xTok9xy", tasks: [] } };
    const markdown = await report(parsed, [], { ...context, structuralPreview: false, targetName: "dev" });
    expect(markdown).not.toContain("Tok9x");
    expect(markdown).toContain("a-\\[omitted\\]-b x\\[omitted\\]y");
  });

  test("a one-character outside value is omitted without rewriting Markdown or diagram identifiers", async () => {
    const parsed = fixture();
    parsed.variables = { outside: { default: "old", value: "r" } };
    const markdown = await report(parsed, [], { ...context, structuralPreview: false, targetName: "dev" });
    expect(markdown).toContain("```mermaid\nflowchart LR\n");
    expect(markdown).toContain("classDef resource");
    expect(markdown).toContain("| Variable | Value | Source |");
  });

  test("huge clean inventories lose the picture before folded rows, with an explicit omission", async () => {
    const parsed = fixture();
    parsed.resources!.jobs = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`j${i}`, { name: "a".repeat(2000), tasks: [] }]));
    const markdown = await report(parsed, [problem()]);
    expect(markdown.length).toBeLessThanOrEqual(REVIEW_REPORT_MAX_CHARACTERS);
    expect(markdown).toContain("the bundle diagram, the folded rows with no problems");
    expect(markdown).toContain("Full explanation 1");
  });

  test("thousands of broken rows and very long metadata still produce complete Markdown under the cap", async () => {
    const parsed = fixture();
    parsed.resources!.jobs = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`j${i}`, { name: "a".repeat(200), tasks: [] }]));
    const issues = Array.from({ length: 600 }, (_, i) => ({ ...problem(i), taskId: `resources.jobs.j${i}.tasks.x`, resourceId: `resources.jobs.j${i}`, detail: "detail".repeat(1000) }));
    const markdown = await report(parsed, issues);
    expect(markdown.length).toBeLessThanOrEqual(REVIEW_REPORT_MAX_CHARACTERS);
    expect(markdown).toContain("Left out");
    expect(markdown).toContain("### Not checked");
    const enormous = await report({ ...parsed, bundle: { name: "x".repeat(80_000) } });
    expect(enormous.length).toBeLessThanOrEqual(REVIEW_REPORT_MAX_CHARACTERS);
    expect(enormous).toContain("Left out");
  });

  test("resource names cannot inject Markdown rows, HTML or Mermaid syntax", async () => {
    const parsed = fixture();
    parsed.resources!.jobs = { 'bad"]\nend\nclick x "https://evil"': { name: "<details>|[link](https://evil)\n## hi", tasks: [] } };
    const markdown = await report(parsed);
    expect(markdown).toContain("&lt;details&gt;");
    expect(markdown).not.toContain('\nclick x');
    expect(markdown).not.toContain('[link](https://evil)');
  });
});

describe("copied report locations", () => {
  test.each([
    ["/repo/a/same.yml", "/repo", "a/same.yml:7"],
    ["/repo/b/same.yml", "/repo", "b/same.yml:7"],
    ["/outside/same.yml", "/repo", "/outside/same.yml:7"],
    ["/repo-other/same.yml", "/repo", "/repo-other/same.yml:7"],
    ["C:\\repo\\a\\same.yml", "C:\\repo", "a/same.yml:7"],
  ])("%s from %s", (file, root, expected) => expect(reportLocation(file, 7, root)).toBe(expected));

  test("bundle, job and pipeline distinguish duplicate basenames and preserve outside locations", async () => {
    const parsed = fixture();
    const graph = await extractBundleGraph(parsed);
    const issues = ["/repo/a/same.yml", "/repo/b/same.yml", "/outside/same.yml"].map((file, i) => ({ ...problem(i + 1), file }));
    const bundle = bundleReviewReport(parsed, graph, issues, context);
    const job = jobReviewReport(parsed, graph, "daily", issues, context);
    const pipelineIssues = issues.map(issue => ({ ...issue, taskId: undefined, resourceId: "resources.pipelines.ingest" }));
    const pipeline = pipelineReviewSummary(buildPipelineView(graph, parsed, "ingest", pipelineIssues)!, { bundleName: "sales", targetLabel: "dev", bundleRoot: "/repo" });
    for (const markdown of [bundle, job, pipeline]) {
      expect(markdown).toContain("a/same.yml:1"); expect(markdown).toContain("b/same.yml:2"); expect(markdown).toContain("/outside/same.yml:3");
    }
  });
});

describe("variable report edge cases (#609)", () => {
  test("ignores escaped $${var.x} in Used by and does not mark escaped literal values as unresolved", async () => {
    const parsed = fixture();
    parsed.variables = {
      x: { default: "val" },
      escaped: { default: "$${var.x}" },
    };
    parsed.resources!.jobs!.clean = {
      name: "Clean",
      tasks: [{ task_key: "t", notebook_task: { notebook_path: "./n.py", base_parameters: { a: "$${var.x}" } } }],
    } as unknown as NonNullable<NonNullable<ParsedBundleConfig["resources"]>["jobs"]>[string];
    const markdown = await report(parsed);
    const varsSection = markdown.split("#### Variables")[1]!;
    expect(varsSection).toContain("| x | val | default |");
    // Zero-width spaces around the first dollar sign: GitHub would show two such values on a line as a formula.
    expect(varsSection).toContain("| escaped | \u200b$\u200b${var.x} | default |  | none |");
    expect(varsSection).not.toContain("jobs.clean");
  });

  test("resolves Lakebase project branches using variable defaults in bundle review", async () => {
    const parsed: ParsedBundleConfig = parse(`bundle:
  name: lakebase
variables:
  parent:
    default: projects/orders
resources:
  postgres_projects:
    p:
      project_id: orders
  postgres_branches:
    dev:
      parent: \${var.parent}
      branch_id: dev
  apps:
    web:
      name: web
      resources:
        - name: db
          postgres:
            branch: \${resources.postgres_branches.dev.id}
            permission: CAN_CONNECT_AND_CREATE
`);
    const markdown = await report(parsed);
    const projectsSection = markdown.split("#### Other resources: postgres\\_projects")[1]!.split("####")[0]!;
    expect(projectsSection).toContain("| p |  | web |");
    expect(markdown).toMatch(/r\d+ --> r\d+/);
  });
});

describe("bundle settings in review report (#901)", () => {
  test("renders shared bundle settings before Inventory when set and omits section when absent", async () => {
    const withoutSettings = await report();
    expect(withoutSettings).not.toContain("### Bundle settings");

    const parsed: ParsedBundleConfig = {
      ...fixture(),
      bundle: { name: "sales", cluster_id: "0123-shared" },
      presets: { name_prefix: "dev_", tags: { env: "dev", team: "data" }, custom_opt: "on" },
      run_as: { service_principal_name: "sp-sales" },
      permissions: [{ group_name: "analysts", level: "CAN_VIEW" }],
      artifacts: { whl: { type: "whl", path: "./pkg" } },
      python: { venv_path: ".venv" },
    };
    const withSettings = await report(parsed);

    expect(withSettings).toContain("### Bundle settings");
    expect(withSettings.indexOf("### Bundle settings")).toBeLessThan(withSettings.indexOf("### Inventory"));
    expect(withSettings).toContain("| Cluster | Cluster ID | 0123-shared |");
    expect(withSettings).toContain("| Runs as | Service principal | sp-sales |");
    expect(withSettings).toContain("| Permissions | analysts | Can view |");
    expect(withSettings).toContain("| Presets | Tags | env: dev<br>team: data |");
    expect(withSettings).toContain("| Artifact whl | Type | whl |");
    expect(withSettings).toContain("| Python | Virtual environment | .venv |");
    expect(withSettings).toContain("| Also set | presets.custom\\_opt | set |");
  });

  test("does not claim bundle settings were omitted on large bundles with no bundle settings", async () => {
    const parsed = fixture();
    parsed.resources!.jobs = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`j${i}`, { name: "a".repeat(2000), tasks: [] }]));
    const markdown = await report(parsed, [problem()]);
    expect(markdown.length).toBeLessThanOrEqual(REVIEW_REPORT_MAX_CHARACTERS);
    expect(markdown).not.toContain("the bundle settings");
  });

  test("redacts emails, workspace hosts, outside variables, and escapes Markdown or HTML in bundle settings", async () => {
    const parsed = fixture();
    parsed.variables = {
      secret_prefix: { default: "safe", value: "SECRET-OUTSIDE-PREFIX" },
    };
    parsed.workspace = { host: "https://private-workspace.example" };
    parsed.run_as = { user_name: "alice@private.org" };
    parsed.permissions = [{ user_name: "bob@private.org", level: "CAN_MANAGE" }];
    parsed.presets = {
      name_prefix: "SECRET-OUTSIDE-PREFIX-[click](https://evil) <script>alert(1)</script> | https://private-workspace.example",
      tags: { mention: "@team" },
    };

    const markdown = await report(parsed, [], {
      ...context,
      structuralPreview: false,
      targetName: "prod",
      targetLabel: "prod",
    });

    const settingsSection = markdown.split("### Bundle settings")[1]!.split("### Inventory")[0]!;
    expect(settingsSection).not.toContain("alice@private.org");
    expect(settingsSection).not.toContain("bob@private.org");
    expect(settingsSection).not.toContain("SECRET-OUTSIDE-PREFIX");
    expect(settingsSection).not.toContain("private-workspace.example");
    expect(settingsSection).toContain("\\[user omitted\\]");
    expect(settingsSection).toContain("\\[omitted\\]");
    expect(settingsSection).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(settingsSection).toContain("\\[click\\](https:\u200b//evil)");
    expect(settingsSection).toContain("\\|");
    expect(settingsSection).toContain("mention: \\[user omitted\\]");
  });
});
