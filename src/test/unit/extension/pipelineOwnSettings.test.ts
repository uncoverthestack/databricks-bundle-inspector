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
    const settings = pipelineOwnSettings({ root_path: "src", permissions: [{}, {}], clusters: [{}] }, undefined, { root_path: 7, permissions: 9, clusters: 12 }, "/b/p.yml");
    expect(settings.alsoSet).toEqual([
      { field: "clusters", count: 1, line: 12 },
      { field: "permissions", count: 2, line: 9 },
      { field: "root_path", line: 7 },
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

  test("reaches the pipeline's box, with a field a target sets in its own file (#777)", () => {
    const node = {
      id: "resources.pipelines.p", kind: "resource", resourceGroup: "pipelines", resourceKey: "p", displayName: "p",
      data: { configuration: { a: "1" }, root_path: "src" }, sourceFile: "/b/p.yml", fieldLines: { configuration: 3, root_path: 8 }, fieldFiles: { root_path: "/b/dev.yml" },
    };
    const overview = buildBundleOverview({ nodes: [node], edges: [] } as unknown as Parameters<typeof buildBundleOverview>[0], []);
    const item = overview.groups.flatMap((group) => group.items).find((entry) => entry.id === node.id);
    expect(item?.settings?.sections.map((entry) => entry.title)).toEqual(["Configuration"]);
    expect(item?.settings?.alsoSet).toEqual([{ field: "root_path", line: 8, file: "/b/dev.yml" }]);
  });
});
