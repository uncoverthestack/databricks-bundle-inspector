import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { drawChanges } from "../../../bundle/diff/drawChanges.js";
import { versionToDraw } from "../../../bundle/diff/drawnVersion.js";
import { withHiddenValues } from "../../../bundle/diff/hiddenValues.js";
import { VariableFiller, type BundleVersion } from "../../../bundle/diff/resolvedResources.js";
import { SecretNames, secretTexts } from "../../../bundle/diff/secretNames.js";
import { WrittenBundle } from "../../../bundle/diff/writtenBundle.js";
import { extractBundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { signedOutConfig } from "../../signedOutCli.js";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "bundle-inspector-drawn-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

function version(files: Record<string, string>, include?: string[]) {
  const written = new WrittenBundle("new", Object.entries(files).map(([file, text]) => ({ file, text })), (text, target) => String(new VariableFiller(config, target).text(text)));
  const config = withHiddenValues(signedOutConfig(Object.values(files), include), written);
  return { config, written };
}

const draw = (bundle: BundleVersion, target: string | undefined) => versionToDraw(bundle, target, new SecretNames(secretTexts({ old: bundle, new: bundle })));

describe("a version as the graph reads it", () => {
  const FILES = {
    "databricks.yml": `include: [resources/*.yml]
variables: { retries: { default: 1 }, notebook: { default: load } }
resources: { jobs: { top: { tasks: [{ task_key: t, spark_python_task: { python_file: src/top.py } }] } } }
targets:
  dev: {}
  prod:
    variables: { retries: 5, notebook: live }
    resources:
      jobs:
        nightly:
          tasks:
            - { task_key: load, max_retries: "\${var.retries}" }
            - { task_key: archive, spark_python_task: { python_file: ./src/archive.py } }
        only_prod: { tasks: [{ task_key: t, spark_python_task: { python_file: src/only.py } }] }
`,
    "resources/jobs.yml": `resources: { jobs: { nightly: { tasks: [{ task_key: load, notebook_task: { notebook_path: "../src/\${var.notebook}.py" } }] } } }\n`,
  };

  test("each target has its own values, and every path is found from the file the resource is in", async () => {
    const root = path.join(folder, "shop");
    const code = Object.fromEntries(["load", "live", "top", "archive", "only"].map((name) => [`src/${name}.py`, "# Databricks notebook source\n"]));
    for (const [file, text] of Object.entries({ ...FILES, ...code })) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    const bundle = version(FILES, ["resources/jobs.yml"]);
    /** Each task's path, and whether the graph finds the file on disk. */
    const filesOf = async (target: string | undefined) => {
      const drawn = draw(bundle, target);
      const { nodes } = await extractBundleGraph(drawn, root, target ? { target } : {});
      const found = new Map(nodes.map((node) => [node.id, node.taskData?.fileReferences?.every((ref) => ref.exists)]));
      return Object.entries(drawn.resources?.jobs ?? {}).flatMap(([job, { tasks }]) =>
        (tasks ?? []).map((task) => [`${job}.${task.task_key}`, task.notebook_task?.notebook_path ?? task.spark_python_task?.python_file, found.get(`resources.jobs.${job}.tasks.${task.task_key}`)]),
      );
    };
    expect(await filesOf("dev")).toEqual([
      ["top.t", "src/top.py", true],
      ["nightly.load", "../src/load.py", true],
    ]);
    expect(await filesOf("prod")).toEqual([
      ["top.t", "src/top.py", true],
      ["nightly.load", "../src/live.py", true],
      ["nightly.archive", "../src/archive.py", true],
      ["only_prod.t", "src/only.py", true],
    ]);
    expect(draw(bundle, "prod").resources?.jobs?.nightly?.tasks?.[0]).toMatchObject({ max_retries: 5 });
  });

  test("without a target it is what the CLI printed, as the inspector's structural preview", () => {
    const bundle = version(FILES, ["resources/jobs.yml"]);
    expect(draw(bundle, undefined)).toEqual(bundle.config);
  });

  test("a path outside the bundle folder, a workspace path and a value the workspace fills in stay right", () => {
    const paths = ["../shared/a.py", "/Workspace/b", "\${workspace.root_path}/c", "~/d"];
    const tasks = `[${paths.map((file, index) => `{ task_key: t${index}, notebook_task: { notebook_path: "${file}" } }`).join(", ")}]`;
    const bundle = version({ "databricks.yml": `targets: { dev: { resources: { jobs: { a: { tasks: ${tasks} } } } } }\n`, "in/two/a.yml": "resources: { jobs: { a: { name: x } } }\n" }, ["in/two/a.yml"]);
    const drawn = draw(bundle, "dev").resources?.jobs?.a?.tasks?.map((task) => task.notebook_task?.notebook_path);
    expect(drawn).toEqual(["../../../shared/a.py", ...paths.slice(1)]);
  });

  test("a name or an ID a variable holds as a number is text, as the CLI prints it", () => {
    const text = `variables: { id: { default: 1234567890 } }
resources: { jobs: { a: { max_concurrent_runs: "\${var.id}", tasks: [{ task_key: "\${var.id}", sql_task: { warehouse_id: "\${var.id}" } }] } } }
targets: { dev: {} }
`;
    const drawn = draw(version({ "databricks.yml": text }), "dev").resources?.jobs?.a;
    expect(drawn).toEqual({ max_concurrent_runs: 1234567890, tasks: [{ task_key: "1234567890", sql_task: { warehouse_id: "1234567890" } }] });
  });

  test("no secret is in it, whoever writes it down and wherever it is used", () => {
    const text = `variables: { key: { default: hunter-1, sensitive: true }, plain: { default: shown } }
resources:
  secrets: { s: { scope: k, key: s, value: hunter-2 } }
  jobs: { a: { name: "x \${var.key} \${var.plain}", tags: { t: "\${var.key}" } } }
targets:
  dev: { variables: { key: hunter-3 }, resources: { secrets: { s: { value: hunter-4 } } } }
  prod: { resources: { secrets: { s: { value: "\${var.key}" } } } }
`;
    const bundle = version({ "databricks.yml": text });
    expect(JSON.stringify(bundle.config)).toContain("hunter");
    for (const target of [undefined, "dev", "prod"]) expect(JSON.stringify(draw(bundle, target))).not.toContain("hunter");
    expect(draw(bundle, "dev").resources?.jobs?.a?.name).toBe("x hidden_4 shown");
  });
});

describe("both versions as a view draws them", () => {
  const bundle = (task: string) => version({ "databricks.yml": `resources:
  jobs:
    first: { tasks: [{ task_key: load, notebook_task: { notebook_path: load.py } }, { task_key: next, run_job_task: { job_id: "\${resources.jobs.second.id}" }${task} }] }
    second: { tasks: [{ task_key: t, notebook_task: { notebook_path: load.py } }] }
targets: { dev: {} }
` });

  test("what the files say is only in today's graph, and what the settings say is in all three", async () => {
    const root = path.join(folder, "from-code");
    await mkdir(root);
    await writeFile(path.join(root, "load.py"), '# Databricks notebook source\nkey = dbutils.secrets.get("vault", "key")\n');
    const { now, settingsOnly, old } = await drawChanges({ versions: { old: bundle(""), new: bundle(", depends_on: [{ task_key: load }]") } }, root, "dev");
    const lines = (graph: typeof now.graph) => graph.edges.map(({ source, target }) => `${source} > ${target}`);
    const [fromCode, runsJob, waits] = [/ > .*vault/, /tasks\.next > resources\.jobs\.second$/, /tasks\.load > .*tasks\.next$/];
    const found = [now.graph, settingsOnly.now, settingsOnly.old].map((graph) => [fromCode, runsJob, waits].map((line) => lines(graph).some((each) => line.test(each))));
    expect(found).toEqual([
      [true, true, true],
      [false, true, true],
      [false, true, false],
    ]);
    expect(now.config.resources?.jobs?.first?.tasks?.[1]).toHaveProperty("depends_on");
    expect(old.resources?.jobs?.first?.tasks?.[1]).not.toHaveProperty("depends_on");
  });
});
