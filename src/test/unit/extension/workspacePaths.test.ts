import { describe, test, expect, beforeEach, afterEach } from "@jest/globals";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { localizeBundleRootPaths, localizeWorkspacePaths, type MissingUpload, type SourceDocument } from "../../../bundle/workspacePaths.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { notCheckedIn } from "../../../bundle/notChecked.js";

// Shapes follow real `bundle validate -o json` output for a fully resolved target (CLI
// 1.21.0, checked against a workspace): local paths become paths under
// workspace.file_path, relative to the sync root, and notebooks lose their extension.
const FILES = "/Workspace/Users/someone@example.com/.bundle/demo/dev/files";
// With `workspace.sync_mode: immutable` (CLI 1.23.0, checked against a workspace), the same
// paths come under a reference to the snapshot that deploy uploads (#344).
const SNAPSHOT_FILES = "${resources.internal_immutable_snapshots.immutable.full_path}/files";

let parent: string;
let bundleRoot: string;
let resourcesDir: string;

async function touch(relative: string, content = ""): Promise<void> {
  const file = path.join(bundleRoot, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

const job = (tasks: unknown[]) => ({ resources: { jobs: { j: { tasks } } } });
const notebookTask = (key: string, notebookPath: string) => ({
  task_key: key,
  notebook_task: { notebook_path: notebookPath },
});

/** CLI output for a real target, given its resources. */
function output(resources: unknown, extra: Record<string, unknown> = {}): ParsedBundleConfig {
  return {
    bundle: { name: "demo", target: "dev" },
    workspace: { file_path: FILES },
    ...(resources as object),
    ...extra,
  } as unknown as ParsedBundleConfig;
}

/** The bundle's YAML as written, in `resources/job.yml`. */
const writtenInResources = (resources: unknown): SourceDocument[] => [
  { file: path.join(resourcesDir, "job.yml"), doc: resources },
];
const dirOf = () => resourcesDir;
const notebookPathOf = (config: ParsedBundleConfig, index = 0) =>
  (config as any).resources.jobs.j.tasks[index].notebook_task.notebook_path;

beforeEach(async () => {
  parent = await mkdtemp(path.join(tmpdir(), "bdi-ws-paths-"));
  bundleRoot = path.join(parent, "proj");
  resourcesDir = path.join(bundleRoot, "resources");
  await mkdir(resourcesDir, { recursive: true });
  await touch("src/nb.py", "# Databricks notebook source\n");
});

afterEach(async () => {
  await rm(parent, { recursive: true, force: true });
});

describe("localizeWorkspacePaths: normal cases", () => {
  test.each([
    ["the bundle's files folder", FILES],
    ["an immutable snapshot (#344)", SNAPSHOT_FILES],
    ["an immutable snapshot from CLI 1.6–1.15", "${workspace.snapshot_path}/files"],
  ])("maps every field the inspector reads back to the file as written, uploaded to %s", async (_case, FILES) => {
    await touch("src/inner.py", "# Databricks notebook source\n");
    await touch("src/script.py");
    await touch("src/query.sql");
    await touch("dbt/dbt_project.yml");
    await touch("pipelines/nb.sql", "-- Databricks notebook source\n");
    await touch("pipelines/p1.py");
    await touch("pipelines/glob/g.py");
    const resources = (paths: Record<string, string>) => ({
      resources: {
        jobs: {
          j: {
            tasks: [
              notebookTask("notebook", paths.nb!),
              { task_key: "python", spark_python_task: { python_file: paths.py } },
              { task_key: "sql", sql_task: { file: { path: paths.sql } } },
              { task_key: "dbt", dbt_task: { project_directory: paths.dbt } },
              { task_key: "loop", for_each_task: { task: notebookTask("inner", paths.inner!) } },
            ],
          },
        },
        pipelines: {
          p: {
            libraries: [
              { notebook: { path: paths.pnb } },
              { file: { path: paths.pfile } },
              { glob: { include: paths.glob } },
            ],
          },
        },
      },
    });
    const written = resources({
      nb: "../src/nb.py", py: "../src/script.py", sql: "../src/query.sql", dbt: "../dbt",
      inner: "../src/inner.py", pnb: "../pipelines/nb.sql", pfile: "../pipelines/p1.py", glob: "../pipelines/glob/**",
    });
    const cli = resources({
      nb: `${FILES}/src/nb`, py: `${FILES}/src/script.py`, sql: `${FILES}/src/query.sql`, dbt: `${FILES}/dbt`,
      inner: `${FILES}/src/inner`, pnb: `${FILES}/pipelines/nb`, pfile: `${FILES}/pipelines/p1.py`, glob: `${FILES}/pipelines/glob/**`,
    });

    const out = localizeWorkspacePaths(output(cli, { workspace: { file_path: FILES } }), writtenInResources(written), dirOf, bundleRoot);

    expect((out as any).resources).toEqual(written.resources);
  });

  // #520: validate doesn't check globs, and the pipeline fails at run with LIBRARY_FILE_NOT_FOUND
  // (live, CLI 1.27.0). Mapped back, the pipeline check finds the folder has no files.
  test("a pipeline glob whose folder doesn't exist is mapped back too", () => {
    const pipeline = (include: string) => ({ resources: { pipelines: { p: { libraries: [{ glob: { include } }] } } } });
    const out = localizeWorkspacePaths(output(pipeline(`${FILES}/resources/src/dlt/**`)), writtenInResources(pipeline("src/dlt/**")), dirOf, bundleRoot) as any;
    expect(out.resources.pipelines.p.libraries[0].glob.include).toBe("./src/dlt/**");
  });

  test("a pipeline's root_path is mapped back, and one that isn't uploaded is left alone (#1125)", async () => {
    await touch("etl/utilities/settings.py");
    const pipelines = (root: string, include: string) => ({ resources: { pipelines: { p: { root_path: root, libraries: [{ glob: { include } }] } } } });
    const rootOf = (root: string) => (localizeWorkspacePaths(
      output(pipelines(root, `${FILES}/etl/transformations/**`)),
      writtenInResources(pipelines("../etl", "../etl/transformations/**")),
      dirOf,
      bundleRoot,
    ) as any).resources.pipelines.p.root_path;
    expect(rootOf(`${FILES}/etl`)).toBe("../etl");
    expect(rootOf("/Workspace/Shared/etl")).toBe("/Workspace/Shared/etl");
  });

  test("end to end: a module under root_path that sets a name is found with a target picked (#1125)", async () => {
    const pipeline = (root: string) => ({ name: "p", root_path: root, libraries: [{ glob: { include: `${root}/transformations/**` } }] });
    await touch("databricks.yml", JSON.stringify({ bundle: { name: "demo" }, targets: { dev: {} }, resources: { pipelines: { p: pipeline("./pipelines/etl") } } }));
    await touch("pipelines/etl/transformations/t.py", 'import utilities.settings\n\nregion = spark.conf.get("region")\n');
    const settingIssues = async () => {
      const config = output({ resources: { pipelines: { p: pipeline(`${FILES}/pipelines/etl`) } } });
      const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
      return buildInspectorIssues(graph, config, [], bundleRoot, "dev").filter((issue) => issue.kind === "pipeline_setting_not_set").length;
    };
    await touch("pipelines/etl/utilities/settings.py", "x = 1\n");
    expect(await settingIssues()).toBe(1);
    await touch("pipelines/etl/utilities/settings.py", 'spark.conf.set("region", "eu")\n');
    expect(await settingIssues()).toBe(0);
  });

  test("a resource defined in the bundle folder gets ./ paths", () => {
    const sources = [{ file: path.join(bundleRoot, "databricks.yml"), doc: job([notebookTask("t", "./src/nb.py")]) }];
    const out = localizeWorkspacePaths(output(job([notebookTask("t", `${FILES}/src/nb`)])), sources, () => bundleRoot, bundleRoot);
    expect(notebookPathOf(out)).toBe("./src/nb.py");
  });

  test("leaves other values alone, such as a parameter that names a workspace file", () => {
    const cli = job([{ ...notebookTask("t", `${FILES}/src/nb`), notebook_task: { notebook_path: `${FILES}/src/nb`, base_parameters: { conf: `${FILES}/conf.yml` } } }]);
    const out = localizeWorkspacePaths(output(cli), writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf, bundleRoot) as any;
    expect(out.resources.jobs.j.tasks[0].notebook_task.base_parameters.conf).toBe(`${FILES}/conf.yml`);
  });

  test("leaves the structural preview and partial runs alone (no rewritten paths)", () => {
    const preview = output(job([notebookTask("t", "../src/nb.py")]));
    expect(localizeWorkspacePaths(preview, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf, bundleRoot)).toBe(preview);
    const templated = output(job([notebookTask("t", "../src/nb.py")]), { workspace: { file_path: "${workspace.root_path}/files" } });
    expect(localizeWorkspacePaths(templated, [], dirOf, bundleRoot)).toBe(templated);
  });

  test("does not change the CLI output it was given", () => {
    const cli = output(job([notebookTask("t", `${FILES}/src/nb`)]));
    const before = JSON.stringify(cli);
    localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf, bundleRoot);
    expect(JSON.stringify(cli)).toBe(before);
  });
});

describe("localizeWorkspacePaths: where the files were uploaded from", () => {
  test("a parent folder (sync.paths outside the bundle)", () => {
    const out = localizeWorkspacePaths(
      output(job([notebookTask("t", `${FILES}/proj/src/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/nb.py")])),
      dirOf,
      bundleRoot,
    );
    expect(notebookPathOf(out)).toBe("../src/nb.py");
  });

  test("a bundle folder that contains a folder with its own name is not mistaken for the upload folder", async () => {
    // proj/proj/src/nb.py exists too; the upload folder is the parent, so the file is proj/src/nb.py.
    await touch("proj/src/nb.py", "# Databricks notebook source\n");
    const out = localizeWorkspacePaths(
      output(job([notebookTask("t", `${FILES}/proj/src/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/nb.py")])),
      dirOf,
      bundleRoot,
    );
    expect(path.resolve(resourcesDir, notebookPathOf(out))).toBe(path.join(bundleRoot, "src", "nb.py"));
  });

  test("anchors that disagree on the upload folder map nothing", async () => {
    await touch("x/b.py", "# Databricks notebook source\n");
    const cli = output(job([notebookTask("a", `${FILES}/src/nb`), notebookTask("b", `${FILES}/proj/x/b`)]));
    const written = writtenInResources(job([notebookTask("a", "../src/nb.py"), notebookTask("b", "../x/b.py")]));
    expect(localizeWorkspacePaths(cli, written, dirOf, bundleRoot)).toBe(cli);
  });

  // Every path is a workspace substitution, so none shows where the files come from (#1465).
  // CLI v0.299.2, v1.17.0 and v1.34.0, 2026-12-31.
  describe("with no anchor, from the folder sync.paths leads to (#1465)", () => {
    const from = (rest: string, sync?: unknown) => {
      const missing = new Map<string, MissingUpload>();
      const cli = output(job([notebookTask("t", `${FILES}/${rest}`)]));
      const written: SourceDocument[] = [
        ...writtenInResources(job([notebookTask("t", `\${workspace.file_path}/${rest}`)])),
        ...(sync ? [{ file: path.join(bundleRoot, "databricks.yml"), doc: { sync } }] : []),
      ];
      const out = localizeWorkspacePaths(cli, written, dirOf, bundleRoot, missing);
      return { path: out === cli ? "as the CLI gave it" : notebookPathOf(out), missing: [...missing.values()] };
    };

    test("the bundle folder, with and without the extension", () => {
      expect(from("src/nb.py")).toEqual({ path: "../src/nb.py", missing: [] });
      expect(from("src/nb")).toEqual({ path: "../src/nb.py", missing: [] });
    });

    test("the folder above, when sync.paths reaches there", async () => {
      await touch("../common/shared.py", "# Databricks notebook source\n");
      const sync = { paths: [".", "../common"] };
      expect(from("proj/src/nb", sync)).toEqual({ path: "../src/nb.py", missing: [] });
      expect(from("common/shared", sync)).toEqual({ path: "../../common/shared.py", missing: [] });
      expect(from("src/nb", sync)).toEqual({
        path: "as the CLI gave it",
        missing: [{ shown: "${workspace.file_path}/src/nb", file: path.join(parent, "src", "nb") }],
      });
    });

    test("near miss (missing_file): two files it could be, a folder, and a path out of the upload folder are left alone", async () => {
      await touch("src/two.py", "# Databricks notebook source\n");
      await touch("src/two.sql", "-- Databricks notebook source\n");
      await touch("../outside.py", "# Databricks notebook source\n");
      for (const rest of ["src/two", "src", "../outside", "src/../../outside.py", "../gone"]) {
        expect([rest, from(rest)]).toEqual([rest, { path: "as the CLI gave it", missing: [] }]);
      }
      expect(from("src/../src/nb").path).toBe("../src/nb.py");
    });

    test("a missing file isn't reported when a path as written shows another upload folder than sync.paths", () => {
      const missing = new Map<string, MissingUpload>();
      const cli = output(job([notebookTask("a", `${FILES}/proj/src/nb`), notebookTask("b", `${FILES}/gone`)]));
      const written = writtenInResources(job([notebookTask("a", "../src/nb.py"), notebookTask("b", "${workspace.file_path}/gone")]));
      expect(notebookPathOf(localizeWorkspacePaths(cli, written, dirOf, bundleRoot, missing))).toBe("../src/nb.py");
      expect(missing.size).toBe(0);
    });
  });

  test("one literal path anchors the others, including a workspace substitution", async () => {
    await touch("src/b.py", "# Databricks notebook source\n");
    const cli = output(job([notebookTask("a", `${FILES}/src/nb`), notebookTask("b", `${FILES}/src/b.py`)]));
    const written = writtenInResources(job([notebookTask("a", "../src/nb.py"), notebookTask("b", "${workspace.file_path}/src/b.py")]));
    const out = localizeWorkspacePaths(cli, written, dirOf, bundleRoot);
    expect([notebookPathOf(out, 0), notebookPathOf(out, 1)]).toEqual(["../src/nb.py", "../src/b.py"]);
  });
});

describe("localizeWorkspacePaths: how a path was written", () => {
  test("a variable, filled in from the CLI's final value", () => {
    const cli = output(job([notebookTask("t", `${FILES}/src/nb`)]), { variables: { nb_dir: { value: "../src" } } });
    const out = localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "${var.nb_dir}/nb.py")])), dirOf, bundleRoot);
    expect(notebookPathOf(out)).toBe("../src/nb.py");
  });

  test("${bundle.target}, filled in from the CLI output", async () => {
    await touch("src/dev/nb.py", "# Databricks notebook source\n");
    const out = localizeWorkspacePaths(
      output(job([notebookTask("t", `${FILES}/src/dev/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/${bundle.target}/nb.py")])),
      dirOf,
      bundleRoot,
    );
    expect(notebookPathOf(out)).toBe("../src/dev/nb.py");
  });

  test("a path the selected target overrides uses the target's value", async () => {
    await touch("src/b.py", "# Databricks notebook source\n");
    const sources: SourceDocument[] = [
      { file: path.join(bundleRoot, "databricks.yml"), doc: { ...job([notebookTask("t", "./src/nb.py")]), targets: { dev: job([notebookTask("t", "./src/b.py")]) } } },
    ];
    const out = localizeWorkspacePaths(output(job([notebookTask("t", `${FILES}/src/b`)])), sources, () => bundleRoot, bundleRoot);
    expect(notebookPathOf(out)).toBe("./src/b.py");
  });

  test("the written notebook decides when nb.py and nb.sql both exist", async () => {
    await touch("src/nb.sql", "-- Databricks notebook source\n");
    const out = localizeWorkspacePaths(
      output(job([notebookTask("t", `${FILES}/src/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/nb.sql")])),
      dirOf,
      bundleRoot,
    );
    expect(notebookPathOf(out)).toBe("../src/nb.sql");
  });

  test("without its own anchor, an ambiguous notebook stays as the CLI gave it; the others are mapped", async () => {
    await touch("src/other.py", "# Databricks notebook source\n");
    await touch("src/other.sql", "-- Databricks notebook source\n");
    const cli = output(job([notebookTask("a", `${FILES}/src/nb`), notebookTask("b", `${FILES}/src/other`)]));
    const written = writtenInResources(job([notebookTask("a", "../src/nb.py"), notebookTask("b", "${workspace.file_path}/src/other")]));
    const out = localizeWorkspacePaths(cli, written, dirOf, bundleRoot);
    expect([notebookPathOf(out, 0), notebookPathOf(out, 1)]).toEqual(["../src/nb.py", `${FILES}/src/other`]);
  });

  test("a dbt project written as the upload folder itself", async () => {
    await touch("dbt_project.yml");
    const dbt = (dir: string) => job([{ task_key: "dbt", dbt_task: { project_directory: dir } }]);
    const sources = [{ file: path.join(bundleRoot, "databricks.yml"), doc: dbt(".") }];
    const out = localizeWorkspacePaths(output(dbt(FILES)), sources, () => bundleRoot, bundleRoot) as any;
    expect(out.resources.jobs.j.tasks[0].dbt_task.project_directory).toBe(".");
  });
});

describe("localizeWorkspacePaths: immutable sync mode (#344)", () => {
  const immutable = (resources: unknown) => output(resources, { workspace: { file_path: SNAPSHOT_FILES } });

  test.each(["${workspace.snapshot_path}/files", "${workspace.snapshot_path}/src/files"])("legacy resource prefix %s with an unchanged workspace.file_path", (prefix) => {
    const cli = output(job([notebookTask("t", `${prefix}/src/nb`)]), { experimental: { immutable_folder: true } });
    const out = localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf, bundleRoot);
    expect(notebookPathOf(out)).toBe("../src/nb.py");
  });

  test("a parent folder (sync.paths outside the bundle)", () => {
    const out = localizeWorkspacePaths(
      immutable(job([notebookTask("t", `${SNAPSHOT_FILES}/proj/src/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/nb.py")])),
      dirOf,
      bundleRoot,
    );
    expect(notebookPathOf(out)).toBe("../src/nb.py");
  });

  test("only that exact reference: the snapshot's artifacts folder or another reference maps nothing", () => {
    for (const filePath of [
      "${resources.internal_immutable_snapshots.immutable.full_path}/artifacts",
      "${resources.internal_immutable_snapshots.other.full_path}/files",
    ]) {
      const cli = output(job([notebookTask("t", `${filePath}/src/nb`)]), { workspace: { file_path: filePath } });
      expect(localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf, bundleRoot)).toBe(cli);
    }
  });

  test("end to end: the file is checked for the target, with no path_not_checked note", async () => {
    await writeFile(path.join(resourcesDir, "job.yml"), "resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: nb\n          notebook_task:\n            notebook_path: ../src/nb.py\n");
    await writeFile(path.join(bundleRoot, "databricks.yml"), "bundle:\n  name: demo\nworkspace:\n  sync_mode: immutable\ninclude:\n  - resources/*.yml\n");
    const reported = { ...immutable(job([notebookTask("nb", `${SNAPSHOT_FILES}/src/nb`)])), include: ["resources/job.yml"] } as unknown as ParsedBundleConfig;
    const graph = await extractBundleGraph(reported, bundleRoot);
    const task = graph.nodes.find((node) => node.nodeType === "task");
    expect(task?.taskData?.fileReferences[0]).toMatchObject({ path: "../src/nb.py", exists: true });
    expect(buildInspectorIssues(graph, reported, [], bundleRoot, "dev").map((issue) => issue.kind)).not.toContain("path_not_checked");
  });
});

describe("extractBundleGraph reads real target paths through YAML merge keys", () => {
  test("a job built from a YAML anchor (<<: *job) is still an anchor", async () => {
    await writeFile(
      path.join(bundleRoot, "databricks.yml"),
      ["bundle: {name: demo}", "base: &job", "  tasks:", "    - task_key: t", "      notebook_task: {notebook_path: ./src/nb.py}", "resources:", "  jobs:", "    j:", "      <<: *job", ""].join("\n"),
    );
    const graph = await extractBundleGraph(output(job([notebookTask("t", `${FILES}/src/nb`)])), bundleRoot);
    const task = graph.nodes.find((node) => node.nodeType === "task");
    expect(task?.taskData?.fileReferences[0]).toMatchObject({ path: "./src/nb.py", exists: true });
  });
});

// Shape from real `bundle validate -t dev -o json` output, CLI 1.21.0, logged in: when a
// path fails the CLI's check, it stops and leaves every path relative to the bundle root,
// with no workspace.file_path prefix.
describe("localizeBundleRootPaths", () => {
  const rootOutput = (resources: unknown) =>
    ({ bundle: { name: "demo", target: "dev" }, ...(resources as object) }) as unknown as ParsedBundleConfig;

  test("maps each field back to the value written in its YAML file", () => {
    const written = {
      resources: {
        jobs: {
          j: {
            tasks: [
              notebookTask("nb", "../src/etl"),
              { task_key: "py", spark_python_task: { python_file: "../src/job.py" } },
              { task_key: "loop", for_each_task: { task: notebookTask("inner", "../src/nb.py") } },
            ],
          },
        },
        pipelines: { p: { libraries: [{ notebook: { path: "../src/nb.py" } }, { glob: { include: "../src/dlt/**" } }] } },
      },
    };
    const reported = rootOutput({
      resources: {
        jobs: {
          j: {
            tasks: [
              notebookTask("nb", "src/etl"),
              { task_key: "py", spark_python_task: { python_file: "src/job.py" } },
              { task_key: "loop", for_each_task: { task: notebookTask("inner", "src/nb.py") } },
            ],
          },
        },
        pipelines: { p: { libraries: [{ notebook: { path: "src/nb.py" } }, { glob: { include: "src/dlt/**" } }] } },
      },
    });
    const result = localizeBundleRootPaths(reported, writtenInResources(written), dirOf, bundleRoot) as any;
    expect(result.resources.jobs.j.tasks.map((t: any) => t.notebook_task?.notebook_path ?? t.spark_python_task?.python_file ?? t.for_each_task.task.notebook_task.notebook_path)).toEqual(["../src/etl", "../src/job.py", "../src/nb.py"]);
    expect(result.resources.pipelines.p.libraries[0].notebook.path).toBe("../src/nb.py");
    expect(result.resources.pipelines.p.libraries[1].glob.include).toBe("../src/dlt/**");
  });

  test("reads a target override from databricks.yml, where it is written", () => {
    const sources: SourceDocument[] = [
      { file: path.join(resourcesDir, "job.yml"), doc: job([notebookTask("nb", "../src/nb.py")]) },
      { file: path.join(bundleRoot, "databricks.yml"), doc: { targets: { dev: job([notebookTask("nb", "./src/other.py")]) } } },
    ];
    const result = localizeBundleRootPaths(rootOutput(job([notebookTask("nb", "src/other.py")])), sources, dirOf, bundleRoot);
    expect(notebookPathOf(result)).toBe("../src/other.py");
  });

  // #518, CLI 1.27.0 with a login: library files come from the bundle root even when nothing
  // failed, and a target's libraries are added to the job's own.
  test("maps task libraries back, found by their task and file, not their position", () => {
    const withLibraries = (libraries: unknown[]) => job([{ ...notebookTask("nb", "../src/nb.py"), libraries }]);
    const sources: SourceDocument[] = [
      { file: path.join(resourcesDir, "job.yml"), doc: withLibraries([{ whl: "../dist/a.whl" }, { jar: "dist/wrong.jar" }]) },
      { file: path.join(bundleRoot, "databricks.yml"), doc: { targets: { dev: withLibraries([{ whl: "dist/b.whl" }]) } } },
    ];
    const reported = rootOutput(
      withLibraries([{ whl: "dist/b.whl" }, { whl: "dist/a.whl" }, { jar: "resources/dist/wrong.jar" }, { whl: "other/c.whl" }, { pypi: { package: "x" } }]),
    );
    const result = localizeBundleRootPaths(reported, sources, dirOf, bundleRoot) as any;
    expect(result.resources.jobs.j.tasks[0].libraries).toEqual([
      { whl: "../dist/b.whl" },
      { whl: "../dist/a.whl" },
      // Written from the bundle root in resources/job.yml: kept pointing where the CLI reads it.
      { jar: "./dist/wrong.jar" },
      // Not written for this task, so a variable holds it: counted from the bundle root, as the CLI does (#1464).
      { whl: "../other/c.whl" },
      { pypi: { package: "x" } },
    ]);
  });

  // What validate prints: CLI v0.299.2, v1.17.0 and v1.34.0, 2026-12-31. Which files deploy finds: v0.299.0 and v1.34.0, 2027-01-01.
  describe("libraries when sync.paths reaches above the bundle, or a variable holds them (#1464)", () => {
    const task = (libraries: unknown, notebook?: string) => ({ task_key: "t", ...(notebook ? { notebook_task: { notebook_path: notebook } } : {}), libraries });
    const mapped = (reported: unknown, written: unknown, sync?: unknown, notebook: [string, string] | [] = []) => {
      const sources: SourceDocument[] = [
        ...writtenInResources(job([task(written, notebook[1])])),
        ...(sync ? [{ file: path.join(bundleRoot, "databricks.yml"), doc: { sync } }] : []),
      ];
      return (localizeBundleRootPaths(rootOutput(job([task(reported, notebook[0])])), sources, dirOf, bundleRoot) as any).resources.jobs.j.tasks[0].libraries;
    };
    const ABOVE = { paths: [".", "../common"] };

    test("a library of the bundle, and one in the other folder", () => {
      expect(mapped([{ whl: "proj/dist/a.whl" }, { jar: "common/b.jar" }], [{ whl: "../dist/a.whl" }, { jar: "../../common/b.jar" }], ABOVE)).toEqual([
        { whl: "../dist/a.whl" },
        { jar: "../../common/b.jar" },
      ]);
    });

    test("another path failed, so the CLI still counts them from the bundle folder", () => {
      expect(mapped([{ whl: "dist/a.whl" }], [{ whl: "../dist/a.whl" }], ABOVE, ["src/gone.py", "../src/gone.py"])).toEqual([{ whl: "../dist/a.whl" }]);
      expect(mapped([{ whl: "dist/a.whl" }], "${var.libs}", ABOVE, ["src/gone.py", "../src/gone.py"])).toEqual([{ whl: "../dist/a.whl" }]);
    });

    test("held in a variable: where the file is, or else where deploy looks for it", async () => {
      expect(mapped([{ whl: "dist/a.whl" }], "${var.libs}")).toEqual([{ whl: "../dist/a.whl" }]);
      expect(mapped([{ whl: "proj/dist/a.whl" }], "${var.libs}", ABOVE)).toEqual([{ whl: "../dist/a.whl" }]);
      await touch("dist/a.whl");
      expect(mapped([{ whl: "dist/a.whl[extra]" }], "${var.libs}")).toEqual([{ whl: "../dist/a.whl[extra]" }]);
    });

    test("near miss (missing_library): a library that isn't counted from a folder here stays as it is", () => {
      const elsewhere = [{ whl: "/Workspace/Shared/a.whl" }, { whl: "/Volumes/a/b/c/a.whl" }, { whl: "dbfs:/libs/a.whl" }, { jar: "s3://bucket/a.jar" }, { whl: "${var.unset}/a.whl" }];
      expect(mapped(elsewhere, "${var.libs}")).toEqual(elsewhere);
      expect(mapped(elsewhere, elsewhere, ABOVE)).toEqual(elsewhere);
    });
  });

  test("a task list or pipeline sources held in a variable are counted from the bundle root (#1464)", () => {
    const reported = {
      resources: {
        jobs: { j: { tasks: [notebookTask("nb", "src/nb.py")] }, git: { git_source: { git_branch: "main" }, tasks: [notebookTask("nb", "src/nb.py")] } },
        pipelines: { p: { libraries: [{ file: { path: "src/a.sql" } }] } },
      },
    };
    const written = { resources: { jobs: { j: { tasks: "${var.tasks}" }, git: { git_source: { git_branch: "main" }, tasks: "${var.tasks}" } }, pipelines: { p: { libraries: "${var.sources}" } } } };
    const { jobs, pipelines } = (localizeBundleRootPaths(rootOutput(reported), writtenInResources(written), dirOf, bundleRoot) as any).resources;
    expect(jobs.j.tasks[0].notebook_task.notebook_path).toBe("../src/nb.py");
    expect(pipelines.p.libraries[0].file.path).toBe("../src/a.sql");
    // Those are files in the Git repository.
    expect(jobs.git.tasks[0].notebook_task.notebook_path).toBe("src/nb.py");
  });

  // With one missing file, the paths written in these ways were left counted from the bundle
  // folder, so the files looked missing too (CLI v1.34.0, 2026-12-30).
  describe("ways of writing a path or a key (#1379)", () => {
    const VARIABLES = { variables: { dirs: { value: { nb: "../src", list: ["../src"] } }, name: { value: "load" }, year: { value: 2024 } } };
    const written = (task: unknown) => writtenInResources(job([task]));
    const back = (reported: unknown, sources: SourceDocument[]) =>
      (localizeBundleRootPaths(rootOutput({ ...job([reported]), ...VARIABLES }), sources, dirOf, bundleRoot) as any).resources.jobs.j.tasks[0];

    test.each(["${var.dirs.nb}/nb.py", "${var.dirs.list[0]}/nb.py"])("%s, a field of a variable", (path) => {
      expect(back(notebookTask("load", "src/nb.py"), written(notebookTask("load", path))).notebook_task.notebook_path).toBe("../src/nb.py");
    });

    test("a task_key and an environment_key written with a variable", () => {
      const task = back({ ...notebookTask("load", "src/nb.py"), libraries: [{ whl: "dist/a.whl" }] }, written({ ...notebookTask("${var.name}", "../src/nb.py"), libraries: [{ whl: "../dist/a.whl" }] }));
      expect(task).toMatchObject({ notebook_task: { notebook_path: "../src/nb.py" }, libraries: [{ whl: "../dist/a.whl" }] });
      const withEnvironment = (key: string, project: string) => ({ resources: { jobs: { j: { tasks: [], environments: [{ environment_key: key, spec: { project_environment: project } }] } } } });
      const result = localizeBundleRootPaths(rootOutput({ ...withEnvironment("load", "src/pyproject.toml"), ...VARIABLES }), writtenInResources(withEnvironment("${var.name}", "../src/pyproject.toml")), dirOf, bundleRoot) as any;
      expect(result.resources.jobs.j.environments[0].spec.project_environment).toBe("../src/pyproject.toml");
    });

    test("a target that changes the inner task of a for-each loop and leaves its task_key out", () => {
      const loop = (inner: unknown) => ({ task_key: "loop", for_each_task: { task: inner } });
      const sources: SourceDocument[] = [
        ...written(loop(notebookTask("inner", "../src/nb.py"))),
        { file: path.join(bundleRoot, "targets", "dev.yml"), doc: { targets: { dev: job([loop({ notebook_task: { notebook_path: "../src/two.py" } })]) } } },
      ];
      expect(back(loop(notebookTask("inner", "src/two.py")), sources).for_each_task.task.notebook_task.notebook_path).toBe("../src/two.py");
    });

    test("near miss (missing_file): a path the variable doesn't lead to stays as the CLI gave it", () => {
      expect(back(notebookTask("load", "src/gone.py"), written(notebookTask("load", "${var.dirs.nb}/nb.py"))).notebook_task.notebook_path).toBe("src/gone.py");
      expect(back(notebookTask("load", "src/nb.py"), written(notebookTask("load", "${var.dirs.other}/nb.py"))).notebook_task.notebook_path).toBe("src/nb.py");
    });
  });

  // An undefined variable stops the CLI before it rewrites a path, so its output has them as
  // written. A job or pipeline only a target has was then counted from the bundle folder, so
  // every file of it looked missing (CLI v1.34.0, 2026-12-30).
  describe("a job or pipeline that only a target has, when the CLI stopped early (#1415)", () => {
    // The folder the inspector counts from: the bundle's own, as no file has it under `resources`.
    const noFile = () => bundleRoot;
    const targetFile = () => path.join(resourcesDir, "jobs", "load.yml");
    const only = (nb: string) => ({
      resources: {
        jobs: {
          j: {
            tasks: [
              { ...notebookTask("nb", `../../src/${nb}`), libraries: [{ whl: "../../dist/a.whl" }] },
              { task_key: "loop", for_each_task: { task: notebookTask("inner", "../../src/nb.py") } },
            ],
            environments: [{ environment_key: "d", spec: { dependencies: ["../../dist/b.whl", "six"] } }],
          },
        },
        pipelines: { p: { libraries: [{ file: { path: "../../src/pl.py" } }, { glob: { include: "../../src/g/**" } }] } },
      },
    });
    const sources = (nb: string): SourceDocument[] => [{ file: targetFile(), doc: { targets: { dev: only(nb) } } }];
    const back = (nb: string, files = sources(nb), folder: () => string = noFile) =>
      (localizeBundleRootPaths(rootOutput(only(nb)), files, folder, bundleRoot) as any).resources;

    test("counts every path from the file that writes it", () => {
      const { jobs, pipelines } = back("nb.py");
      expect(jobs.j.tasks[0]).toMatchObject({ notebook_task: { notebook_path: "./src/nb.py" }, libraries: [{ whl: "./dist/a.whl" }] });
      expect(jobs.j.tasks[1].for_each_task.task.notebook_task.notebook_path).toBe("./src/nb.py");
      expect(jobs.j.environments[0].spec.dependencies).toEqual(["./dist/b.whl", "six"]);
      expect(pipelines.p.libraries).toEqual([{ file: { path: "./src/pl.py" } }, { glob: { include: "./src/g/**" } }]);
    });

    test("near miss (missing_file): a file that isn't there still leads to where the YAML says it is", () => {
      expect(back("gone.py").jobs.j.tasks[0].notebook_task.notebook_path).toBe("./src/gone.py");
    });

    test("a job with a file of its own, and another target's paths, stay as they are", () => {
      expect(back("nb.py", [{ file: targetFile(), doc: only("nb.py") }], () => path.dirname(targetFile()))).toEqual(only("nb.py").resources);
      expect(back("nb.py", [{ file: targetFile(), doc: { targets: { prod: only("nb.py") } } }])).toEqual(only("nb.py").resources);
    });
  });

  test("leaves the output alone when it is already as written, as in the structural preview", () => {
    const reported = rootOutput(job([notebookTask("nb", "../src/nb.py")]));
    expect(localizeBundleRootPaths(reported, writtenInResources(job([notebookTask("nb", "../src/nb.py")])), dirOf, bundleRoot)).toBe(reported);
  });

  test("leaves a path alone when the two don't name the same file", () => {
    // From a sync root above the bundle, or any other base: not the bundle root.
    const reported = rootOutput(job([notebookTask("nb", "proj/src/nb.py")]));
    expect(localizeBundleRootPaths(reported, writtenInResources(job([notebookTask("nb", "../src/nb.py")])), dirOf, bundleRoot)).toBe(reported);
    const elsewhere = rootOutput(job([notebookTask("nb", "lib/nb.py")]));
    expect(localizeBundleRootPaths(elsewhere, writtenInResources(job([notebookTask("nb", "../src/nb.py")])), dirOf, bundleRoot)).toBe(elsewhere);
  });

  test("fills in variables before comparing, and skips workspace and unresolved paths", () => {
    const withVariable = { ...rootOutput(job([notebookTask("nb", "src/nb.py")])), variables: { dir: { value: "../src" } } } as unknown as ParsedBundleConfig;
    expect(notebookPathOf(localizeBundleRootPaths(withVariable, writtenInResources(job([notebookTask("nb", "${var.dir}/nb.py")])), dirOf, bundleRoot))).toBe("../src/nb.py");
    const workspace = rootOutput(job([notebookTask("nb", "/Workspace/Shared/nb")]));
    expect(localizeBundleRootPaths(workspace, writtenInResources(job([notebookTask("nb", "/Workspace/Shared/nb")])), dirOf, bundleRoot)).toBe(workspace);
    const unresolved = rootOutput(job([notebookTask("nb", "src/nb.py")]));
    expect(localizeBundleRootPaths(unresolved, writtenInResources(job([notebookTask("nb", "${workspace.file_path}/src/nb.py")])), dirOf, bundleRoot)).toBe(unresolved);
  });

  test("end to end: a notebook path without its extension keeps its hint, at the right file", async () => {
    await writeFile(path.join(resourcesDir, "job.yml"), "resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: nb\n          notebook_task:\n            notebook_path: ../src/etl\n");
    await touch("src/etl.py", "# Databricks notebook source\n");
    await writeFile(path.join(bundleRoot, "databricks.yml"), "bundle:\n  name: demo\ninclude:\n  - resources/*.yml\n");
    const reported = { ...rootOutput(job([notebookTask("nb", "src/etl")])), include: ["resources/job.yml"] } as unknown as ParsedBundleConfig;
    const graph = await extractBundleGraph(reported, bundleRoot);
    const issues = buildInspectorIssues(graph, reported, [], bundleRoot, "dev");
    expect(issues.map((issue) => [issue.kind, issue.title])).toEqual([
      ["notebook_missing_extension", 'Notebook "../src/etl" may not be found. Did you mean "../src/etl.py"?'],
    ]);
  });
});

describe("a wildcard in a pipeline's path, which the CLI replaces with the files it matches (#1516)", () => {
  const OWN = "resources:\n  pipelines:\n    p:\n      libraries:\n        - file:\n            path: ../dlt/*.sql\n        - file:\n            path: ../src/y.sql\n";
  const TARGET = "bundle:\n  name: demo\ninclude: [resources/*.yml]\ntargets:\n  dev:\n    resources:\n      pipelines:\n        p:\n          libraries:\n            - file:\n                path: ./${var.area}/[bc].sql\n            - file:\n                path: ./src/gone.sql\n";

  /** Each source as the checks see it: the file, whether it is there, and where it is written. */
  async function sources(paths: string[]) {
    for (const file of ["dlt/a.sql", "dlt/b.sql", "dlt/c.sql", "src/y.sql"]) await touch(file);
    await touch("resources/p.yml", OWN);
    await touch("databricks.yml", TARGET);
    const config = output(
      { resources: { pipelines: { p: { libraries: paths.map((file) => ({ file: { path: file } })) } } } },
      { include: ["resources/p.yml"], variables: { area: { value: "dlt" } } },
    );
    const graph = await extractBundleGraph(config, bundleRoot, { target: "dev" });
    return graph.nodes.find(({ id }) => id === "resources.pipelines.p")!.pipelineLibraries!.map(
      ({ resolvedPath, exists, sourceFile, sourceLine }) => `${resolvedPath ? path.relative(bundleRoot, resolvedPath) : "unknown"} ${exists} ${path.relative(bundleRoot, sourceFile)}:${sourceLine}`.replaceAll("\\", "/"),
    );
  }
  const FILLED = ["dlt/a.sql", "dlt/b.sql", "dlt/c.sql", "src/y.sql", "dlt/b.sql", "dlt/c.sql", "src/gone.sql"];
  const EXPECTED = [
    "dlt/a.sql true resources/p.yml:6",
    "dlt/b.sql true resources/p.yml:6",
    "dlt/c.sql true resources/p.yml:6",
    "src/y.sql true resources/p.yml:8",
    "dlt/b.sql true databricks.yml:11",
    "dlt/c.sql true databricks.yml:11",
    "src/gone.sql false databricks.yml:13",
  ];

  test("the CLI stopped at a missing file: the others are found, each on the line that writes it", async () => {
    expect(await sources(FILLED)).toEqual(EXPECTED);
  });

  test("the paths as uploaded", async () => {
    const found = await sources(FILLED.map((file) => (file === "src/gone.sql" ? file : `${FILES}/${file}`)));
    expect(found).toEqual(EXPECTED);
  });

  test("an error stopped the CLI before it filled them in: the same files and lines", async () => {
    const found = await sources(["../dlt/*.sql", "../src/y.sql", "./${var.area}/[bc].sql", "./src/gone.sql"]);
    expect(found).toEqual([...EXPECTED.slice(0, 4), "unknown false databricks.yml:11", "src/gone.sql false databricks.yml:13"]);
  });
});

describe("a path from ${workspace.file_path}, end to end (#1465)", () => {
  /** What is found for a target, from the bundle's YAML and what the CLI prints for it. */
  async function check(yaml: string, resources: unknown) {
    await writeFile(path.join(bundleRoot, "databricks.yml"), `bundle:\n  name: demo\n${yaml}`);
    const cli = output(resources);
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(cli, bundleRoot));
    const findings = buildInspectorIssues(graph, cli, [], bundleRoot, "dev").map(({ kind, severity, title }) => [kind, severity, title]);
    return { findings, notes: notCheckedIn(graph).map(({ text }) => text) };
  }
  const jobYaml = (notebook: string) => `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: t\n          notebook_task:\n            notebook_path: ${notebook}\n`;
  const pipelineYaml = (file: string) => `resources:\n  pipelines:\n    p:\n      libraries:\n        - file:\n            path: ${file}\n`;
  const pipeline = (file: string) => ({ resources: { pipelines: { p: { libraries: [{ file: { path: file } }] } } } });

  test("the file is read, so its checks run", async () => {
    await touch("src/nb.py", '# Databricks notebook source\nday = dbutils.widgets.get("day")\n');
    const { findings, notes } = await check(jobYaml("${workspace.file_path}/src/nb"), job([notebookTask("t", `${FILES}/src/nb`)]));
    expect(findings).toEqual([["widget_not_set", "warning", expect.stringContaining('"day"')]]);
    expect(notes).toEqual([]);
  });

  test("no such file: a warning, without the user's name, and no note as well", async () => {
    const { findings, notes } = await check(jobYaml("${workspace.file_path}/src/gone"), job([notebookTask("t", `${FILES}/src/gone`)]));
    expect(findings).toEqual([["missing_file", "warning", "No file in the bundle is uploaded to ${workspace.file_path}/src/gone, so the run may fail."]]);
    expect(notes).toEqual([]);
  });

  test("a pipeline source", async () => {
    await touch("src/a.sql", "CREATE OR REFRESH MATERIALIZED VIEW a AS SELECT 1 AS id\n");
    expect((await check(pipelineYaml("${workspace.file_path}/src/a.sql"), pipeline(`${FILES}/src/a.sql`))).findings).toEqual([]);
    expect((await check(pipelineYaml("${workspace.file_path}/src/gone.sql"), pipeline(`${FILES}/src/gone.sql`))).findings).toEqual([
      ["missing_pipeline_source", "warning", "No file in the bundle is uploaded to ${workspace.file_path}/src/gone.sql, so the run may fail."],
    ]);
  });

  describe("a dbt project's folder and a requirements file (#1520)", () => {
    const yaml = (folder: string, file: string) =>
      `resources:\n  jobs:\n    j:\n      tasks:\n        - task_key: t\n          dbt_task:\n            project_directory: ${folder}\n            commands: [dbt run]\n      environments:\n        - environment_key: e\n          spec:\n            environment_version: "4"\n            dependencies:\n              - dbt-databricks\n              - -r ${file}\n`;
    const resolved = (folder: string, file: string) => ({
      resources: { jobs: { j: {
        tasks: [{ task_key: "t", dbt_task: { project_directory: folder, commands: ["dbt run"] } }],
        environments: [{ environment_key: "e", spec: { environment_version: "4", dependencies: ["dbt-databricks", `-r ${file}`] } }],
      } } },
    });
    const from = (folder: string, file: string) => check(yaml(`\${workspace.file_path}/${folder}`, `\${workspace.file_path}/${file}`), resolved(`${FILES}/${folder}`, `${FILES}/${file}`));

    test("neither is there: a warning for each, without the user's name", async () => {
      const { findings, notes } = await from("gone", "src/gone.txt");
      expect(findings).toEqual([
        ["missing_file", "warning", "No folder in the bundle is uploaded to ${workspace.file_path}/gone, so the run may fail."],
        ["missing_file", "warning", "No file in the bundle is uploaded to ${workspace.file_path}/src/gone.txt, so the run may fail."],
      ]);
      expect(notes.join()).not.toContain("someone@example.com");
    });

    test("a requirements file that is the only such path: on its own line", async () => {
      await writeFile(path.join(bundleRoot, "databricks.yml"), `bundle:\n  name: demo\n${yaml("/Workspace/Shared/dbt", "${workspace.file_path}/gone.txt")}`);
      const cli = output(resolved("/Workspace/Shared/dbt", `${FILES}/gone.txt`));
      const issues = buildInspectorIssues(await extractBundleGraph(cli, bundleRoot), cli, [], bundleRoot, "dev");
      expect(issues.map(({ kind, line }) => [kind, line])).toEqual([["missing_file", 17]]);
      expect(JSON.stringify(issues)).not.toContain("someone@example.com");
    });

    test("near miss (missing_file): both are there", async () => {
      await touch("etl/dbt_project.yml", "name: etl\n");
      await touch("src/reqs.txt", "six\n");
      expect((await from("etl", "src/reqs.txt")).findings).toEqual([]);
    });

    test("near miss (missing_file): both are somewhere else in the workspace", async () => {
      const [folder, file] = ["/Workspace/Shared/dbt", "/Workspace/Shared/gone.txt"] as const;
      expect((await check(yaml(folder, file), resolved(folder, file))).findings).toEqual([]);
    });
  });

  test("near miss (missing_file): a file that the build may write", async () => {
    const yaml = `experimental:\n  scripts:\n    prebuild: make notebooks\n${jobYaml("${workspace.file_path}/src/gone")}`;
    expect((await check(yaml, { ...job([notebookTask("t", `${FILES}/src/gone`)]), experimental: { scripts: { prebuild: "make notebooks" } } })).findings).toEqual([]);
  });

  test("near miss (missing_file): another folder of the workspace", async () => {
    const { findings, notes } = await check(jobYaml("/Workspace/Shared/gone"), job([notebookTask("t", "/Workspace/Shared/gone")]));
    expect(findings).toEqual([]);
    expect(notes).toEqual(["Code outside the bundle isn't read: /Workspace/Shared/gone (task t)."]);
  });
});
