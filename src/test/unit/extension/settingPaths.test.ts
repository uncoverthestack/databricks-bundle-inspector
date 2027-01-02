import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectorFindings, inspectorFindingsAt } from "../../../bundle/inspectBundle.js";
import { PATH_CHECKS, type PathSetting } from "../../../bundle/pathChecks.js";
import { signedOutConfigIn } from "../../signedOutCli.js";

let base: string;
let made = 0;
beforeAll(() => { base = mkdtempSync(path.join(os.tmpdir(), "setting-paths-")); });
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Block = Record<string, unknown>;

/** A bundle's findings with no target picked. JSON is YAML too. */
async function findings(config: Block, files: Record<string, string> = {}, target?: string) {
  const root = path.join(base, `b${made++}`);
  for (const [file, text] of Object.entries({ "ok.py": "print(1)\n", ...files })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const written = { bundle: { name: "b" }, ...config };
  writeFileSync(path.join(root, "databricks.yml"), JSON.stringify(written, null, 1));
  const data = signedOutConfigIn(root);
  if (target) Object.assign(data.bundle!, { target });
  const { issues } = target
    ? await inspectorFindingsAt({ ok: true, data }, root, data, target)
    : await inspectorFindings({ ok: true, data }, root);
  return issues;
}

/** A resource with one setting written, and what a job needs around it. */
function resourceWith(type: string, setting: string, value: string): Block {
  const resource: Block = {};
  const parts = setting.split(".");
  let at: Block | unknown[] = resource;
  for (const [index, part] of parts.entries()) {
    const next: unknown = index === parts.length - 1 ? value : parts[index + 1] === "[]" ? [] : {};
    if (Array.isArray(at)) at.push(next);
    else at[part] = next;
    at = next as Block;
  }
  if (type !== "jobs") return resource;
  const [task] = (resource.tasks ?? []) as Block[];
  if (!task) {
    resource.tasks = [{ task_key: "t", spark_python_task: { python_file: "./ok.py" }, ...(resource.environments ? { environment_key: "e" } : {}) }];
    const [environment] = (resource.environments ?? []) as { environment_key?: string; spec: Block }[];
    if (environment) {
      environment.environment_key = "e";
      if (!environment.spec.project_environment) environment.spec.environment_version = "4";
    }
    return resource;
  }
  task.task_key = "t";
  const loop = task.for_each_task as { inputs?: string; task: Block } | undefined;
  if (loop) { loop.inputs = "[1]"; loop.task.task_key = "inner"; }
  return resource;
}

const settings = Object.entries(PATH_CHECKS).flatMap(([type, entries]) =>
  entries.map((entry): [string, string, PathSetting] => [`${type}.${entry.setting}`, type, entry]));
const MISSING = ["missing_file", "missing_library", "missing_pipeline_source"];

describe("every setting that holds a path (#1524)", () => {
  const about = async (type: string, { setting }: PathSetting, value: string, files?: Record<string, string>) =>
    (await findings({ variables: { unknown: { description: "No value." } }, resources: { [type]: { r: resourceWith(type, setting, value) } } }, files))
      .filter(({ title, detail }) => `${title} ${detail ?? ""}`.includes("gone") || title.includes("${"))
      .map(({ kind, line }) => `${kind}${line === undefined ? " without a line" : ""}`);

  test.each(settings)("%s: a file that isn't there is found", async (_name, type, entry) => {
    const found = await about(type, entry, "./src/gone.whl");
    // The two that aren't looked for say why in the list.
    if (typeof entry.missing === "object") expect(found).toEqual([]);
    else expect(found).toEqual([expect.stringMatching(new RegExp(`^(${MISSING.join("|")})$`))]);
  });

  test.each(settings)("%s: a path that can't be known is said to be not checked", async (_name, type, entry) => {
    expect(await about(type, entry, "${var.unknown}/gone.whl")).toContain("path_not_checked");
  });

  test.each(settings)("%s: nothing is said about a file that is there, or about one in the workspace", async (_name, type, entry) => {
    const folder = entry.missing === "folder" || /source_code_path|project_directory|root_path/.test(entry.setting);
    const files: Record<string, string> = { [folder ? "src/gone.whl/a.py" : "src/gone.whl"]: "print(1)\n" };
    const quiet = [...MISSING, "path_not_checked"];
    for (const value of ["./src/gone.whl", "/Workspace/Shared/gone.whl", "${resources.volumes.raw.volume_path}/gone.whl"]) {
      const found = (await about(type, entry, value, files)).filter((kind) => quiet.some((one) => kind.startsWith(one)));
      // A notebook or a pipeline's source isn't a wheel, and a resource's own path isn't from a volume.
      if (value.startsWith("$") && entry.unknown === "elsewhere") continue;
      expect([value, found]).toEqual([value, []]);
    }
  });
});

describe("where a path is looked for (#1524)", () => {
  const job = (dependencies: string[], more: Block = {}) => ({
    tasks: [{ task_key: "t", environment_key: "e", spark_python_task: { python_file: "./ok.py" } }],
    environments: [{ environment_key: "e", spec: { environment_version: "4", dependencies } }],
    ...more,
  });
  const missing = async (...args: Parameters<typeof findings>) =>
    (await findings(...args)).filter(({ kind }) => [...MISSING, "path_not_checked"].includes(kind)).map(({ title, detail, line }) => [title, detail, line === undefined ? "no line" : "a line"]);

  test("a requirements file in an environment, and a project folder, are looked for; packages aren't files", async () => {
    expect(await missing({ resources: { jobs: { j: job(["-r ./gone.txt", "-e ./gone", "-r ./there.txt", "-e ./project", "--editable ./project[test]", "pandas==2.0", "--index-url https://example.com/simple"]) } } }, { "there.txt": "a\n", "project/pyproject.toml": "" }))
      .toEqual([["File not found", "-r ./gone.txt", "a line"], ["File not found", "-e ./gone", "a line"]]);
  });

  test("a version or a whole package name from a variable isn't called a file", async () => {
    expect(await missing({ variables: { v: { description: "none" } }, resources: { jobs: { j: job(["pandas==${var.v}", "${var.v}"]) } } })).toEqual([]);
  });

  test("the bundle's own uploaded folder is always there, as Databricks' templates install it", async () => {
    expect(await missing({ resources: { pipelines: { p: { environment: { dependencies: ["--editable ${workspace.file_path}"] } } } } })).toEqual([]);
  });

  test("a job with a git_source reads its paths from that repository", async () => {
    expect(await missing({ resources: { jobs: { j: job(["-r ./gone.txt"], { git_source: { git_url: "https://example.com/r", git_branch: "main" } }) } } })).toEqual([]);
  });

  test("a library deploy may build isn't missing", async () => {
    const pipeline = { resources: { pipelines: { p: { environment: { dependencies: ["./dist/*.whl"] } } } } };
    expect(await missing(pipeline)).toEqual([["Missing local library", "./dist/*.whl (no file matches)", "a line"]]);
    expect(await missing({ ...pipeline, artifacts: { a: { type: "whl", build: "uv build --wheel" } } })).toEqual([]);
  });

  test("each target's value is looked for, and the finding names the target", async () => {
    expect(await missing({
      variables: { notes: { default: "./there.txt" } },
      targets: { dev: {}, prod: { variables: { notes: "./gone.txt" } } },
      resources: { jobs: { j: { tasks: [{ task_key: "t", existing_cluster_id: "c", spark_python_task: { python_file: "./ok.py" }, libraries: [{ requirements: "${var.notes}" }] }] } } },
    }, { "there.txt": "a\n" })).toEqual([['Target "prod": File not found', "./gone.txt", "a line"]]);
  });

  test("a path in a variable that holds the whole block is found, or looked for beside each file", async () => {
    const bundle = (file: string) => ({
      variables: { environments: { type: "complex", default: [{ environment_key: "e", spec: { environment_version: "4", dependencies: [`-r ${file}`] } }] } },
      targets: { dev: {} },
      resources: { jobs: { j: { ...job([]), environments: "${var.environments}" } } },
    });
    expect(await missing(bundle("./there.txt"), { "there.txt": "a\n" })).toEqual([]);
    expect(await missing(bundle("./gone.txt"))).toEqual([["File not found", "-r ./gone.txt", "a line"]]);
  });

  test("with a target, only libraries are looked for: the CLI stops at the others itself", async () => {
    const resources = { pipelines: { p: { root_path: "./gone", environment: { dependencies: ["./dist/gone.whl"] } } } };
    expect(await missing({ targets: { dev: {} }, resources }, {}, "dev")).toEqual([["Missing local library", "./dist/gone.whl", "a line"]]);
  });
});
