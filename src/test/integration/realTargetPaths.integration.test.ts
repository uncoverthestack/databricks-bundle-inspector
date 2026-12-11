import { afterAll, describe, expect, test } from "@jest/globals";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enrichGraphWithFileContent } from "../../bundle/graph/enrichGraph.js";
import { extractBundleGraph } from "../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../bundle/issues.js";
import { validateBundle } from "../../bundle/validateBundle.js";

const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
/** A ~/.databrickscfg profile: a real target only rewrites paths when the CLI can log in. */
const profile = process.env.INSPECTOR_TEST_PROFILE?.trim() || undefined;
const created: string[] = [];

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * With a login, a fully resolved real target gives workspace paths (`/Workspace/.../files/src/load`),
 * which the inspector can't read. It maps them back to the local files, so its checks still run.
 */
describe(`a real target's workspace paths are read as local files (${cli})`, () => {
  (profile ? test : test.skip)("the notebook is found and its widget is checked", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-real-paths-"));
    created.push(dir);
    await mkdir(path.join(dir, "src"));
    await mkdir(path.join(dir, "resources"));
    await writeFile(
      path.join(dir, "src", "load.py"),
      '# Databricks notebook source\nrun_date = dbutils.widgets.get("run_date")\n',
    );
    await writeFile(
      path.join(dir, "databricks.yml"),
      "bundle:\n  name: real-paths\ninclude:\n  - resources/*.yml\ntargets:\n  dev:\n    default: true\n",
    );
    await writeFile(
      path.join(dir, "resources", "job.yml"),
      [
        "resources:",
        "  jobs:",
        "    nightly:",
        "      tasks:",
        "        - task_key: load",
        "          notebook_task:",
        "            notebook_path: ../src/load.py",
        "",
      ].join("\n"),
    );

    const result = await validateBundle(dir, "dev", cli, profile);
    if (!result.ok) throw new Error(result.error.details ?? result.error.error);
    const cliPath = (result.data.resources?.jobs?.nightly?.tasks?.[0] as any)?.notebook_task?.notebook_path;
    // If this fails, the CLI stopped rewriting paths and the rest proves nothing.
    expect(cliPath).toMatch(/^\/Workspace\/.*\/files\/src\/load$/);

    const graph = await enrichGraphWithFileContent(await extractBundleGraph(result.data, dir));
    const task = graph.nodes.find((node) => node.nodeType === "task");
    expect(task?.taskData?.fileReferences[0]).toMatchObject({ path: "../src/load.py", exists: true });
    const issues = buildInspectorIssues(graph, result.data, result.issues ?? [], dir, "dev");
    expect(issues.map((issue) => issue.kind)).toContain("widget_not_set");
  });

  /** Writes a bundle under `parent/proj` and returns the graph path of its only task, resolved. */
  async function mappedNotebook(databricksYml: string, files: Record<string, string>): Promise<string | undefined> {
    const parent = await mkdtemp(path.join(os.tmpdir(), "dbi-real-paths-"));
    created.push(parent);
    const dir = path.join(parent, "proj");
    for (const [relative, content] of Object.entries({ ...files, "databricks.yml": databricksYml })) {
      await mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
      await writeFile(path.join(dir, relative), content);
    }
    const result = await validateBundle(dir, "dev", cli, profile);
    if (!result.ok) throw new Error(result.error.details ?? result.error.error);
    const graph = await extractBundleGraph(result.data, dir);
    const ref = graph.nodes.find((node) => node.nodeType === "task")?.taskData?.fileReferences[0];
    return ref?.exists && ref.resolvedPath ? path.relative(dir, ref.resolvedPath) : undefined;
  }
  const NOTEBOOK = "# Databricks notebook source\nprint(1)\n";

  (profile ? test : test.skip)("files uploaded from the parent folder, with a folder named like the bundle inside it", async () => {
    // sync.paths [".."] makes the CLI upload the parent, so the path comes back as ./files/proj/src/nb.
    // proj/proj/src/nb.py exists too, and must not be taken for it.
    const yml = "bundle: {name: shadow}\nsync: {paths: [\"..\"]}\ntargets:\n  dev: {default: true}\nresources:\n  jobs:\n    j:\n      tasks:\n        - task_key: t\n          notebook_task: {notebook_path: ./src/nb.py}\n";
    expect(await mappedNotebook(yml, { "src/nb.py": NOTEBOOK, "proj/src/nb.py": NOTEBOOK })).toBe(path.join("src", "nb.py"));
  });

  (profile ? test : test.skip)("a path built from a variable", async () => {
    const yml = "bundle: {name: varpath}\nvariables:\n  nb_dir: {default: ./src}\ntargets:\n  dev:\n    default: true\n    variables: {nb_dir: ./other}\nresources:\n  jobs:\n    j:\n      tasks:\n        - task_key: t\n          notebook_task: {notebook_path: \"${var.nb_dir}/nb.py\"}\n";
    expect(await mappedNotebook(yml, { "src/nb.py": NOTEBOOK, "other/nb.py": NOTEBOOK })).toBe(path.join("other", "nb.py"));
  });

  /**
   * #187: when one path fails the CLI's check, it stops and leaves every path relative to
   * the bundle root. Each must still be read from the folder it is written in.
   */
  (profile ? test : test.skip)("a path that fails the CLI's check is still diagnosed from its own folder", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-root-paths-"));
    created.push(dir);
    await mkdir(path.join(dir, "src"));
    await mkdir(path.join(dir, "resources"));
    await writeFile(path.join(dir, "src", "etl.py"), "# Databricks notebook source\nprint(1)\n");
    await writeFile(path.join(dir, "src", "job.py"), "print(1)\n");
    await writeFile(
      path.join(dir, "databricks.yml"),
      "bundle:\n  name: root-paths\ninclude:\n  - resources/*.yml\ntargets:\n  dev:\n    default: true\n",
    );
    await writeFile(
      path.join(dir, "resources", "job.yml"),
      [
        "resources:",
        "  jobs:",
        "    nightly:",
        "      tasks:",
        "        - task_key: no_extension",
        "          notebook_task:",
        "            notebook_path: ../src/etl",
        "        - task_key: missing",
        "          notebook_task:",
        "            notebook_path: ../src/nope.py",
        "        - task_key: fine",
        "          spark_python_task:",
        "            python_file: ../src/job.py",
        "",
      ].join("\n"),
    );

    const result = await validateBundle(dir, "dev", cli, profile);
    if (!result.ok) throw new Error(result.error.details ?? result.error.error);
    const reported = Object.fromEntries(
      (result.data.resources?.jobs?.nightly?.tasks ?? []).map((task: any) => [
        task.task_key,
        task.notebook_task?.notebook_path ?? task.spark_python_task?.python_file,
      ]),
    );
    // If this fails, the CLI stopped leaving paths relative to the bundle root and the rest proves less.
    expect(reported).toEqual({ no_extension: "src/etl", missing: "src/nope.py", fine: "src/job.py" });

    const graph = await enrichGraphWithFileContent(await extractBundleGraph(result.data, dir));
    const resolved = graph.nodes
      .filter((node) => node.nodeType === "task")
      .map((node) => path.relative(dir, node.taskData!.fileReferences[0]!.resolvedPath!));
    expect(resolved.sort()).toEqual(["src/etl", "src/job.py", "src/nope.py"]);
    const issues = buildInspectorIssues(graph, result.data, result.issues ?? [], dir, "dev")
      .filter((issue) => issue.kind !== "cli_diagnostic")
      .map((issue) => `${issue.taskName}: ${issue.kind}`)
      .sort();
    expect(issues).toEqual(["missing: missing_file", "no_extension: notebook_missing_extension"]);
  });

  /**
   * #518: a library file comes from the bundle root even when nothing fails. Read from the
   * folder it is written in, a right path is found and one written from the bundle root is not.
   */
  (profile ? test : test.skip)("task libraries are read from the folder they are written in", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-root-libraries-"));
    created.push(dir);
    await mkdir(path.join(dir, "src"));
    await mkdir(path.join(dir, "dist"));
    await mkdir(path.join(dir, "resources"));
    await writeFile(path.join(dir, "src", "nb.py"), "# Databricks notebook source\nprint(1)\n");
    await writeFile(path.join(dir, "dist", "a-0.1-py3-none-any.whl"), "x");
    await writeFile(path.join(dir, "dist", "b-0.1-py3-none-any.whl"), "x");
    await writeFile(
      path.join(dir, "databricks.yml"),
      "bundle:\n  name: root-libraries\ninclude:\n  - resources/*.yml\ntargets:\n  dev:\n    default: true\n",
    );
    await writeFile(
      path.join(dir, "resources", "job.yml"),
      [
        "resources:",
        "  jobs:",
        "    nightly:",
        "      tasks:",
        "        - task_key: right",
        "          notebook_task:",
        "            notebook_path: ../src/nb.py",
        "          libraries:",
        "            - whl: ../dist/a-0.1-py3-none-any.whl",
        "        - task_key: from_root",
        "          notebook_task:",
        "            notebook_path: ../src/nb.py",
        "          libraries:",
        "            - whl: dist/b-0.1-py3-none-any.whl",
        "",
      ].join("\n"),
    );

    const result = await validateBundle(dir, "dev", cli, profile);
    if (!result.ok) throw new Error(result.error.details ?? result.error.error);
    const reported = Object.fromEntries(
      (result.data.resources?.jobs?.nightly?.tasks ?? []).map((task: any) => [task.task_key, task.libraries?.[0]?.whl]),
    );
    // If this fails, the CLI stopped giving library files from the bundle root and the rest proves less.
    expect(reported).toEqual({ right: "dist/a-0.1-py3-none-any.whl", from_root: "resources/dist/b-0.1-py3-none-any.whl" });

    const graph = await enrichGraphWithFileContent(await extractBundleGraph(result.data, dir));
    const found = Object.fromEntries(
      graph.nodes
        .filter((node) => node.nodeType === "task")
        .map((node) => [node.taskData!.taskKey, node.taskData!.libraryReferences[0]?.exists]),
    );
    expect(found).toEqual({ right: true, from_root: false });
    const issues = buildInspectorIssues(graph, result.data, result.issues ?? [], dir, "dev")
      // A serverless workspace also reports task libraries as refused (serverless_task_libraries);
      // this test is about where the files are read from.
      .filter((issue) => issue.kind !== "cli_diagnostic" && issue.kind !== "serverless_task_libraries")
      .map((issue) => `${issue.taskName}: ${issue.kind}`);
    expect(issues).toEqual(["from_root: missing_library"]);
  });

  /**
   * #520: validate doesn't check globs and leaves one with a missing folder as a workspace
   * path; the pipeline then fails at run with LIBRARY_FILE_NOT_FOUND. It must still be checked.
   */
  (profile ? test : test.skip)("a pipeline glob whose folder doesn't exist is still checked", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "dbi-root-glob-"));
    created.push(dir);
    await mkdir(path.join(dir, "src", "dlt"), { recursive: true });
    await mkdir(path.join(dir, "resources"));
    await writeFile(path.join(dir, "src", "dlt", "t.sql"), "select 1\n");
    await writeFile(
      path.join(dir, "databricks.yml"),
      "bundle:\n  name: root-glob\ninclude:\n  - resources/*.yml\ntargets:\n  dev:\n    default: true\n",
    );
    await writeFile(
      path.join(dir, "resources", "pipeline.yml"),
      [
        "resources:",
        "  pipelines:",
        "    p:",
        "      serverless: true",
        "      libraries:",
        "        - glob:",
        "            include: ../src/dlt/**",
        "        - glob:",
        "            include: src/dlt/**",
        "",
      ].join("\n"),
    );

    const result = await validateBundle(dir, "dev", cli, profile);
    if (!result.ok) throw new Error(result.error.details ?? result.error.error);
    const reported = (result.data.resources?.pipelines?.p as any)?.libraries?.map((library: any) => library.glob.include);
    // If this fails, the CLI stopped giving globs as workspace paths and the rest proves less.
    expect(reported).toEqual([expect.stringMatching(/\/files\/src\/dlt\/\*\*$/), expect.stringMatching(/\/files\/resources\/src\/dlt\/\*\*$/)]);

    const graph = await enrichGraphWithFileContent(await extractBundleGraph(result.data, dir));
    const issues = buildInspectorIssues(graph, result.data, result.issues ?? [], dir, "dev")
      .filter((issue) => issue.kind !== "cli_diagnostic")
      .map((issue) => `${issue.kind}: ${issue.detail}`);
    expect(issues).toEqual(["missing_pipeline_source: ./src/dlt/**"]);
  });
});
