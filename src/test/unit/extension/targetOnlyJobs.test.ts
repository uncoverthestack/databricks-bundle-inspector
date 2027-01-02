import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { inspectorFindings } from "../../../bundle/inspectBundle.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { parseYamlLocations, type YamlLocationMap } from "../../../bundle/sourceLocations.js";
import { findTargetOnlyJobs, findTargetOnlyResources } from "../../../bundle/targetOnlyJobs.js";
import { bundleContents, describeContents } from "../../../extension/statusBar.js";
import { buildIssueItems } from "../../../webview/lib/issueItems.js";
import { targetOnlyJobNotes } from "../../../bundle/targetOnlyJobNotes.js";

// The structural preview of src/test/fixtures/target-only-jobs, captured with CLI v1.28.0: with
// no target, `resources.jobs` has only `shared`, and each target keeps its own jobs.
const ROOT = path.resolve(__dirname, "../../fixtures/target-only-jobs");
const preview = () => JSON.parse(readFileSync(path.join(ROOT, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

describe("jobs only a target writes, with no target picked", () => {
  test("each gets one note in the Issues list, at the first target's line", async () => {
    const bundle = preview();
    const graph = await extractBundleGraph(bundle, ROOT);
    const notes = targetOnlyJobNotes(graph.targetOnlyJobs).map((note) => ({
      title: note.title,
      severity: note.severity,
      // Forward slashes on every OS, so the expected paths read the same on Windows.
      at: `${path.relative(ROOT, note.file ?? "").split(path.sep).join("/")}:${note.line}`,
    }));
    expect(notes).toEqual([
      { title: 'Job "both" is only in targets "dev" and "prod": pick one to check it.', severity: "info", at: "databricks.yml:15" },
      { title: 'Job "nightly" is only in target "prod": pick prod to check it.', severity: "info", at: "databricks.yml:20" },
    ]);

    const items = buildIssueItems(graph as never, null, bundle, null, [], targetOnlyJobNotes(graph.targetOnlyJobs));
    // One line per row: no second line repeating the title.
    expect(items.map((item) => [item.group, item.severity, item.subtitle])).toEqual([
      ["Jobs Not Checked", "info", undefined],
      ["Jobs Not Checked", "info", undefined],
    ]);
  });

  test("the note stays out of the shared findings, so the Problems panel, report and command-line tool don't get it", async () => {
    const bundle = preview();
    const graph = await extractBundleGraph(bundle, ROOT);
    expect(buildInspectorIssues(graph, bundle, [], ROOT).filter((issue) => issue.kind === "job_only_in_target")).toEqual([]);
  });

  test("near miss (job_only_in_target): no note once the job is checked as its target deploys it (#1522)", async () => {
    const { graph } = await inspectorFindings({ ok: true, data: preview() }, ROOT);
    expect(graph.targetOnlyJobs).toEqual([]);
    // Still counted as only in targets: the graph doesn't draw them.
    expect(graph.targetOnlyResources?.jobs).toBe(2);
  });

  test("the note stays when the bundle's files can't be read again, as the job wasn't checked", async () => {
    const { graph } = await inspectorFindings({ ok: true, data: preview() }, path.join(ROOT, "gone"));
    expect(graph.targetOnlyJobs?.map(({ jobKey }) => jobKey)).toEqual(["both", "nightly"]);
  });

  test("a picked target's output has no targets, so there is no note", () => {
    const picked = { bundle: { target: "prod" }, resources: { jobs: { shared: {}, both: {}, nightly: {} } } };
    expect(findTargetOnlyJobs(picked, new Map())).toEqual([]);
  });

  test("near miss (job_only_in_target): a job also in the bundle's own resources gets no note", () => {
    const bundle = { resources: { jobs: { shared: {} } }, targets: { dev: { resources: { jobs: { shared: {} } } } } };
    expect(findTargetOnlyJobs(bundle, new Map())).toEqual([]);
  });

  // The shapes of two Databricks examples (issue 717), where the note had no line.
  const lineOf = (yaml: string, targets: string[]) => {
    const keys: YamlLocationMap = new Map();
    parseYamlLocations("databricks.yml", yaml, keys);
    const output = { targets: Object.fromEntries(targets.map((name) => [name, { resources: { jobs: { nightly: {} } } }])) };
    return findTargetOnlyJobs(output, new Map([["databricks.yml", keys]]))[0]?.location?.line;
  };

  test("a job merged into a target with <<: gets the line where it is written", () => {
    const yaml = "shared: &shared\n  nightly:\n    name: n\ntargets:\n  dev:\n    resources:\n      jobs:\n        <<: *shared\n";
    expect(lineOf(yaml, ["dev"])).toBe(2);
  });

  test("when the first target takes its resources by alias, a target that writes the job gives the line", () => {
    const yaml = "targets:\n  literal:\n    resources: &r\n      jobs:\n        nightly:\n          name: n\n  complex:\n    resources: *r\n";
    // The CLI lists targets by name, so the alias comes first.
    expect(lineOf(yaml, ["complex", "literal"])).toBe(5);
  });

  test("when every target takes the job by alias, the line is where it is written (#1422)", () => {
    const yaml = "shared: &r\n  jobs:\n    nightly:\n      name: n\ntargets:\n  dev:\n    resources: *r\n";
    expect(lineOf(yaml, ["dev"])).toBe(3);
  });

  test("when no line is known for the job's key, the first target's line is used", () => {
    expect(lineOf("targets:\n  dev:\n    mode: development\n", ["dev"])).toBe(2);
  });

  test("three targets are listed in full", () => {
    const notes = targetOnlyJobNotes([{ jobKey: "j", targets: ["dev", "test", "prod"] }]);
    expect(notes.map((note) => note.title)).toEqual(['Job "j" is only in targets "dev", "test" and "prod": pick one to check it.']);
  });
});

describe("resources only targets write, for the status bar's count (#1192)", () => {
  test("the recorded bundle: each job once, also when two targets write it, and in the status bar's words", async () => {
    const graph = await extractBundleGraph(preview(), ROOT);
    expect(graph.targetOnlyResources).toEqual({ count: 2, jobs: 2, targets: ["dev", "prod"] });
    expect(describeContents(bundleContents(graph))).toBe("3 resources: 1 job, plus 2 only in targets. 1 local file");
  });

  test("any type counts, and the same key in two types is two resources", () => {
    const output = {
      resources: { schemas: { raw: {} } },
      targets: { prod: { resources: { schemas: { sales: {} }, volumes: { sales: {} }, dashboards: null } }, empty: null },
    };
    expect(findTargetOnlyResources(output)).toEqual({ count: 2, jobs: 0, targets: ["prod"] });
  });

  test("near miss: a target that only changes the bundle's own resource adds nothing", () => {
    const output = { resources: { schemas: { raw: {} } }, targets: { dev: { resources: { schemas: { raw: { comment: "x" } } } } } };
    expect(findTargetOnlyResources(output)).toBeUndefined();
    expect(findTargetOnlyResources({ resources: { schemas: { raw: {} } } })).toBeUndefined();
  });
});
