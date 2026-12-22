import { afterEach, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";

// Live on CLI v1.32.0, 2026-12-22: src/test/liveRules/probes/pip_requirements_not_found (#937).
const FIXTURE = path.resolve("src/test/fixtures/pip-requirements");
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const source = (...cells: string[]) => `# Databricks notebook source\n${cells.join("\n\n# COMMAND ----------\n\n")}\n`;
const pip = (rest: string) => `# MAGIC %pip install ${rest}`;

async function findings(notebook: string, files: Record<string, string> = {}, name = "nb.py", settings: Partial<ParsedBundleConfig> = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "dbi-pip-")));
  folders.push(root);
  for (const [file, text] of Object.entries({ "databricks.yml": readFileSync(path.join(FIXTURE, "databricks.yml"), "utf8"), [`src/${name}`]: notebook, ...files })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const config = { ...JSON.parse(readFileSync(path.join(FIXTURE, "validated-bundle.json"), "utf8")), ...settings } as ParsedBundleConfig;
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, root));
  return buildInspectorIssues(graph, config, [], root)
    .filter((issue) => issue.id.startsWith("pip-requirements:"))
    .map((issue) => `${issue.kind} @${issue.line}: ${issue.title}`);
}
const missing = (written: string, line = 2) =>
  `pip_requirements_not_found @${line}: Requirements file "${written}" may not exist, so %pip install may fail.`;

describe("%pip install -r files (#937)", () => {
  test.each([
    ["-r ./requirements.txt", "./requirements.txt"],
    ["-r requirements.txt", "requirements.txt"],
    ["--quiet --requirement ../requirements.txt", "../requirements.txt"],
    ["--requirement=./requirements.txt", "./requirements.txt"],
    ['-r "./my reqs.txt"', "./my reqs.txt"],
  ])("a missing file is an error: %s", async (line, written) => {
    expect(await findings(source(pip(line)))).toEqual([missing(written)]);
  });

  test("a bare name is read from the notebook's folder, not the bundle's", async () => {
    expect(await findings(source(pip("-r requirements.txt")), { "requirements.txt": "six\n" })).toEqual([missing("requirements.txt")]);
  });

  test("letter case counts, on any computer", async () => {
    expect(await findings(source(pip("-r ./Requirements.txt")), { "src/requirements.txt": "six\n" })).toEqual([missing("./Requirements.txt")]);
  });

  test("a second %pip line in the cell, and CRLF line ends", async () => {
    const text = source(`${pip("six")}\n${pip("-r ./gone.txt")}`).replace(/\n/g, "\r\n");
    expect(await findings(text)).toEqual([missing("./gone.txt", 3)]);
  });

  test("a Jupyter notebook, at its line in the JSON", async () => {
    const notebook = JSON.stringify({ cells: [{ cell_type: "code", source: ["%pip install -r ./gone.txt"] }], metadata: { language_info: { name: "python" } }, nbformat: 4, nbformat_minor: 5 }, null, 1);
    const line = notebook.split("\n").findIndex((text) => text.includes("%pip")) + 1;
    expect(await findings(notebook, {}, "nb.ipynb")).toEqual([missing("./gone.txt", line)]);
  });

  test("a file deploy doesn't upload is a warning naming the rule", async () => {
    expect(await findings(source(pip("-r ./requirements.txt")), { "src/requirements.txt": "six\n", ".gitignore": "requirements.txt\n" })).toEqual([
      'excluded_from_sync @2: Add "src/requirements.txt" to sync.include: .gitignore stops it from being deployed, so it may be missing at run time.',
    ]);
  });

  test("a loaded notebook that doesn't touch the file changes nothing, also when it installs it", async () => {
    const files = { "src/setup.py": source("x = 1", pip("-r ./gone.txt")) };
    expect(await findings(source("# MAGIC %run ./setup", pip("-r ./gone.txt")), files)).toEqual([missing("./gone.txt", 6)]);
  });

  test.each([
    ["a prebuild hook", { experimental: { scripts: { prebuild: "uv export -o src/requirements.txt" } } }],
    ["an artifact with a build", { artifacts: { reqs: { build: "uv export -o src/requirements.txt" } } }],
  ])("near miss (pip_requirements_not_found): a file %s may create is not reported", async (_case, settings) => {
    expect(await findings(source(pip("-r ./requirements.txt")), {}, "nb.py", settings as Partial<ParsedBundleConfig>)).toEqual([]);
  });

  test("a build that writes elsewhere doesn't hide a missing file", async () => {
    const settings = { artifacts: { pkg: { type: "whl", build: "uv build --wheel" } } } as Partial<ParsedBundleConfig>;
    expect(await findings(source(pip("-r ./requirements.txt")), {}, "nb.py", settings)).toEqual([missing("./requirements.txt")]);
  });

  test.each([
    ["the file next to the notebook", source(pip("-r ./requirements.txt")), { "src/requirements.txt": "" }],
    ["a bare name next to the notebook", source(pip("-r requirements.txt")), { "src/requirements.txt": "" }],
    ["a file one folder up", source(pip("-r ../requirements.txt")), { "requirements.txt": "" }],
    ["an absolute path", source(pip("-r /Workspace/Shared/requirements.txt")), {}],
    ["a URL", source(pip("-r https://example.com/requirements.txt")), {}],
    ["a variable", source(pip("-r $reqs")), {}],
    ["a path out of the bundle folder", source(pip("-r ../../requirements.txt")), {}],
    ["a file the notebook writes first", source('open("made.txt", "w").write("six")', pip("-r ./made.txt")), {}],
    ["code that changes folder", source('import os\nos.chdir("..")', pip("-r ./gone.txt")), {}],
    ["a file a loaded notebook writes", source("# MAGIC %run ./setup", pip("-r ./made.txt")), { "src/setup.py": source('open("made.txt", "w").write("six")') }],
    ["a file written two notebooks down", source("# MAGIC %run ./a", pip("-r ./made.txt")), { "src/a.py": source("# MAGIC %run ./b"), "src/b.py": source('open("made.txt", "w").write("six")') }],
    ["a loaded notebook that changes folder", source("# MAGIC %run ./setup", pip("-r ./gone.txt")), { "src/setup.py": source('import os\nos.chdir("..")') }],
    ["a loaded notebook in the workspace", source("# MAGIC %run /Shared/setup", pip("-r ./gone.txt")), {}],
    ["a file pip-compile writes without naming it", source("# MAGIC %sh pip-compile requirements.in", pip("-r ./requirements.txt")), { "src/requirements.in": "six" }],
    ["a comment", source(`${pip("six # -r ./gone.txt")}`), {}],
    ["markdown", source("# MAGIC %md\n# MAGIC %pip install -r ./gone.txt"), {}],
    ["another pip command", source("# MAGIC %pip uninstall -r ./gone.txt"), {}],
    ["a package whose name has -r", source(pip("my-r gone")), {}],
  ] as [string, string, Record<string, string>][])("near miss (pip_requirements_not_found): %s is not reported", async (_case, notebook, files) => {
    expect(await findings(notebook, files)).toEqual([]);
  });
});
