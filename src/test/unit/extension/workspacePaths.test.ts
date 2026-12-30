import { describe, test, expect, beforeEach, afterEach } from "@jest/globals";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { localizeBundleRootPaths, localizeWorkspacePaths, type SourceDocument } from "../../../bundle/workspacePaths.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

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

    const out = localizeWorkspacePaths(output(cli, { workspace: { file_path: FILES } }), writtenInResources(written), dirOf);

    expect((out as any).resources).toEqual(written.resources);
  });

  // #520: validate doesn't check globs, and the pipeline fails at run with LIBRARY_FILE_NOT_FOUND
  // (live, CLI 1.27.0). Mapped back, the pipeline check finds the folder has no files.
  test("a pipeline glob whose folder doesn't exist is mapped back too", () => {
    const pipeline = (include: string) => ({ resources: { pipelines: { p: { libraries: [{ glob: { include } }] } } } });
    const out = localizeWorkspacePaths(output(pipeline(`${FILES}/resources/src/dlt/**`)), writtenInResources(pipeline("src/dlt/**")), dirOf) as any;
    expect(out.resources.pipelines.p.libraries[0].glob.include).toBe("./src/dlt/**");
  });

  test("a pipeline's root_path is mapped back, and one that isn't uploaded is left alone (#1125)", async () => {
    await touch("etl/utilities/settings.py");
    const pipelines = (root: string, include: string) => ({ resources: { pipelines: { p: { root_path: root, libraries: [{ glob: { include } }] } } } });
    const rootOf = (root: string) => (localizeWorkspacePaths(
      output(pipelines(root, `${FILES}/etl/transformations/**`)),
      writtenInResources(pipelines("../etl", "../etl/transformations/**")),
      dirOf,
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
    const out = localizeWorkspacePaths(output(job([notebookTask("t", `${FILES}/src/nb`)])), sources, () => bundleRoot);
    expect(notebookPathOf(out)).toBe("./src/nb.py");
  });

  test("leaves other values alone, such as a parameter that names a workspace file", () => {
    const cli = job([{ ...notebookTask("t", `${FILES}/src/nb`), notebook_task: { notebook_path: `${FILES}/src/nb`, base_parameters: { conf: `${FILES}/conf.yml` } } }]);
    const out = localizeWorkspacePaths(output(cli), writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf) as any;
    expect(out.resources.jobs.j.tasks[0].notebook_task.base_parameters.conf).toBe(`${FILES}/conf.yml`);
  });

  test("leaves the structural preview and partial runs alone (no rewritten paths)", () => {
    const preview = output(job([notebookTask("t", "../src/nb.py")]));
    expect(localizeWorkspacePaths(preview, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf)).toBe(preview);
    const templated = output(job([notebookTask("t", "../src/nb.py")]), { workspace: { file_path: "${workspace.root_path}/files" } });
    expect(localizeWorkspacePaths(templated, [], dirOf)).toBe(templated);
  });

  test("does not change the CLI output it was given", () => {
    const cli = output(job([notebookTask("t", `${FILES}/src/nb`)]));
    const before = JSON.stringify(cli);
    localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf);
    expect(JSON.stringify(cli)).toBe(before);
  });
});

describe("localizeWorkspacePaths: where the files were uploaded from", () => {
  test("a parent folder (sync.paths outside the bundle)", () => {
    const out = localizeWorkspacePaths(
      output(job([notebookTask("t", `${FILES}/proj/src/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/nb.py")])),
      dirOf,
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
    );
    expect(path.resolve(resourcesDir, notebookPathOf(out))).toBe(path.join(bundleRoot, "src", "nb.py"));
  });

  test("anchors that disagree on the upload folder map nothing", async () => {
    await touch("x/b.py", "# Databricks notebook source\n");
    const cli = output(job([notebookTask("a", `${FILES}/src/nb`), notebookTask("b", `${FILES}/proj/x/b`)]));
    const written = writtenInResources(job([notebookTask("a", "../src/nb.py"), notebookTask("b", "../x/b.py")]));
    expect(localizeWorkspacePaths(cli, written, dirOf)).toBe(cli);
  });

  test("no anchor (every path is a workspace substitution) maps nothing", () => {
    const cli = output(job([notebookTask("t", `${FILES}/src/nb.py`)]));
    const written = writtenInResources(job([notebookTask("t", "${workspace.file_path}/src/nb.py")]));
    expect(localizeWorkspacePaths(cli, written, dirOf)).toBe(cli);
  });

  test("one literal path anchors the others, including a workspace substitution", async () => {
    await touch("src/b.py", "# Databricks notebook source\n");
    const cli = output(job([notebookTask("a", `${FILES}/src/nb`), notebookTask("b", `${FILES}/src/b.py`)]));
    const written = writtenInResources(job([notebookTask("a", "../src/nb.py"), notebookTask("b", "${workspace.file_path}/src/b.py")]));
    const out = localizeWorkspacePaths(cli, written, dirOf);
    expect([notebookPathOf(out, 0), notebookPathOf(out, 1)]).toEqual(["../src/nb.py", "../src/b.py"]);
  });
});

describe("localizeWorkspacePaths: how a path was written", () => {
  test("a variable, filled in from the CLI's final value", () => {
    const cli = output(job([notebookTask("t", `${FILES}/src/nb`)]), { variables: { nb_dir: { value: "../src" } } });
    const out = localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "${var.nb_dir}/nb.py")])), dirOf);
    expect(notebookPathOf(out)).toBe("../src/nb.py");
  });

  test("${bundle.target}, filled in from the CLI output", async () => {
    await touch("src/dev/nb.py", "# Databricks notebook source\n");
    const out = localizeWorkspacePaths(
      output(job([notebookTask("t", `${FILES}/src/dev/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/${bundle.target}/nb.py")])),
      dirOf,
    );
    expect(notebookPathOf(out)).toBe("../src/dev/nb.py");
  });

  test("a path the selected target overrides uses the target's value", async () => {
    await touch("src/b.py", "# Databricks notebook source\n");
    const sources: SourceDocument[] = [
      { file: path.join(bundleRoot, "databricks.yml"), doc: { ...job([notebookTask("t", "./src/nb.py")]), targets: { dev: job([notebookTask("t", "./src/b.py")]) } } },
    ];
    const out = localizeWorkspacePaths(output(job([notebookTask("t", `${FILES}/src/b`)])), sources, () => bundleRoot);
    expect(notebookPathOf(out)).toBe("./src/b.py");
  });

  test("the written notebook decides when nb.py and nb.sql both exist", async () => {
    await touch("src/nb.sql", "-- Databricks notebook source\n");
    const out = localizeWorkspacePaths(
      output(job([notebookTask("t", `${FILES}/src/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/nb.sql")])),
      dirOf,
    );
    expect(notebookPathOf(out)).toBe("../src/nb.sql");
  });

  test("without its own anchor, an ambiguous notebook stays as the CLI gave it; the others are mapped", async () => {
    await touch("src/other.py", "# Databricks notebook source\n");
    await touch("src/other.sql", "-- Databricks notebook source\n");
    const cli = output(job([notebookTask("a", `${FILES}/src/nb`), notebookTask("b", `${FILES}/src/other`)]));
    const written = writtenInResources(job([notebookTask("a", "../src/nb.py"), notebookTask("b", "${workspace.file_path}/src/other")]));
    const out = localizeWorkspacePaths(cli, written, dirOf);
    expect([notebookPathOf(out, 0), notebookPathOf(out, 1)]).toEqual(["../src/nb.py", `${FILES}/src/other`]);
  });

  test("a dbt project written as the upload folder itself", async () => {
    await touch("dbt_project.yml");
    const dbt = (dir: string) => job([{ task_key: "dbt", dbt_task: { project_directory: dir } }]);
    const sources = [{ file: path.join(bundleRoot, "databricks.yml"), doc: dbt(".") }];
    const out = localizeWorkspacePaths(output(dbt(FILES)), sources, () => bundleRoot) as any;
    expect(out.resources.jobs.j.tasks[0].dbt_task.project_directory).toBe(".");
  });
});

describe("localizeWorkspacePaths: immutable sync mode (#344)", () => {
  const immutable = (resources: unknown) => output(resources, { workspace: { file_path: SNAPSHOT_FILES } });

  test.each(["${workspace.snapshot_path}/files", "${workspace.snapshot_path}/src/files"])("legacy resource prefix %s with an unchanged workspace.file_path", (prefix) => {
    const cli = output(job([notebookTask("t", `${prefix}/src/nb`)]), { experimental: { immutable_folder: true } });
    const out = localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf);
    expect(notebookPathOf(out)).toBe("../src/nb.py");
  });

  test("a parent folder (sync.paths outside the bundle)", () => {
    const out = localizeWorkspacePaths(
      immutable(job([notebookTask("t", `${SNAPSHOT_FILES}/proj/src/nb`)])),
      writtenInResources(job([notebookTask("t", "../src/nb.py")])),
      dirOf,
    );
    expect(notebookPathOf(out)).toBe("../src/nb.py");
  });

  test("only that exact reference: the snapshot's artifacts folder or another reference maps nothing", () => {
    for (const filePath of [
      "${resources.internal_immutable_snapshots.immutable.full_path}/artifacts",
      "${resources.internal_immutable_snapshots.other.full_path}/files",
    ]) {
      const cli = output(job([notebookTask("t", `${filePath}/src/nb`)]), { workspace: { file_path: filePath } });
      expect(localizeWorkspacePaths(cli, writtenInResources(job([notebookTask("t", "../src/nb.py")])), dirOf)).toBe(cli);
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
      // Not written anywhere for this task: left as the CLI gave it.
      { whl: "other/c.whl" },
      { pypi: { package: "x" } },
    ]);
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
