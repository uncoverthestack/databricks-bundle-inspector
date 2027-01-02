import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { buildBundleOverview } from "../../bundle/bundleOverview.js";
import { inspectorFindingsAt } from "../../bundle/inspectBundle.js";
import type { InspectorIssue } from "../../bundle/issues.js";
import { fixEdit } from "../../bundle/quickFix.js";
import { validateBundle } from "../../bundle/validateBundle.js";

/**
 * A setting a target changes is found where the target writes it, in whichever file (#777),
 * and the CLI's own "notebook <path> not found" isn't shown next to missing_file. A local fake
 * workspace answers the CLI's sign-in calls, so the real CLI resolves a real target and nothing
 * reaches a real workspace (as in pathSuggestion.integration).
 */

const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
const NOTEBOOK = "# Databricks notebook source\nprint(dbutils.widgets.get(\"day\"))\n";
const ENV = ["DATABRICKS_HOST", "DATABRICKS_TOKEN", "DATABRICKS_CONFIG_FILE", "DATABRICKS_CONFIG_PROFILE"] as const;
const savedEnv: Partial<Record<(typeof ENV)[number], string | undefined>> = {};
let root: string;
let server: Server;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "dbi-target-location-"));
  server = createServer((request, response) => {
    const url = request.url?.split("?")[0] ?? "";
    const body = url.endsWith("/scim/v2/Me")
      ? { id: "1", userName: "tester@example.com", active: true }
      : url.endsWith("/workspace/get-status")
        ? { object_type: "DIRECTORY", path: "/fake" }
        : {};
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const config = path.join(root, "empty.databrickscfg");
  writeFileSync(config, "");
  for (const name of ENV) savedEnv[name] = process.env[name];
  process.env.DATABRICKS_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.DATABRICKS_TOKEN = "fake-token";
  process.env.DATABRICKS_CONFIG_FILE = config;
  delete process.env.DATABRICKS_CONFIG_PROFILE;
});

afterAll(async () => {
  for (const name of ENV) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

async function bundle(name: string, files: Record<string, string>): Promise<string> {
  const dir = path.join(root, name);
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), text);
  }
  return dir;
}

const KINDS = new Set(["missing_file", "missing_pipeline_source", "cli_diagnostic", "unused_parameter"]);

async function checked(dir: string, target: string | undefined) {
  const result = await validateBundle(dir, target, cli);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return inspectorFindingsAt(result, dir, result.data, target);
}

async function findings(dir: string, target: string | undefined): Promise<InspectorIssue[]> {
  return (await checked(dir, target)).issues.filter((issue) => KINDS.has(issue.kind));
}

/** kind, file from the bundle folder, line, title. */
const shown = (dir: string, issues: InspectorIssue[]) =>
  issues.map((issue) => `${issue.kind} ${issue.file ? path.relative(dir, issue.file) : "-"}:${issue.line ?? "-"} ${issue.title}`);

/** The number of the line holding `text` in a file, from 1. */
const lineOf = (file: string, text: string) => readFileSync(file, "utf8").split("\n").findIndex((line) => line.includes(text)) + 1;

const JOB_FILE = [
  "resources:",
  "  jobs:",
  "    daily:",
  "      name: daily",
  "      tasks:",
  "        - task_key: other",
  "          notebook_task:",
  "            notebook_path: ../src/load.py",
  "            base_parameters:",
  "              day: monday",
  "        - task_key: load",
  "          notebook_task:",
  "            notebook_path: ../src/load.py",
  "            base_parameters:",
  "              day: monday",
  "",
].join("\n");

const databricksYml = (target: string[]) =>
  ["bundle:", "  name: target-location", "include:", "  - resources/*.yml", "targets:", "  dev:", "    default: true", "    mode: development", ...target, ""].join("\n");

const OVERRIDE = [
  "    resources:",
  "      jobs:",
  "        daily:",
  "          tasks:",
  "            - task_key: load",
  "              notebook_task:",
  "                notebook_path: ./notebooks/load.py",
  "                base_parameters:",
  "                  not_read: x",
];

describe(`a setting a target changes is found where the target writes it (#777, ${cli})`, () => {
  test("a task's path set in databricks.yml for a job in resources/: that file and line, as written there, with a fix", async () => {
    const dir = await bundle("other-file", {
      "databricks.yml": databricksYml(OVERRIDE),
      "resources/jobs.yml": JOB_FILE,
      "src/load.py": NOTEBOOK,
    });
    const file = path.join(dir, "databricks.yml");
    const issues = await findings(dir, "dev");
    expect(shown(dir, issues)).toEqual([
      `missing_file databricks.yml:${lineOf(file, "./notebooks/load.py")} File not found`,
    ]);
    const missing = issues.find((issue) => issue.kind === "missing_file")!;
    expect(missing.fix).toMatchObject({ oldText: "./notebooks/load.py", newText: "./src/load.py" });

    // The fix, written in as the Quick Fix menu does, makes the target check clean.
    const lines = readFileSync(file, "utf8").split("\n");
    const edit = fixEdit(lines[missing.line! - 1]!, missing.fix!.oldText, missing.fix!.newText, missing.column!)!;
    lines[missing.line! - 1] = lines[missing.line! - 1]!.slice(0, edit.start) + edit.text + lines[missing.line! - 1]!.slice(edit.end);
    writeFileSync(file, lines.join("\n"));
    expect(shown(dir, (await findings(dir, "dev")).filter((issue) => issue.kind === "missing_file"))).toEqual([]);
  });

  test("a task parameter only the target sets: that file and line", async () => {
    const dir = await bundle("parameter", {
      "databricks.yml": databricksYml(OVERRIDE.filter((line) => !line.includes("notebook_path"))),
      "resources/jobs.yml": JOB_FILE,
      "src/load.py": NOTEBOOK,
    });
    const file = path.join(dir, "databricks.yml");
    expect(shown(dir, await findings(dir, "dev"))).toEqual([
      `unused_parameter databricks.yml:${lineOf(file, "not_read: x")} Parameter "not_read" may not be used: the notebook doesn't read a widget with that name.`,
    ]);
  });

  test("a job and its target's change in the same file: the target's line", async () => {
    const job = JOB_FILE.replaceAll("../src/", "./src/");
    const dir = await bundle("same-file", {
      "databricks.yml": `${databricksYml(OVERRIDE)}${job}`.replace("include:\n  - resources/*.yml\n", ""),
      "src/load.py": NOTEBOOK,
    });
    const file = path.join(dir, "databricks.yml");
    expect(shown(dir, (await findings(dir, "dev")).filter((issue) => issue.kind !== "unused_parameter"))).toEqual([
      `missing_file databricks.yml:${lineOf(file, "./notebooks/load.py")} File not found`,
    ]);
  });

  test("near miss (missing_file): a task the target doesn't change keeps the job file's line", async () => {
    const dir = await bundle("not-changed", {
      "databricks.yml": databricksYml(OVERRIDE),
      "resources/jobs.yml": JOB_FILE.replace("            notebook_path: ../src/load.py\n", "            notebook_path: ../src/gone.py\n"),
      "src/load.py": NOTEBOOK,
    });
    const jobFile = path.join(dir, "resources/jobs.yml");
    const missing = shown(dir, (await findings(dir, "dev")).filter((issue) => issue.kind === "missing_file"));
    expect(missing).toContain(`missing_file resources/jobs.yml:${lineOf(jobFile, "../src/gone.py")} File not found`);
  });

  test("without a target, the same line, as its settings are merged in first (#1522)", async () => {
    const dir = await bundle("preview", {
      "databricks.yml": databricksYml(OVERRIDE),
      "resources/jobs.yml": JOB_FILE,
      "src/load.py": NOTEBOOK,
    });
    expect(shown(dir, await findings(dir, undefined))).toEqual(["missing_file databricks.yml:15 File not found"]);
  });

  test("the CLI's own \"not found\" line is dropped when missing_file names the same file, and kept otherwise", async () => {
    const dir = await bundle("cli-line", {
      "databricks.yml": databricksYml(OVERRIDE),
      "resources/jobs.yml": JOB_FILE,
      "src/load.py": NOTEBOOK,
    });
    const notFound = (issues: InspectorIssue[]) =>
      issues.filter((issue) => issue.kind === "cli_diagnostic" && / not found$/.test(issue.title)).map((issue) => issue.title);
    expect(notFound(await findings(dir, "dev"))).toEqual([]);

    // A pipeline's missing notebook: missing_pipeline_source names it.
    const pipeline = await bundle("cli-line-pipeline", {
      "databricks.yml": [
        "bundle:", "  name: target-location-pipeline", "targets:", "  dev:", "    default: true", "    mode: development",
        "resources:", "  pipelines:", "    p:", "      name: p", "      libraries:", "        - notebook:", "            path: ./src/gone.py", "",
      ].join("\n"),
    });
    const pipelineFindings = await findings(pipeline, "dev");
    expect(notFound(pipelineFindings)).toEqual([]);
    expect(pipelineFindings.map((issue) => `${issue.kind} ${issue.detail}`)).toEqual(["missing_pipeline_source ./src/gone.py"]);

    // Control: a missing requirements file is only the CLI's to report, so its line stays.
    const requirements = await bundle("cli-line-requirements", {
      "databricks.yml": [
        "bundle:", "  name: target-location-requirements", "targets:", "  dev:", "    default: true", "    mode: development",
        "resources:", "  jobs:", "    j:", "      name: j", "      tasks:", "        - task_key: t",
        "          spark_python_task:", "            python_file: ./main.py", "          libraries:", "            - requirements: ./gone_req.txt", "",
      ].join("\n"),
      "main.py": "print(1)\n",
    });
    expect(notFound(await findings(requirements, "dev"))).toEqual(["file gone_req.txt not found"]);
  });

  test("job-wide settings: schedule, a job cluster's field and job parameters, where the target writes them", async () => {
    const job = [
      "resources:", "  jobs:", "    daily:", "      name: daily",
      "      parameters:", "        - name: env", "          default: dev", "        - name: region", "          default: eu",
      "      job_clusters:", "        - job_cluster_key: main", "          new_cluster:", "            spark_version: 15.4.x-scala2.12",
      "            node_type_id: i3.xlarge", "            num_workers: 1", "            spark_conf:", "              a: b",
      "      tasks:", "        - task_key: load", "          job_cluster_key: main", "          notebook_task:", "            notebook_path: ../src/load.py", "",
    ].join("\n");
    const dir = await bundle("job-wide", {
      "databricks.yml": databricksYml([
        "    resources:", "      jobs:", "        daily:",
        "          schedule:", "            quartz_cron_expression: 0 0 1 * * ?", "            timezone_id: UTC",
        "          parameters:", "            - name: env", "              default: prod", "            - name: added", "              default: x",
        "          job_clusters:", "            - job_cluster_key: main", "              new_cluster:", "                spark_version: 16.4.x-scala2.12",
        "                custom_tags:", "                  team: data",
      ]),
      "resources/jobs.yml": job,
      "src/load.py": NOTEBOOK,
    });
    const file = path.join(dir, "databricks.yml");
    const jobFile = path.join(dir, "resources/jobs.yml");
    const { graph } = await checked(dir, "dev");
    const jobNode = graph.nodes.find((node) => node.nodeType === "job")!;
    expect(jobNode.fieldLines?.schedule).toBe(lineOf(file, "schedule:"));
    expect(jobNode.fieldFiles?.schedule).toBe(file);
    expect(jobNode.fieldLines?.["job_clusters.main.spark_version"]).toBe(lineOf(file, "16.4.x"));
    expect(jobNode.fieldFiles?.["job_clusters.main.spark_version"]).toBe(file);
    // Set only in the job's file: its own line, no other file.
    expect(jobNode.fieldLines?.["job_clusters.main.node_type_id"]).toBe(lineOf(jobFile, "node_type_id"));
    expect(jobNode.fieldFiles?.["job_clusters.main.node_type_id"]).toBeUndefined();

    // The overview's "Also set" links: the target's field opens its file, the job's its own.
    const cluster = buildBundleOverview(graph).groups.flatMap((group) => group.items).find((item) => item.source === "job_cluster" && item.label === "main")!;
    expect(cluster.settings?.alsoSet.map((field) => `${field.field} ${path.relative(dir, field.file ?? cluster.settings!.file!)}:${field.line}`)).toEqual([
      `custom_tags databricks.yml:${lineOf(file, "custom_tags:")}`,
      `spark_conf ${path.join("resources", "jobs.yml")}:${lineOf(jobFile, "spark_conf:")}`,
    ]);

    const parameters = graph.nodes.find((node) => node.nodeType === "task")!.taskData!.jobParameterReferences;
    const at = (name: string) => {
      const parameter = parameters.find((candidate) => candidate.name === name)!;
      return `${path.relative(dir, parameter.sourceFile ?? jobFile)}:${parameter.sourceLine}`;
    };
    // env: both set it, merged by name; the target's value wins, so its line.
    expect(at("env")).toBe(`databricks.yml:${lineOf(file, "- name: env")}`);
    expect(at("added")).toBe(`databricks.yml:${lineOf(file, "- name: added")}`);
    expect(at("region")).toBe(`${path.join("resources", "jobs.yml")}:${lineOf(jobFile, "- name: region")}`);
  });

  test("a pipeline source the target adds: after the pipeline's own, at the target's line", async () => {
    const dir = await bundle("pipeline", {
      "databricks.yml": databricksYml([
        "    resources:", "      pipelines:", "        p:", "          libraries:", "            - notebook:", "                path: ./src/added.py",
      ]),
      "resources/pipeline.yml": [
        "resources:", "  pipelines:", "    p:", "      name: p", "      libraries:",
        "        - notebook:", "            path: ../src/load.py", "        - notebook:", "            path: ../src/gone.py", "",
      ].join("\n"),
      "src/load.py": NOTEBOOK,
    });
    const file = path.join(dir, "databricks.yml");
    const pipelineFile = path.join(dir, "resources/pipeline.yml");
    const { graph } = await checked(dir, "dev");
    const libraries = graph.nodes.find((node) => node.resourceGroup === "pipelines")!.pipelineLibraries!;
    expect(libraries.map((library) => `${library.path} ${path.relative(dir, library.sourceFile)}:${library.sourceLine}`)).toEqual([
      `../src/load.py ${path.join("resources", "pipeline.yml")}:${lineOf(pipelineFile, "../src/load.py")}`,
      `../src/gone.py ${path.join("resources", "pipeline.yml")}:${lineOf(pipelineFile, "../src/gone.py")}`,
      `./src/added.py databricks.yml:${lineOf(file, "./src/added.py")}`,
    ]);
  });

  test("near miss (missing_pipeline_source): every source exists, so a target's source isn't matched to the pipeline's own", async () => {
    // The CLI uploads them, so each path is read back from the uploaded one. A target's first
    // source must not be taken for the pipeline's first (both were "libraries[0]").
    const dir = await bundle("pipeline-present", {
      "databricks.yml": databricksYml([
        "    resources:", "      pipelines:", "        p:", "          libraries:", "            - notebook:", "                path: ./src/added.py",
      ]),
      "resources/pipeline.yml": [
        "resources:", "  pipelines:", "    p:", "      name: p", "      libraries:", "        - notebook:", "            path: ../src/load.py", "",
      ].join("\n"),
      "src/load.py": NOTEBOOK,
      "src/added.py": NOTEBOOK,
    });
    const { graph, issues } = await checked(dir, "dev");
    const libraries = graph.nodes.find((node) => node.resourceGroup === "pipelines")!.pipelineLibraries!;
    expect(libraries.map((library) => `${library.path} ${library.exists} ${path.relative(dir, library.sourceFile)}`)).toEqual([
      `../src/load.py true ${path.join("resources", "pipeline.yml")}`,
      "./src/added.py true databricks.yml",
    ]);
    expect(issues.filter((issue) => KINDS.has(issue.kind))).toEqual([]);
  });

  test("near miss (missing_pipeline_source): another source is missing, and the target's own source, which exists, isn't reported", async () => {
    // The CLI stops on the missing one and gives every path from the bundle root. The target's
    // path was then read from the pipeline file's folder, and reported missing (main, CLI 1.30).
    const dir = await bundle("pipeline-one-missing", {
      "databricks.yml": databricksYml([
        "    resources:", "      pipelines:", "        p:", "          libraries:", "            - notebook:", "                path: ./src/added.py",
      ]),
      "resources/pipeline.yml": [
        "resources:", "  pipelines:", "    p:", "      name: p", "      libraries:", "        - notebook:", "            path: ../src/gone.py", "",
      ].join("\n"),
      "src/added.py": NOTEBOOK,
    });
    const pipelineFile = path.join(dir, "resources/pipeline.yml");
    expect(shown(dir, await findings(dir, "dev"))).toEqual([
      `missing_pipeline_source ${path.join("resources", "pipeline.yml")}:${lineOf(pipelineFile, "../src/gone.py")} Pipeline source file not found`,
    ]);
  });
});
