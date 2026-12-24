import { describe, test, expect } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import {
  bundleContents,
  bundleForFile,
  bundleSummary,
  checkingView,
  checkStateOf,
  describeContents,
  orderForPicking,
  statusBarList,
  statusBarView,
  TOOLTIP_BUNDLE_LIMIT,
  type BundleCheckState,
  type BundleCount,
  type BundleStatus,
} from "../../../extension/statusBar.js";

describe("checkStateOf", () => {
  test("tells a missing CLI from other failures", () => {
    expect(checkStateOf({ ok: true })).toBe("checked");
    expect(checkStateOf({ ok: false, error: { errorCode: "CLI_NOT_FOUND" } })).toBe("cli_missing");
    expect(checkStateOf({ ok: false, error: { errorCode: "CLI_NOT_EXECUTABLE" } })).toBe("cli_missing");
    expect(checkStateOf({ ok: false, error: { errorCode: "VALIDATION_TIMEOUT" } })).toBe("failed");
    expect(checkStateOf({ ok: false, error: {} })).toBe("failed");
  });
});

describe("bundleSummary", () => {
  const none = { problems: 0, notes: 0 };

  test("covers every state in a few words", () => {
    expect(bundleSummary(undefined, none)).toBe("not checked yet");
    expect(bundleSummary("pending", none)).toBe("not checked yet");
    expect(bundleSummary("cli_missing", none)).toBe("Databricks CLI not found");
    expect(bundleSummary("checked", none)).toBe("no problems");
    expect(bundleSummary("checked", { problems: 1, notes: 9 })).toBe("1 problem, 9 notes");
    expect(bundleSummary("checked", { problems: 4, notes: 0 })).toBe("4 problems");
    expect(bundleSummary("checked", { problems: 0, notes: 1 })).toBe("1 note");
    expect(bundleSummary("checked", { problems: 0, notes: 67 })).toBe("67 notes");
    expect(bundleSummary("failed", none)).toBe("not checked");
  });

  test("shows the errors of a check that failed but still reported some", () => {
    expect(bundleSummary("failed", { problems: 1, notes: 0 })).toBe("1 problem");
  });
});

const none = { problems: 0, notes: 0 };
const sales = { resources: { jobs: 3, pipelines: 1, schemas: 2 }, files: 8 };

/** The item for a folder with this one bundle. */
function one(
  state: BundleCheckState | undefined,
  count: BundleCount,
  extra: Partial<BundleStatus> = {},
) {
  return statusBarView([{ name: "orders_etl", state, count, ...extra }]);
}

describe("statusBarView, one bundle", () => {
  test("is hidden when the folder has no bundle", () => {
    expect(statusBarView([])).toBeUndefined();
  });

  test("says what was checked when it found nothing", () => {
    const view = one("checked", none, { contents: sales });
    expect(view).toMatchObject({ text: "$(pass) Bundle: no problems · 6 resources", warning: false });
    expect(view?.tooltip).toBe("6 resources: 3 jobs, 1 pipeline, 2 schemas. 8 local files.");
  });

  test("counts every resource type, and says nothing when the bundle has none (#1192)", () => {
    expect(one("checked", none, { contents: { resources: { schemas: 1 }, files: 0 } })?.text).toBe(
      "$(pass) Bundle: no problems · 1 resource",
    );
    const empty = one("checked", none, { contents: { resources: {}, files: 0 } });
    expect(empty?.text).toBe("$(pass) Bundle: no problems");
    expect(empty?.tooltip).toBe('Checked "orders_etl".');
  });

  test("still says no problems when the contents are unknown", () => {
    expect(one("checked", none)?.text).toBe("$(pass) Bundle: no problems");
  });

  test("puts the result before the contents, as VS Code cuts long text from the end", () => {
    expect(one("checked", none, { contents: sales })?.text.indexOf("no problems")).toBeLessThan(
      one("checked", none, { contents: sales })!.text.indexOf("6 resources"),
    );
  });

  test("counts the problems, with the right singular, and leaves the contents to the tooltip", () => {
    expect(one("checked", { problems: 1, notes: 0 }, { contents: sales })?.text).toBe("$(warning) Bundle: 1 problem");
    const view = one("checked", { problems: 3, notes: 0 }, { contents: sales });
    expect(view?.text).toBe("$(warning) Bundle: 3 problems");
    expect(view?.tooltip).toBe("6 resources: 3 jobs, 1 pipeline, 2 schemas. 8 local files.");
  });

  test("does not say 'no problems' when there are only notes", () => {
    const view = one("checked", { problems: 0, notes: 67 }, { contents: sales });
    expect(view?.text).toBe("$(info) Bundle: 67 notes · 6 resources");
    expect(one("checked", { problems: 0, notes: 1 })?.text).toBe("$(info) Bundle: 1 note");
  });

  test("leads with the problems and counts the notes too, as the Problems panel does (#957)", () => {
    expect(one("checked", { problems: 2, notes: 5 })?.text).toBe("$(warning) Bundle: 2 problems, 5 notes");
    expect(one("checked", { problems: 1, notes: 12 })?.text).toBe("$(warning) Bundle: 1 problem, 12 notes");
    expect(one("checked", { problems: 1, errors: 1, notes: 1 })?.text).toBe("$(error) Bundle: 1 problem, 1 note");
  });

  test("uses the error icon once one problem is an error, the warning icon for warnings only (#957)", () => {
    expect(one("checked", { problems: 20, errors: 20, notes: 0 })?.text).toBe("$(error) Bundle: 20 problems");
    expect(one("checked", { problems: 3, errors: 1, notes: 4 })?.text).toBe("$(error) Bundle: 3 problems, 4 notes");
    expect(one("checked", { problems: 3, errors: 0, notes: 0 })?.text).toBe("$(warning) Bundle: 3 problems");
    expect(one("failed", { problems: 1, errors: 1, notes: 0 })?.text).toBe("$(error) Bundle: 1 problem");
  });

  test("shows the errors of a check that failed", () => {
    expect(one("failed", { problems: 1, notes: 0 })?.text).toBe("$(warning) Bundle: 1 problem");
  });

  test("says the bundle was not checked when a failed check reported nothing", () => {
    expect(one("failed", none)).toMatchObject({ text: "$(warning) Bundle: not checked", warning: false });
  });

  test("says a bundle that was found but not checked yet is waiting, not clean", () => {
    const view = one("pending", none);
    expect(view?.text).toBe("$(circle-large-outline) Bundle: not checked yet");
    expect(view?.tooltip).toBe("Save a file or open the graph to check it.");
    expect(view?.warning).toBe(false);
  });

  test("is highlighted and says the CLI was not found when nothing could be checked", () => {
    const view = one("cli_missing", none);
    expect(view).toMatchObject({ text: "$(warning) Databricks CLI not found", warning: true });
    expect(view?.tooltip).toContain("Nothing is being checked");
  });

  test.each([
    [{ problem: "not_installed" }, "Databricks CLI not found", "install it or locate it"],
    [{ problem: "not_databricks_cli", versionOutput: "Version 0.18.0" }, "Legacy Databricks CLI (0.18.0)", "legacy databricks-cli pip package"],
    [{ problem: "not_databricks_cli", versionOutput: "jq-1.7.1" }, '"databricks" is another program', "is not the Databricks CLI"],
    [{ problem: "not_databricks_cli" }, '"databricks" is another program', "is not the Databricks CLI"],
    [{ problem: "configured_path_invalid" }, "Check the cliPath setting", "cliPath setting is not a working"],
  ] as const)("says why the CLI could not be used: %o", (issue, text, tooltip) => {
    const view = one("cli_missing", none, { cliIssue: issue });
    expect(view).toMatchObject({ text: `$(warning) ${text}`, warning: true });
    expect(view?.tooltip).toContain(tooltip);
    expect(view?.tooltip).toContain("Nothing is being checked");
    expect(bundleSummary("cli_missing", none, issue)).toBe(text);
  });
});

test("a CLI that is only slow is not called missing, and nothing says to install it (#1075)", () => {
  const view = one("cli_missing", none, { cliIssue: { problem: "no_answer" } });
  expect(view?.text).toBe("$(warning) Databricks CLI is slow to start");
  expect(view?.tooltip).toContain("Click to try again");
  expect(view?.tooltip).not.toMatch(/install|not found/i);
});

describe("statusBarView, several bundles", () => {
  const bundle = (name: string, state: BundleCheckState | undefined, count: BundleCount = none): BundleStatus => ({
    name,
    state,
    count,
  });

  test("a clean folder says how many resources were checked, added up (#981, #1192)", () => {
    const withResources = (name: string, resources: Record<string, number>): BundleStatus =>
      ({ ...bundle(name, "checked"), contents: { resources, files: 3 } });
    const sales = withResources("sales", { jobs: 2, schemas: 5 });
    const ops = withResources("ops", { dashboards: 3 });
    expect(statusBarView([sales, ops])?.text).toBe("$(pass) 2 bundles: no problems · 10 resources");
    // A bundle that was not checked adds nothing.
    expect(statusBarView([sales, { ...ops, state: "pending" }])?.text)
      .toBe("$(pass) 1 of 2 bundles checked: no problems · 7 resources");
    // Near miss: with problems the text is unchanged.
    expect(statusBarView([{ ...sales, count: { problems: 1, notes: 0 } }, ops])?.text)
      .toBe("$(warning) 2 bundles: 1 problem");
  });

  test("covers the whole folder when every bundle is clean", () => {
    const view = statusBarView([bundle("sales", "checked"), bundle("marketing", "checked"), bundle("ops", "checked")]);
    expect(view).toMatchObject({ text: "$(pass) 3 bundles: no problems", warning: false });
    expect(view?.tooltip).toBe("");
    expect(view?.tooltipList).toEqual(["sales: no problems", "marketing: no problems", "ops: no problems"]);
    expect(view?.tooltipMore).toBeUndefined();
  });

  test("counts another bundle's problems, not only the one in view", () => {
    const view = statusBarView([bundle("sales", "checked"), bundle("marketing", "checked", { problems: 5, notes: 0 })]);
    expect(view?.text).toBe("$(warning) 2 bundles: 5 problems");
    expect(view?.tooltipList).toEqual(["marketing: 5 problems", "sales: no problems"]);
  });

  test("several bundles: notes are counted next to problems (#957)", () => {
    const folder = statusBarView(
      [bundle("sales", "checked", { problems: 1, notes: 12 }), bundle("ops", "checked")],
    );
    expect(folder?.text).toBe("$(warning) 2 bundles: 1 problem, 12 notes");
    expect(folder?.tooltipList).toEqual(["sales: 1 problem, 12 notes", "ops: no problems"]);
  });

  test("several bundles: the error icon once any bundle has an error (#957)", () => {
    const bundles = [bundle("sales", "checked", { problems: 2, errors: 0, notes: 0 }), bundle("ops", "checked", { problems: 1, errors: 1, notes: 0 })];
    expect(statusBarView(bundles)?.text).toBe("$(error) 2 bundles: 3 problems");
    expect(statusBarView(bundles, { problems: 3, errors: 1, notes: 0, graphOnly: 0 })?.text).toBe("$(error) 2 bundles: 3 problems");
    expect(statusBarView(bundles, { problems: 3, errors: 0, notes: 0, graphOnly: 0 })?.text).toBe("$(warning) 2 bundles: 3 problems");
  });

  test("uses the folder count it is given, which counts a shared file once", () => {
    const view = statusBarView(
      [bundle("outer", "checked", { problems: 2, notes: 0 }), bundle("inner", "checked", { problems: 2, notes: 0 })],
      { problems: 2, notes: 0, graphOnly: 0 },
    );
    expect(view?.text).toBe("$(warning) 2 bundles: 2 problems");
  });

  test("never says 'no problems' about bundles it has not checked", () => {
    const bundles = [
      ...Array.from({ length: 3 }, (_, i) => bundle(`b${i}`, "checked")),
      ...Array.from({ length: 9 }, (_, i) => bundle(`later${i}`, "pending")),
    ];
    const view = statusBarView(bundles);
    expect(view?.text).toBe("$(pass) 3 of 12 bundles checked: no problems");
    expect(view?.tooltipList).toEqual(["b0: no problems", "b1: no problems", "b2: no problems"]);
    expect(view?.tooltipMore).toBe(9);
  });

  test("counts a failed check that reported nothing as not checked", () => {
    const view = statusBarView([bundle("sales", "checked"), bundle("broken", "failed")]);
    expect(view?.text).toBe("$(pass) 1 of 2 bundles checked: no problems");
    expect(view?.tooltipList).toContain("broken: not checked");
  });

  test("says nothing was checked yet rather than 'no problems'", () => {
    expect(statusBarView([bundle("a", "pending"), bundle("b", undefined)])?.text).toBe(
      "$(circle-large-outline) 2 bundles: not checked yet",
    );
  });

  test("shows notes when there are no problems", () => {
    expect(statusBarView([bundle("a", "checked", { problems: 0, notes: 2 }), bundle("b", "checked")])?.text).toBe(
      "$(info) 2 bundles: 2 notes",
    );
  });

  test("says the CLI is missing when any bundle could not be checked for that reason", () => {
    const view = statusBarView([
      bundle("sales", "checked"),
      { ...bundle("ops", "cli_missing"), cliIssue: { problem: "not_databricks_cli", versionOutput: "Version 0.18.0" } },
    ]);
    expect(view).toMatchObject({ text: "$(warning) Legacy Databricks CLI (0.18.0)", warning: true });
  });

  test("does not depend on which bundle is listed first", () => {
    const a = bundle("sales", "checked");
    const b = bundle("marketing", "checked", { problems: 5, notes: 0 });
    expect(statusBarView([a, b])?.text).toBe(statusBarView([b, a])?.text);
  });

  test("50 bundles: the text stays short, the tooltip lists the first 3, problems first, and links to the rest", () => {
    const bundles = Array.from({ length: 50 }, (_, i) =>
      bundle(`bundle_${i}`, i < 40 ? "checked" : "pending", { problems: i === 30 || i === 7 ? 1 : 0, notes: 0 }),
    );
    const view = statusBarView(bundles);
    expect(view?.text).toBe("$(warning) 40 of 50 bundles checked: 2 problems");
    expect(view?.tooltipList).toHaveLength(TOOLTIP_BUNDLE_LIMIT);
    expect(view?.tooltipList).toEqual(["bundle_7: 1 problem", "bundle_30: 1 problem", "bundle_0: no problems"]);
    expect(view?.tooltipMore).toBe(47);
  });
});

describe("with problems the text keeps to problems and notes, and the tooltip has the rest (#1221)", () => {
  const holding = (resources: Record<string, number>, extra: Partial<BundleStatus> = {}): BundleStatus =>
    ({ name: "sales", state: "checked", count: none, contents: { resources, files: 1 }, ...extra });
  const waiting = (problems: number, notes: number, pickTarget: number, other = 0): BundleCount =>
    ({ problems, notes, notChecked: { pickTarget, other } });

  test("several bundles: resources first, then what a target would check", () => {
    const view = statusBarView([
      holding({ jobs: 300, schemas: 930 }, { count: waiting(822, 126, 17) }),
      holding({ jobs: 10 }, { name: "ops" }),
    ]);
    expect(view?.text).toBe("$(warning) 2 bundles: 822 problems, 126 notes");
    expect(view?.tooltip).toBe("1,240 resources, 310 of them jobs");
    expect(view?.tooltipEnd).toBe("17 not checked: pick a target");
  });

  test("one bundle: the tooltip ends with what a target would check", () => {
    const view = statusBarView([holding({ jobs: 3 }, { count: waiting(3, 0, 2) })]);
    expect(view?.text).toBe("$(warning) Bundle: 3 problems");
    expect(view?.tooltip).toBe("3 resources: 3 jobs. 1 local file. 2 not checked: pick a target.");
  });

  test.each([
    ["no problems", waiting(0, 0, 2), "no problems · 3 resources"],
    ["only notes", waiting(0, 4, 2), "4 notes"],
  ])("near miss, %s: the text still says to pick a target, and the tooltip doesn't repeat it", (_, count, result) => {
    const view = statusBarView([holding({ jobs: 1 }, { count }), holding({ jobs: 2 })]);
    expect(view?.text).toContain(` 2 bundles: ${result} · Pick a target to check 2 more`);
    expect(view?.tooltipEnd).toBeUndefined();
    const single = statusBarView([holding({ jobs: 1 }, { count })]);
    expect(single?.text).toMatch(/ · Pick a target to check 2 more$/);
    expect(single?.tooltip).not.toContain("not checked");
  });

  test("near miss: nothing about targets when picking one wouldn't help", () => {
    expect(statusBarView([holding({ jobs: 1 }, { count: waiting(1, 0, 0, 5) }), holding({})])?.tooltipEnd).toBeUndefined();
    expect(statusBarView([holding({ jobs: 1 }, { count: waiting(1, 0, 0, 5) })])?.tooltip).not.toContain("not checked");
  });

  test("says when the total covers only some of the bundles, and leaves the others out of it", () => {
    const view = statusBarView([holding({ jobs: 2, schemas: 5 }), holding({ jobs: 9 }, { name: "later", state: "pending" })]);
    expect(view?.tooltip).toBe("7 resources in the 1 checked, 2 of them jobs");
  });

  test.each([
    [{ schemas: 5 }, "5 resources"],
    [{ schemas: 4, jobs: 1 }, "5 resources, 1 of them a job"],
    [{ jobs: 5 }, "5 resources, all of them jobs"],
    [{ jobs: 1 }, "1 resource, a job"],
    [{ schemas: 1 }, "1 resource"],
    [{}, ""],
  ])("words for %j", (resources, words) => {
    expect(statusBarView([holding(resources), holding({})])?.tooltip).toBe(words);
  });

  test("jobs only targets write count as jobs, as they are in the total", () => {
    const contents = { resources: { jobs: 2, schemas: 1 }, targetOnly: { count: 3, jobs: 2, targets: ["prod"] }, files: 0 };
    expect(statusBarView([holding({}, { contents }), holding({})])?.tooltip).toBe("6 resources, 4 of them jobs");
  });

  test("while a check runs, the tooltip keeps its last line", () => {
    const view = statusBarView([holding({ jobs: 1 }, { count: waiting(1, 0, 2) }), holding({})])!;
    expect(checkingView(view, false)).toMatchObject({ tooltip: "Checking now. 1 resource, a job", tooltipEnd: "2 not checked: pick a target" });
  });
});

describe("checkingView", () => {
  const view = { text: "$(pass) Bundle: no problems · 6 resources", tooltip: "Checked.", warning: false };

  test("swaps the icon for a turning one and keeps the result", () => {
    expect(checkingView(view, false)).toEqual({
      text: "$(sync~spin) Bundle: no problems · 6 resources",
      tooltip: "Checking now. Checked.",
      warning: false,
    });
  });

  test("still says it is checking when the tooltip is only a list", () => {
    expect(checkingView({ ...view, tooltip: "" }, false).tooltip).toBe("Checking now.");
  });

  test("does not turn when the user asked VS Code for less motion", () => {
    expect(checkingView(view, true).text).toBe("$(sync) Bundle: no problems · 6 resources");
  });
});

describe("bundleContents", () => {
  const resource = (group: string, key: string, nodeType = "resource") =>
    ({ id: `resources.${group}.${key}`, nodeType, resourceGroup: group, resourceKey: key });

  test("counts the resources the bundle defines by type, and their local files", () => {
    expect(
      bundleContents({
        nodes: [
          resource("jobs", "nightly", "job"),
          { id: "resources.jobs.nightly.tasks.a", nodeType: "task" },
          { id: "resources.jobs.nightly.tasks.b", nodeType: "task" },
          resource("pipelines", "orders"),
          resource("schemas", "raw"),
          resource("schemas", "clean"),
          resource("secret_scopes", "keys", "secret_scope"),
          // A type the extension does not know yet still counts.
          resource("brand_new_things", "one"),
          { id: "file:a", nodeType: "file", location: "local" },
          { id: "file:b", nodeType: "file", location: "workspace" },
          { id: "var.x", nodeType: "variable" },
        ],
      }),
    ).toEqual({
      resources: { jobs: 1, pipelines: 1, schemas: 2, secret_scopes: 1, brand_new_things: 1 },
      files: 1,
    });
  });

  // Each points at compute the bundle does not define: a cluster ID, or a warehouse ID.
  test.each(["live-audit-leads", "secret-scope-example", "resource-paths"])(
    "near miss: in %s's real graph, only what the bundle defines counts, not the compute it points to",
    async (fixture) => {
      const root = path.resolve("src/test/fixtures", fixture);
      const config = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
      const graph = await extractBundleGraph(config, root);
      expect(graph.nodes.some((node) => node.nodeType === "cluster" || node.nodeType === "warehouse")).toBe(true);
      const defined = Object.entries(config.resources ?? {}).map(([group, all]) => [group, Object.keys(all ?? {}).length]);
      expect(bundleContents(graph).resources).toEqual(Object.fromEntries(defined));
    },
  );
});

describe("describeContents", () => {
  test.each([
    [{ resources: { schemas: 5, pipelines: 2, jobs: 12 }, files: 90 }, "19 resources: 12 jobs, 2 pipelines, 5 schemas. 90 local files"],
    [{ resources: { jobs: 1 }, files: 1 }, "1 resource: 1 job. 1 local file"],
    [{ resources: { jobs: 2 }, files: 0 }, "2 resources: 2 jobs"],
    [{ resources: { apps: 1, dashboards: 3 }, files: 0 }, "4 resources: 3 dashboards, 1 app"],
    [{ resources: { sql_warehouses: 1, postgres_branches: 2 }, files: 0 }, "3 resources: 2 Postgres branches, 1 SQL warehouse"],
    [{ resources: { postgres_data_apis: 2, mcp_services: 1 }, files: 0 }, "3 resources: 2 Postgres data APIs, 1 MCP service"],
    [{ resources: { jobs: 2 }, targetOnly: { count: 3, jobs: 0, targets: ["prod"] }, files: 1 }, "5 resources: 2 jobs, plus 3 only in prod. 1 local file"],
    [{ resources: { jobs: 2 }, targetOnly: { count: 1, jobs: 0, targets: ["dev", "prod"] }, files: 0 }, "3 resources: 2 jobs, plus 1 only in targets"],
    [{ resources: {}, targetOnly: { count: 3, jobs: 0, targets: ["prod"] }, files: 0 }, "3 resources, only in prod"],
    [
      { resources: { jobs: 1, apps: 1, alerts: 1, volumes: 2, schemas: 3 }, targetOnly: { count: 2, jobs: 0, targets: ["dev"] }, files: 0 },
      "10 resources: 1 job, 3 schemas, 2 volumes, 1 app and 1 more, plus 2 only in dev",
    ],
    [{ resources: {}, files: 2 }, "2 local files"],
    [{ resources: {}, files: 0 }, ""],
  ])("%o -> %s", (contents, text) => {
    expect(describeContents(contents)).toBe(text);
  });

  test("the text counts what only targets write too (#1192)", () => {
    const contents = { resources: { jobs: 2 }, targetOnly: { count: 3, jobs: 0, targets: ["prod"] }, files: 0 };
    expect(one("checked", none, { contents })?.text).toBe("$(pass) Bundle: no problems · 5 resources");
  });

  test("names the first few types and counts the rest, so it stays short", () => {
    const resources = { apps: 1, alerts: 2, volumes: 6, schemas: 9, dashboards: 5, jobs: 1, pipelines: 1 };
    expect(describeContents({ resources, files: 0 })).toBe(
      "25 resources: 1 job, 1 pipeline, 9 schemas, 6 volumes and 8 more",
    );
    // Near miss: exactly as many types as it names leaves nothing to count.
    expect(describeContents({ resources: { jobs: 1, schemas: 1, volumes: 1, apps: 1 }, files: 0 })).not.toContain("more");
  });
});

describe("orderForPicking", () => {
  test("puts the bundle in view first and keeps the rest in the order found", () => {
    expect(orderForPicking(["/a", "/b", "/c"], "/b")).toEqual(["/b", "/a", "/c"]);
  });

  test("keeps the order found when no bundle is in view, or it is not in the list", () => {
    expect(orderForPicking(["/a", "/b"], undefined)).toEqual(["/a", "/b"]);
    expect(orderForPicking(["/a", "/b"], "/z")).toEqual(["/a", "/b"]);
  });
});

describe("bundleForFile", () => {
  const roots = ["/repo/teams/sales", "/repo", "/repo/teams/ops"];

  test("picks the bundle that holds the open file, the deepest when nested", () => {
    expect(bundleForFile(roots, "/repo/teams/sales/src/job.py", "/")).toBe("/repo/teams/sales");
    expect(bundleForFile(roots, "/repo/README.md", "/")).toBe("/repo");
  });

  test("does not take a folder for another whose name starts the same", () => {
    expect(bundleForFile(["/work/etl", "/work/etl-old"], "/work/etl-old/a.py", "/")).toBe("/work/etl-old");
  });

  test("is undefined with no file, or a file outside every bundle", () => {
    expect(bundleForFile(roots, undefined, "/")).toBeUndefined();
    expect(bundleForFile(["/a", "/b"], "/elsewhere/x.py", "/")).toBeUndefined();
  });

  test("works with Windows paths", () => {
    expect(bundleForFile(["c:\\proj\\etl"], "c:\\proj\\etl\\src\\a.py", "\\")).toBe("c:\\proj\\etl");
  });

  test("is undefined when no bundle is known", () => {
    expect(bundleForFile([], "/x.py", "/")).toBeUndefined();
  });
});

describe("what wasn't checked, in the status bar (#979)", () => {
  const clean = { problems: 0, notes: 0 };

  test("says to pick a target, in plain text, after the result", () => {
    const view = one("checked", { ...clean, notChecked: { pickTarget: 2, other: 1 } }, { contents: sales });
    expect(view).toMatchObject({ text: "$(pass) Bundle: no problems · 6 resources · Pick a target to check 2 more", warning: false });
  });

  test("with problems, keeps to the problem count and icon (#1221)", () => {
    const view = one("checked", { problems: 1, errors: 1, notes: 0, notChecked: { pickTarget: 1, other: 0 } });
    expect(view?.text).toBe("$(error) Bundle: 1 problem");
  });

  test("says nothing when picking a target would not help", () => {
    expect(one("checked", { ...clean, notChecked: { pickTarget: 0, other: 3 } }, { contents: sales })?.text).toBe(
      "$(pass) Bundle: no problems · 6 resources",
    );
  });

  test("several bundles: adds up what a target would check", () => {
    const view = statusBarView([
      { name: "a", state: "checked", count: { ...clean, notChecked: { pickTarget: 2, other: 0 } } },
      { name: "b", state: "checked", count: { ...clean, notChecked: { pickTarget: 1, other: 4 } } },
    ]);
    expect(view?.text).toBe("$(pass) 2 bundles: no problems · Pick a target to check 3 more");
  });
});

describe("the list a click on the item opens (#979)", () => {
  test("Not checked when nothing was found and a target would check more", () => {
    expect(statusBarList({ problems: 0, notes: 0, notChecked: { pickTarget: 2, other: 0 } })).toBe("notChecked");
  });

  test("Issues when there is a problem or a note, or nothing a target would check", () => {
    expect(statusBarList({ problems: 1, notes: 0, notChecked: { pickTarget: 2, other: 0 } })).toBe("issues");
    expect(statusBarList({ problems: 0, notes: 1, notChecked: { pickTarget: 2, other: 0 } })).toBe("issues");
    expect(statusBarList({ problems: 0, notes: 0, notChecked: { pickTarget: 0, other: 2 } })).toBe("issues");
    expect(statusBarList({ problems: 0, notes: 0 })).toBe("issues");
    expect(statusBarList(undefined)).toBe("issues");
  });
});
