import { afterEach, describe, expect, jest, test } from "@jest/globals";
import fs, { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipelineUploadCheck } from "../../../bundle/uploadChecks.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { extractBundleGraph, type BundleGraphNode, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { notCheckedIn } from "../../../bundle/notChecked.js";
import { findingFromIssue, type CheckReport } from "../../../cli/check.js";
import { formatJson, formatMarkdown, formatText } from "../../../cli/formats.js";
import { bundleReviewReport } from "../../../bundle/bundleReviewReport.js";
import { stringify } from "yaml";

const root = fs.mkdtempSync(path.join(tmpdir(), "dbi-upload-coverage-"));
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

function pipeline(): BundleGraphNode {
  fs.mkdirSync(root, { recursive: true });
  return {
    id: "resources.pipelines.p", kind: "pipeline", nodeType: "resource", displayName: "p", data: {},
    pipelineLibraries: [{
      kind: "glob", path: "./src/**", yamlPath: "libraries[0].glob.include",
      resolvedPath: root, checked: true, exists: true,
      sourceFile: path.join(root, "databricks.yml"), sourceLine: 8, sourceColumn: 12,
    }],
  };
}

function files(count: number) {
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(root, `${i}.sql`), "SELECT 1");
}

describe("upload check completeness", () => {
  test("near miss (check_incomplete): exactly 2,000 files can be checked", () => {
    const node = pipeline();
    files(2000);
    expect(pipelineUploadCheck(node, node.pipelineLibraries![0]!, () => undefined, root)).toEqual({ value: undefined, limitations: [] });
  });

  test("over the limit is explicitly incomplete, even when every visited file is excluded", () => {
    const node = pipeline();
    files(2001);
    const result = pipelineUploadCheck(node, node.pipelineLibraries![0]!, () => ({ rule: "sync_exclude" }), root);
    expect(result.value).toBeUndefined();
    expect(result.limitations).toEqual([{ reason: "file_limit", file: root, detail: "The upload checks stop after 2,000 files." }]);
  });

  test("an unreadable child does not establish that every file is excluded", () => {
    const node = pipeline();
    fs.mkdirSync(path.join(root, "denied"));
    fs.writeFileSync(path.join(root, "ok.sql"), "SELECT 1");
    const read = fs.readdirSync;
    jest.spyOn(fs, "readdirSync").mockImplementation(((folder: fs.PathLike, options: unknown) => {
      if (String(folder) === path.join(root, "denied")) throw new Error("private exception details");
      return read(folder, options as never);
    }) as typeof fs.readdirSync);
    const result = pipelineUploadCheck(node, node.pipelineLibraries![0]!, () => ({ rule: "sync_exclude" }), root);
    expect(result.value).toBeUndefined();
    expect(result.limitations).toEqual([{ reason: "unreadable_directory", file: path.join(root, "denied"), detail: "The folder could not be read." }]);
    expect(JSON.stringify(result)).not.toContain("private exception");
  });

  test("a limitation becomes a located editor finding and survives every report format", () => {
    const node = pipeline();
    files(2001);
    const config = JSON.parse(readFileSync("src/test/fixtures/sql-parameter-names/validated-bundle.json", "utf8")) as ParsedBundleConfig;
    const issues = buildInspectorIssues({ nodes: [node], edges: [] }, config, [], root).filter(issue => issue.kind === "check_incomplete");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "info", resourceId: node.id, file: path.join(root, "databricks.yml"), line: 8, column: 12 });
    const report: CheckReport = {
      version: "test", databricksCli: { path: "databricks", version: "v1.30.0" },
      bundles: [{ path: ".", validated: true, findings: issues.map(issue => findingFromIssue(issue, root, "test")), ignored: [], notChecked: [] }],
    };
    for (const output of [formatJson(report, "error"), formatText(report, false), formatMarkdown(report)]) {
      expect(output).toContain("check_incomplete");
      expect(output).toContain("2,000 files");
      expect(output).not.toContain("no problems");
    }
    // Full reviews deliberately omit ordinary informational findings from their problem
    // list. Coverage notes must still survive in the protected Not checked section.
    const review = bundleReviewReport(config, { nodes: [node], edges: [] }, issues, {
      extensionVersion: "test", targetLabel: "structural preview", structuralPreview: true,
      checkedAt: new Date("2026-12-05T00:00:00Z"), bundleRoot: root,
    });
    expect(review.slice(review.indexOf("### Not checked"))).toContain("2,000 files");
    // Rechecking is deterministic and does not accumulate mutable graph state.
    expect(buildInspectorIssues({ nodes: [node], edges: [] }, config, [], root).filter(issue => issue.kind === "check_incomplete")).toEqual(issues);
  });
});

describe("sync.paths coverage limitations (#639)", () => {
  function writeBundleFiles(files: Record<string, string>) {
    for (const [rel, text] of Object.entries(files)) {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text, "utf8");
    }
  }

  test("gates upload checks and emits single check_incomplete when targets.dev.sync.paths is [..] even if CLI normalized sync.paths to [.]", async () => {
    writeBundleFiles({
      "databricks.yml": stringify({
        bundle: { name: "sync_target_outside" },
        targets: { dev: { sync: { paths: [".."] } } },
        resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
      }),
      ".gitignore": "src/task.py\n",
      "src/task.py": "print(1)\n",
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "sync_target_outside", target: "dev" },
      sync: { paths: ["."] },
      targets: { dev: { sync: { paths: [".."] } } },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
    };
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
    expect(graph.uploadSyncLimitation).toBe("outside_bundle_root");
    expect(graph.sourceUpload).toBeUndefined();
    const issues = buildInspectorIssues(graph, config, [], root, "dev");
    expect(issues.filter((i) => i.kind === "excluded_from_sync")).toEqual([]);
    const incomplete = issues.filter((i) => i.kind === "check_incomplete");
    expect(incomplete).toHaveLength(1);
    expect(incomplete[0]).toMatchObject({
      id: "check-incomplete:sync-paths",
      severity: "info",
      kind: "check_incomplete",
      yamlPath: "sync.paths",
      file: path.join(root, "databricks.yml"),
    });
    expect(notCheckedIn(graph).some((item) => item.text.includes("sync.paths"))).toBe(false);
  });

  test("keeps the root [..] when a target adds [.], and reads resources/sync.yml [..] from its own folder", async () => {
    writeBundleFiles({
      "databricks.yml": stringify({
        bundle: { name: "override_dot" },
        sync: { paths: [".."] },
        targets: { dev: { sync: { paths: ["."] } } },
        resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
      }),
      ".gitignore": "src/task.py\n",
      "src/task.py": "print(1)\n",
    });
    const overrideConfig: ParsedBundleConfig = {
      bundle: { name: "override_dot", target: "dev" },
      sync: { paths: ["."] },
      targets: { dev: { sync: { paths: ["."] } } },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
    };
    // The CLI joins the target's list to the root's, so ".." is still uploaded (live, CLI
    // v1.30.0: root [".", "../shared"] with a target ["."] printed three sync paths).
    const overrideGraph = await extractBundleGraph(overrideConfig, root);
    expect(overrideGraph.uploadSyncLimitation).toBe("outside_bundle_root");
    expect(overrideGraph.sourceUpload).toBeUndefined();
    const overrideIssues = buildInspectorIssues(overrideGraph, overrideConfig, [], root, "dev");
    expect(overrideIssues.filter((i) => i.kind === "check_incomplete")).toHaveLength(1);
    expect(overrideIssues.filter((i) => i.kind === "excluded_from_sync")).toEqual([]);

    writeBundleFiles({
      "databricks.yml": stringify({
        bundle: { name: "included_sync" },
        include: ["resources/sync.yml"],
        resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
      }),
      "resources/sync.yml": "sync:\n  paths:\n    - ..\n",
    });
    const includedConfig: ParsedBundleConfig = {
      bundle: { name: "included_sync" },
      include: ["resources/sync.yml"],
      sync: { paths: [".."] },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
    };
    const includedGraph = await extractBundleGraph(includedConfig, root);
    expect(includedGraph.uploadSyncLimitation).toBeUndefined();
    expect(includedGraph.sourceUpload).toBeDefined();
    const includedIssues = buildInspectorIssues(includedGraph, includedConfig, [], root);
    expect(includedIssues.filter((i) => i.kind === "check_incomplete")).toEqual([]);
    expect(includedIssues.filter((i) => i.kind === "excluded_from_sync")).toHaveLength(1);
  });

  test.each([
    ["[., ../shared]", [".", "../shared"], "outside_bundle_root", undefined],
    ["[${var.p}] in preview", ["${var.p}"], "unresolved_paths", undefined],
  ] as const)("emits check_incomplete for %s on local task check", async (_label, paths, limitation, target) => {
    writeBundleFiles({
      "databricks.yml": stringify({
        bundle: { name: "sync_cases" },
        sync: { paths: [...paths] },
        variables: { p: { default: "." } },
        resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
      }),
      "src/task.py": "print(1)\n",
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "sync_cases", ...(target ? { target } : {}) },
      sync: { paths: [...paths] },
      variables: { p: { default: "." } },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
    };
    const graph = await extractBundleGraph(config, root);
    expect(graph.uploadSyncLimitation).toBe(limitation);
    expect(graph.sourceUpload).toBeUndefined();
    const issues = buildInspectorIssues(graph, config, [], root, target);
    expect(issues.filter((i) => i.kind === "check_incomplete")).toHaveLength(1);
  });

  describe("a variable in sync.include or sync.exclude (#1380)", () => {
    const withSync = async (sync: Record<string, string[]>, { written = sync, target }: { written?: Record<string, string[]>; target?: string } = {}) => {
      writeBundleFiles({
        "databricks.yml": stringify({ bundle: { name: "sync_lists" }, sync: written, variables: { gen: { default: "generated" } } }),
        ".gitignore": "generated/\n",
        "generated/task.py": "print(1)\n",
      });
      const config: ParsedBundleConfig = {
        bundle: { name: "sync_lists", ...(target ? { target } : {}) },
        sync,
        variables: { gen: { default: "generated" } },
        resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./generated/task.py" } }] } } },
      };
      const graph = await extractBundleGraph(config, root, target ? { target } : {});
      return buildInspectorIssues(graph, config, [], root, target)
        .filter(({ kind }) => kind === "check_incomplete" || kind === "excluded_from_sync")
        .map(({ kind, yamlPath, title }) => (kind === "check_incomplete" ? `${yamlPath}: ${title}` : kind));
    };
    const note = (list: string) => `sync.${list}: Not checked: upload and sync rules aren't checked because sync.${list} uses a variable.`;

    test.each(["include", "exclude"])("sync.%s gets a note in place of upload warnings", async (list) => {
      expect(await withSync({ [list]: ["${var.gen}/**"] })).toEqual([note(list)]);
      expect(await withSync({ [list]: ["src/**", "x_${bundle.target}/**"] })).toEqual([note(list)]);
    });

    test.each(["include", "exclude", "paths"])("the note is on the file whose sync.%s has the variable, not on the first file with that list", async (list) => {
      const files = { "databricks.yml": "src", "resources/a.yml": "lib", "resources/b.yml": "${var.gen}", "resources/c.yml": "x" };
      writeBundleFiles(Object.fromEntries(Object.entries(files).map(([file, folder]) => [
        file, `${file === "databricks.yml" ? "bundle: { name: b }\ninclude: [resources/*.yml]\n" : ""}sync:\n  ${list}: ["${folder}"]\n`,
      ])));
      const config: ParsedBundleConfig = { bundle: { name: "b" }, include: ["resources/a.yml", "resources/b.yml", "resources/c.yml"], sync: { [list]: Object.values(files) } };
      const graph = await extractBundleGraph(config, root);
      expect(graph.uploadSyncLimitation).toBe(`unresolved_${list}`);
      expect(graph.uploadSyncLocation).toEqual({ file: path.join(root, "resources", "b.yml"), line: 2 });
    });

    test("near miss (check_incomplete): a plain folder, escaped text, or a picked target is checked", async () => {
      expect(await withSync({ include: ["generated/**"] })).toEqual([]);
      expect(await withSync({ include: ["$${var.gen}/**"] })).toEqual(["excluded_from_sync"]);
      expect(await withSync({ include: ["generated/**"] }, { written: { include: ["${var.gen}/**"] }, target: "dev" })).toEqual([]);
      expect(await withSync({ include: ["other/**"] }, { written: { include: ["${var.gen}/**"] }, target: "dev" })).toEqual(["excluded_from_sync"]);
    });
  });

  test("sync.paths [src]: a file outside it isn't deployed unless sync.include brings it in", async () => {
    // Live, CLI v1.30.0, 2 runs: validate and deploy pass; the task outside sync.paths failed with
    // "Unable to access the notebook"; the one inside it and the one in sync.include ran.
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "subset" }, sync: { paths: ["src"], include: ["extra/**"] } }),
      "src/in_paths.py": "# Databricks notebook source\nprint(1)\n",
      "notebooks/outside.py": "# Databricks notebook source\nprint(1)\n",
      "extra/included.py": "# Databricks notebook source\nprint(1)\n",
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "subset" },
      sync: { paths: ["src"], include: ["extra/**"] },
      resources: { jobs: { j: { name: "j", tasks: [
        { task_key: "control_in_paths", notebook_task: { notebook_path: "./src/in_paths.py" } },
        { task_key: "near_miss_included", notebook_task: { notebook_path: "./extra/included.py" } },
        { task_key: "outside_paths", notebook_task: { notebook_path: "./notebooks/outside.py" } },
      ] } } },
    };
    const graph = await extractBundleGraph(config, root);
    expect(graph.uploadSyncLimitation).toBeUndefined();
    expect(graph.syncPathFolders).toEqual([path.join(root, "src")]);
    const issues = buildInspectorIssues(graph, config, [], root);
    expect(issues.filter((i) => i.kind === "check_incomplete")).toEqual([]);
    expect(issues.filter((i) => i.kind === "excluded_from_sync").map((i) => [i.taskName, i.title, i.fixHint])).toEqual([
      [
        "outside_paths",
        'Add "notebooks/outside.py" to sync.include: sync.paths only deploys "src", so it may be missing at run time.',
        "Add the file to sync.include in databricks.yml, or add its folder to sync.paths in databricks.yml (line 4).",
      ],
    ]);
  });

  test.each([
    ["no target picked", undefined],
    ["a target picked", "dev"],
  ])("near miss (excluded_from_sync): an empty sync.paths deploys nothing but what sync.include names (#1405), %s", async (_when, target) => {
    // Live, CLI v1.34.0, 2 runs each: with `[]` the run fails with "Unable to access the notebook";
    // a blank `paths:`, `[src]`, and `[]` with the file in sync.include run.
    const found = async (sync: Record<string, unknown>) => {
      writeBundleFiles({
        "databricks.yml": stringify({ bundle: { name: "empty" }, sync, targets: { dev: {} } }),
        "src/nb.py": "# Databricks notebook source\nprint(1)\n",
        "sql/mv.sql": "CREATE MATERIALIZED VIEW mv AS SELECT 1;\n",
      });
      const config: ParsedBundleConfig = {
        bundle: { name: "empty", ...(target ? { target } : {}) },
        ...(sync.include ? { sync: { include: sync.include as string[] } } : {}),
        resources: {
          jobs: { j: { name: "j", tasks: [{ task_key: "t", notebook_task: { notebook_path: "./src/nb.py" } }] } },
          pipelines: { p: { name: "p", libraries: [{ glob: { include: "./sql/**" } }] } },
        },
      };
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
      return buildInspectorIssues(graph, config, [], root, target).filter((i) => i.kind === "excluded_from_sync").map((i) => [i.title, i.fixHint]);
    };
    const fix = "Remove sync.paths in databricks.yml (line 4) to deploy the whole bundle folder, or list the folders to deploy. An empty list deploys no files, except those in sync.include.";
    expect(await found({ paths: [] })).toEqual([
      ['Remove the empty sync.paths: it stops every file from being deployed, so "./src/nb.py" may be missing at run time.', fix],
      ['Remove the empty sync.paths: it stops every file in "./sql/**" from being deployed, so the pipeline may find no source files at run time.', fix],
    ]);
    expect(await found({ paths: null })).toEqual([]);
    expect(await found({ paths: ["src", "sql"] })).toEqual([]);
    expect(await found({ paths: [], include: ["src/*.py", "sql/*"] })).toEqual([]);
  });

  test("sync.paths [src]: a pipeline folder outside it has no deployed source files", async () => {
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "subset_pipe" }, sync: { paths: ["src"] } }),
      "sql/mv.sql": "CREATE MATERIALIZED VIEW mv AS SELECT 1;\n",
      "kept/mv2.sql": "CREATE MATERIALIZED VIEW mv2 AS SELECT 1;\n",
    });
    const pipeline = (include: string) => ({ name: "p", libraries: [{ glob: { include } }] });
    const config: ParsedBundleConfig = {
      bundle: { name: "subset_pipe" },
      sync: { paths: ["src"] },
      resources: { pipelines: { outside: pipeline("./sql/**") } },
    };
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
    expect(buildInspectorIssues(graph, config, [], root).filter((i) => i.kind === "excluded_from_sync").map((i) => i.title)).toEqual([
      'Add "sql/**" to sync.include: sync.paths only deploys "src", so the pipeline may find no source files at run time.',
    ]);

    // Near miss: sync.include brings a folder outside sync.paths back.
    writeBundleFiles({ "databricks.yml": stringify({ bundle: { name: "subset_pipe" }, sync: { paths: ["src"], include: ["kept/**"] } }) });
    const keptConfig: ParsedBundleConfig = {
      bundle: { name: "subset_pipe" },
      sync: { paths: ["src"], include: ["kept/**"] },
      resources: { pipelines: { kept: pipeline("./kept/**") } },
    };
    const keptGraph = await enrichGraphWithFileContent(await extractBundleGraph(keptConfig, root));
    expect(buildInspectorIssues(keptGraph, keptConfig, [], root).filter((i) => i.kind === "excluded_from_sync")).toEqual([]);
  });

  test("sync.paths [src]: a %run notebook outside it gets a sync.include pattern from the bundle root", async () => {
    // Live, CLI v1.30.0, 2 runs: run_out failed with "Notebook not found"; run_ctl (%run inside
    // src) ran; and with "helpers/helper_out.py" in sync.include, bundle sync --dry-run uploads it.
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "subset_run" }, sync: { paths: ["src"] } }),
      "src/runner_out.py": "# Databricks notebook source\n# MAGIC %run ../helpers/helper_out\n",
      "src/runner_ctl.py": "# Databricks notebook source\n# MAGIC %run ./helper_ctl\n",
      "src/helper_ctl.py": "# Databricks notebook source\nHELPER = 1\n",
      "helpers/helper_out.py": "# Databricks notebook source\nHELPER = 1\n",
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "subset_run" },
      sync: { paths: ["src"] },
      resources: { jobs: { j: { name: "j", tasks: [
        { task_key: "run_out", notebook_task: { notebook_path: "./src/runner_out.py" } },
        { task_key: "run_ctl", notebook_task: { notebook_path: "./src/runner_ctl.py" } },
      ] } } },
    };
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
    expect(buildInspectorIssues(graph, config, [], root).filter((i) => i.kind === "excluded_from_sync").map((i) => [i.taskName, i.title])).toEqual([
      ["run_out", 'Add "helpers/helper_out.py" to sync.include: sync.paths only deploys "src", so it may be missing at run time.'],
    ]);
  });

  test("sync.paths [src] with a target: still read from the YAML files, not validate's output", async () => {
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "subset_target" }, sync: { paths: ["src"] }, targets: { dev: {} } }),
      "notebooks/outside.py": "# Databricks notebook source\nprint(1)\n",
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "subset_target", target: "dev" },
      sync: { paths: ["src"] },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", notebook_task: { notebook_path: "./notebooks/outside.py" } }] } } },
    };
    const graph = await extractBundleGraph(config, root);
    expect(graph.syncPathFolders).toEqual([path.join(root, "src")]);
    const issues = buildInspectorIssues(graph, config, [], root, "dev");
    expect(issues.filter((i) => i.kind === "excluded_from_sync")).toHaveLength(1);
  });

  test("resolved ${var.p} in active target does not emit check_incomplete", async () => {
    writeBundleFiles({
      "databricks.yml": stringify({
        bundle: { name: "var_resolved" },
        sync: { paths: ["${var.p}"] },
        variables: { p: { default: "." } },
        resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
      }),
      ".gitignore": "src/task.py\n",
      "src/task.py": "print(1)\n",
    });
    const config: ParsedBundleConfig = {
      bundle: { name: "var_resolved", target: "dev" },
      sync: { paths: ["."] },
      variables: { p: { default: ".", value: "." } },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
    };
    const graph = await extractBundleGraph(config, root);
    expect(graph.uploadSyncLimitation).toBeUndefined();
    const issues = buildInspectorIssues(graph, config, [], root, "dev");
    expect(issues.filter((i) => i.kind === "check_incomplete")).toEqual([]);
    expect(issues.filter((i) => i.kind === "excluded_from_sync")).toHaveLength(1);
  });

  test("emits check_incomplete for pipeline, environment requirements/project, and workspace path clash checks; quiet for remote/default", async () => {
    // Pipeline source
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "pipe_case" }, sync: { paths: [".."] } }),
      "sql/mv.sql": "CREATE MATERIALIZED VIEW mv AS SELECT 1;\n",
    });
    const pipeConfig: ParsedBundleConfig = {
      bundle: { name: "pipe_case" },
      sync: { paths: [".."] },
      resources: { pipelines: { p: { name: "p", libraries: [{ glob: { include: "./sql/**" } }] } } },
    };
    const pipeGraph = await enrichGraphWithFileContent(await extractBundleGraph(pipeConfig, root));
    expect(buildInspectorIssues(pipeGraph, pipeConfig, [], root).filter((i) => i.kind === "check_incomplete")).toHaveLength(1);

    // Environment requirements.txt
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "env_case" }, sync: { paths: ["./sub"] } }),
      "requirements.txt": "requests==2.32.0\n",
    });
    const envConfig: ParsedBundleConfig = {
      bundle: { name: "env_case" },
      sync: { paths: ["./sub"] },
      resources: {
        jobs: {
          j: {
            name: "j",
            environments: [{ environment_key: "default", spec: { environment_version: "2", dependencies: ["-r requirements.txt"] } }],
            tasks: [{ task_key: "t", environment_key: "default", notebook_task: { notebook_path: "/Workspace/Shared/nb" } }],
          },
        },
      },
    };
    // sync.paths [./sub] uploads part of the bundle root: checked, so the requirements file
    // outside it is reported rather than "not checked".
    const envGraph = await extractBundleGraph(envConfig, root);
    const envIssues = buildInspectorIssues(envGraph, envConfig, [], root);
    expect(envIssues.filter((i) => i.kind === "check_incomplete")).toEqual([]);
    expect(envIssues.filter((i) => i.kind === "excluded_from_sync").map((i) => i.title)).toEqual([
      'Environment "default": requirements file "requirements.txt" is excluded from upload, so the run may fail.',
    ]);

    // Workspace path clash candidate without tasks
    fs.rmSync(path.join(root, "sql"), { recursive: true, force: true });
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "clash_case" }, sync: { paths: [".."] } }),
      "src/dup.py": "# Databricks notebook source\nprint(1)\n",
      "src/dup.sql": "-- Databricks notebook source\nSELECT 1\n",
    });
    const clashConfig: ParsedBundleConfig = { bundle: { name: "clash_case" }, sync: { paths: [".."] }, resources: {} };
    const clashGraph = await extractBundleGraph(clashConfig, root);
    const clashIssues = buildInspectorIssues(clashGraph, clashConfig, [], root);
    expect(clashIssues.filter((i) => i.kind === "same_workspace_path")).toEqual([]);
    expect(clashIssues.filter((i) => i.kind === "check_incomplete")).toHaveLength(1);

    // Remote-only task stays quiet (no sync-affected local check)
    fs.rmSync(path.join(root, "src"), { recursive: true, force: true });
    const remoteConfig: ParsedBundleConfig = {
      bundle: { name: "remote_only" },
      sync: { paths: [".."] },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", notebook_task: { notebook_path: "/Workspace/Shared/nb" } }] } } },
    };
    const remoteGraph = await extractBundleGraph(remoteConfig, root);
    expect(buildInspectorIssues(remoteGraph, remoteConfig, [], root).filter((i) => i.kind === "check_incomplete")).toEqual([]);

    // Default sync settings / sync.include / sync.exclude stay quiet
    writeBundleFiles({
      "databricks.yml": stringify({ bundle: { name: "default_sync" }, sync: { include: ["src/**"], exclude: ["*.tmp"] } }),
      "src/task.py": "print(1)\n",
    });
    const defaultConfig: ParsedBundleConfig = {
      bundle: { name: "default_sync" },
      sync: { include: ["src/**"], exclude: ["*.tmp"] },
      resources: { jobs: { j: { name: "j", tasks: [{ task_key: "t", spark_python_task: { python_file: "./src/task.py" } }] } } },
    };
    const defaultGraph = await extractBundleGraph(defaultConfig, root);
    expect(buildInspectorIssues(defaultGraph, defaultConfig, [], root).filter((i) => i.kind === "check_incomplete")).toEqual([]);
  });
});
