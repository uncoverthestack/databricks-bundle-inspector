import { describe, expect, test } from "@jest/globals";
import { buildBundleOverview } from "../../../bundle/bundleOverview.js";
import { pipelineOwnSettings } from "../../../bundle/computeSettings.js";

// What a pipeline's details show beyond the sentence the panel already has (issue 542).
const section = (settings: ReturnType<typeof pipelineOwnSettings>, title: string) => settings.sections.find((entry) => entry.title === title)?.rows;
const also = (settings: ReturnType<typeof pipelineOwnSettings>) => settings.alsoSet.map((entry) => entry.field);

describe("pipelineOwnSettings", () => {
  test("nothing for what the panel already says", () => {
    const config = { name: "p", catalog: "main", schema: "s", target: "t", libraries: [{}], serverless: true, development: true, continuous: false };
    expect(pipelineOwnSettings(config)).toEqual({ sections: [], alsoSet: [] });
  });

  test("configuration as written, in order; an empty value is said, a variable stays grey", () => {
    const rows = section(pipelineOwnSettings({ configuration: { b: "2", a: "", path: "${workspace.file_path}/src" } }), "Configuration");
    expect(rows).toEqual([
      { label: "b", value: "2" },
      { label: "a", value: "Empty" },
      { label: "path", value: "${workspace.file_path}/src", expression: true },
    ]);
  });

  test("configuration written as a variable shows its value for the target, else is listed", () => {
    const config = { configuration: "${var.conf}" };
    expect(section(pipelineOwnSettings(config, () => JSON.stringify({ a: "x", n: 2 })), "Configuration")).toEqual([
      { label: "a", value: "x" },
      { label: "n", value: "2" },
    ]);
    expect(also(pipelineOwnSettings(config))).toEqual(["configuration"]);
  });

  test("the channel in words; not one the CLI added", () => {
    expect(section(pipelineOwnSettings({ channel: "PREVIEW" }), "Settings")).toEqual([{ label: "Channel", value: "Preview" }]);
    expect(section(pipelineOwnSettings({ channel: "CURRENT" }, undefined, { channel: 4 }), "Settings")).toEqual([{ label: "Channel", value: "Current" }]);
    expect(pipelineOwnSettings({ channel: "CURRENT" }, undefined, { name: 2 }).sections).toEqual([]);
  });

  test("every other field is listed, with a count and its line", () => {
    const settings = pipelineOwnSettings({ root_path: "src", permissions: [{}, {}], tags: { a: "b" } }, undefined, { root_path: 7, permissions: 9, tags: 12 }, "/b/p.yml");
    expect(settings.alsoSet).toEqual([
      { field: "permissions", count: 2, line: 9 },
      { field: "root_path", line: 7 },
      { field: "tags", count: 1, line: 12 },
    ]);
    expect(settings.file).toBe("/b/p.yml");
  });

  describe("libraries the Sources section can't draw", () => {
    const listed = (libraries: unknown) => pipelineOwnSettings({ libraries }).alsoSet;

    test.each<[string, unknown[], number]>([
      ["a Maven package", [{ maven: { coordinates: "com.example:a:1.0" } }], 1],
      ["a package beside a notebook", [{ notebook: { path: "./a.py" } }, { jar: "./a.jar" }], 2],
      ["a whole library written as a variable", ["${var.library}"], 1],
      ["a notebook written as a variable", [{ notebook: "${var.notebook}" }], 1],
    ])("%s keeps the list under Also set", (_name, libraries, count) => {
      expect(listed(libraries)).toEqual([{ field: "libraries", count }]);
    });

    test("the whole list written as a variable is named", () => {
      expect(listed("${var.libraries}")).toEqual([{ field: "libraries" }]);
    });

    test("near miss: notebooks, files and globs are in Sources, so aren't listed again", () => {
      expect(listed([{ notebook: { path: "./a.py" } }, { file: { path: "./b.sql" } }, { glob: { include: "./c/**" } }])).toEqual([]);
      expect(listed([])).toEqual([]);
      expect(listed(null)).toEqual([]);
    });
  });

  test("a mode the sentence can't say is listed, not dropped", () => {
    expect(also(pipelineOwnSettings({ serverless: "${var.s}", continuous: "${var.c}", development: false }))).toEqual(["continuous", "development", "serverless"]);
  });

  describe("compute", () => {
    test("the default cluster, edition and Photon; nothing left to list", () => {
      const settings = pipelineOwnSettings({
        clusters: [{ label: "default", node_type_id: "i3.xlarge", driver_node_type_id: "i3.2xlarge", autoscale: { min_workers: 1, max_workers: 5, mode: "ENHANCED" } }],
        edition: "ADVANCED",
        photon: false,
      });
      expect(section(settings, "Compute")).toEqual([
        { label: "Worker type", value: "i3.xlarge" },
        { label: "Driver type", value: "i3.2xlarge" },
        { label: "Workers", value: "1 – 5, enhanced autoscaling" },
        { label: "Edition", value: "Advanced" },
        { label: "Photon", value: "Off" },
      ]);
      expect(settings.alsoSet).toEqual([]);
    });

    test("another cluster's rows carry its name, and no workers is a real size", () => {
      const rows = section(pipelineOwnSettings({ clusters: [{ num_workers: 2 }, { label: "maintenance", num_workers: 0 }] }), "Compute");
      expect(rows).toEqual([
        { label: "Workers", value: "2" },
        { label: "Maintenance workers", value: "0" },
      ]);
    });

    test("clusters that share a label are one, the later winning, as the CLI merges them", () => {
      const rows = section(pipelineOwnSettings({ clusters: [{ num_workers: 1, node_type_id: "a" }, { label: "default", num_workers: 9 }] }), "Compute");
      expect(rows).toEqual([{ label: "Worker type", value: "a" }, { label: "Workers", value: "9" }]);
    });

    test("clusters that share a label merge inside their maps too, as the CLI does", () => {
      const workers = (...clusters: unknown[]) => section(pipelineOwnSettings({ clusters }, (text) => (text === "${var.more}" ? '{"max_workers":8}' : text)), "Compute");
      const first = { label: "default", autoscale: { min_workers: 1, max_workers: 4, mode: "ENHANCED" } };
      expect(workers(first, { label: "DEFAULT", autoscale: { max_workers: 8 } })).toEqual([{ label: "Workers", value: "1 – 8, enhanced autoscaling" }]);
      expect(workers(first, { autoscale: "${var.more}" })).toEqual([{ label: "Workers", value: "1 – 8, enhanced autoscaling" }]);
      expect(workers(first, { autoscale: null })).toEqual([{ label: "Workers", value: "1 – 4, enhanced autoscaling" }]);
    });

    test("a worker count beside autoscale isn't shown, as Databricks drops it (#1126, live)", () => {
      const workers = (...clusters: unknown[]) => section(pipelineOwnSettings({ clusters }), "Compute");
      const autoscale = { min_workers: 1, max_workers: 2 };
      expect(workers({ num_workers: 1, autoscale })).toEqual([{ label: "Workers", value: "1 – 2, autoscaling" }]);
      // Also when they come from two entries for the same cluster, such as the bundle's and a target's.
      expect(workers({ autoscale }, { num_workers: 1 })).toEqual([{ label: "Workers", value: "1 – 2, autoscaling" }]);
      expect(workers({ num_workers: 1 }, { label: "maintenance", autoscale })).toEqual([{ label: "Workers", value: "1" }, { label: "Maintenance workers", value: "1 – 2, autoscaling" }]);
      // A variable with no value may turn out empty, so the count stays.
      expect(workers({ num_workers: 1, autoscale: "${var.scale}" })).toEqual([{ label: "Workers", value: "1" }]);
    });

    test("near miss: clusters with different labels stay apart", () => {
      expect(section(pipelineOwnSettings({ clusters: [{ autoscale: { min_workers: 1, max_workers: 4 } }, { label: "maintenance", autoscale: { min_workers: 2, max_workers: 3 } }] }), "Compute")).toEqual([
        { label: "Workers", value: "1 – 4, autoscaling" }, { label: "Maintenance workers", value: "2 – 3, autoscaling" },
      ]);
    });

    test("a cluster field with no row keeps the clusters listed", () => {
      const settings = pipelineOwnSettings({ clusters: [{ num_workers: 1, spark_conf: { a: "b" } }] });
      expect(section(settings, "Compute")).toEqual([{ label: "Workers", value: "1" }]);
      expect(settings.alsoSet).toEqual([{ field: "clusters", count: 1 }]);
    });

    test("clusters written as a variable: read for the target, else listed", () => {
      const config = { clusters: "${var.cl}" };
      expect(section(pipelineOwnSettings(config, () => JSON.stringify([{ num_workers: 3 }])), "Compute")).toEqual([{ label: "Workers", value: "3" }]);
      expect(pipelineOwnSettings(config)).toEqual({ sections: [], alsoSet: [{ field: "clusters" }] });
    });

    test("an autoscale written as a variable with no value keeps the clusters listed", () => {
      expect(also(pipelineOwnSettings({ clusters: [{ node_type_id: "a", autoscale: "${var.scale}" }] }))).toEqual(["clusters"]);
    });

    test("not an edition the CLI added", () => {
      expect(pipelineOwnSettings({ edition: "ADVANCED" }, undefined, { name: 2 }).sections).toEqual([]);
    });
  });

  test("alerts: one row per event, with everyone told", () => {
    const settings = pipelineOwnSettings({
      notifications: [
        { email_recipients: ["a@example.com", "b@example.com"], alerts: ["on-update-failure", "on-flow-failure"] },
        { email_recipients: ["c@example.com", "a@example.com"], alerts: ["on-update-failure"] },
        { email_recipients: ["${var.team}"], alerts: ["on-update-success", "on-new-thing"] },
      ],
    });
    expect(section(settings, "Alerts")).toEqual([
      { label: "Update fails", value: "a@example.com, b@example.com, c@example.com", lines: ["a@example.com", "b@example.com", "c@example.com"] },
      { label: "Flow fails", value: "a@example.com, b@example.com", lines: ["a@example.com", "b@example.com"] },
      { label: "Update succeeds", value: "${var.team}", expression: true },
      { label: "on-new-thing", value: "${var.team}", expression: true },
    ]);
    expect(settings.alsoSet).toEqual([]);
  });

  test("alerts that can't be read in full are listed instead", () => {
    expect(pipelineOwnSettings({ notifications: [{ email_recipients: "${var.team}", alerts: ["on-flow-failure"] }] })).toEqual({
      sections: [],
      alsoSet: [{ field: "notifications", count: 1 }],
    });
  });

  test("who it runs as, else listed when a variable has no value", () => {
    expect(section(pipelineOwnSettings({ run_as: { service_principal_name: "sp-1" } }), "Runs as")).toEqual([{ label: "Service principal", value: "sp-1" }]);
    expect(section(pipelineOwnSettings({ run_as: { group_name: "etl" } }), "Runs as")).toEqual([{ label: "Group", value: "etl" }]);
    expect(also(pipelineOwnSettings({ run_as: "${var.who}" }))).toEqual(["run_as"]);
  });

  test("each section names the YAML fields it is read from, with their lines", () => {
    const config = {
      clusters: [{ num_workers: 1 }], photon: true, configuration: { a: "1" }, run_as: { user_name: "a@example.com" },
      notifications: [{ email_recipients: ["a@example.com"], alerts: ["on-flow-failure"] }],
    };
    const lines = { clusters: 5, photon: 9, configuration: 11, notifications: 13, run_as: 17 };
    expect(pipelineOwnSettings(config, undefined, lines).sections.map((entry) => [entry.title, entry.fields])).toEqual([
      ["Compute", [{ field: "clusters", line: 5 }, { field: "photon", line: 9 }]],
      ["Configuration", [{ field: "configuration", line: 11 }]],
      ["Alerts", [{ field: "notifications", line: 13 }]],
      ["Runs as", [{ field: "run_as", line: 17 }]],
    ]);
    expect(pipelineOwnSettings(config).sections.every((entry) => entry.fields === undefined)).toBe(true);
  });

  test("reaches the pipeline's box, with a field a target sets in its own file (#777)", () => {
    const node = {
      id: "resources.pipelines.p", kind: "resource", resourceGroup: "pipelines", resourceKey: "p", displayName: "p",
      data: { configuration: { a: "1" }, root_path: "src" }, sourceFile: "/b/p.yml", fieldLines: { configuration: 3, root_path: 8 }, fieldFiles: { root_path: "/b/dev.yml", configuration: "/b/dev.yml" },
    };
    const overview = buildBundleOverview({ nodes: [node], edges: [] } as unknown as Parameters<typeof buildBundleOverview>[0], []);
    const item = overview.groups.flatMap((group) => group.items).find((entry) => entry.id === node.id);
    expect(item?.settings?.sections.map((entry) => entry.title)).toEqual(["Configuration"]);
    expect(item?.settings?.sections[0]?.fields).toEqual([{ field: "configuration", line: 3, file: "/b/dev.yml" }]);
    expect(item?.settings?.alsoSet).toEqual([{ field: "root_path", line: 8, file: "/b/dev.yml" }]);
  });
});
