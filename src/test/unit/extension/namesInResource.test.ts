import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectorFindings } from "../../../bundle/inspectBundle.js";
import { signedOutConfigIn } from "../../signedOutCli.js";

let base: string;
beforeAll(() => { base = mkdtempSync(path.join(os.tmpdir(), "resource-names-")); });
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Block = Record<string, unknown>;
const KINDS = ["unknown_environment_variables_key", "unknown_served_entity", "check_incomplete"];

async function findings(config: Block): Promise<string[]> {
  const root = mkdtempSync(path.join(base, "b"));
  writeFileSync(path.join(root, "main.py"), "print(1)\n");
  writeFileSync(path.join(root, "databricks.yml"), JSON.stringify({ bundle: { name: "b" }, ...config }, null, 1));
  const { issues } = await inspectorFindings({ ok: true, data: signedOutConfigIn(root) }, root);
  return issues.filter(({ kind }) => KINDS.includes(kind)).map(({ severity, kind, title, line }) => `${severity} ${kind}${line === undefined ? " without a line" : ""}: ${title}`);
}

const task = (key: string): Block => ({ task_key: "t", environment_key: "e", environment_variables_key: key, spark_python_task: { python_file: "./main.py" } });
const job = (tasks: Block[], entries: unknown = [{ environment_variables_key: "shared", spec: { variables: { A: "1" } } }]) => ({
  resources: { jobs: { j: { environments: [{ environment_key: "e", spec: { environment_version: "5" } }], ...(entries === undefined ? {} : { environment_variables: entries }), tasks } } },
});
const endpoint = (route: Block, entities: Block[], more: Block = {}) => ({
  resources: { model_serving_endpoints: { m: { name: "m", config: { served_entities: entities, traffic_config: { routes: [{ traffic_percentage: 100, ...route }] } } } } }, ...more,
});

describe("a task's environment_variables_key (#1525)", () => {
  const wrong = 'error unknown_environment_variables_key: Environment variables "shred" may not exist. Did you mean "shared"?';

  test("is found when the job doesn't have it, also in a loop's task", async () => {
    expect(await findings(job([task("shred")]))).toEqual([wrong]);
    expect(await findings(job([{ task_key: "loop", for_each_task: { inputs: "[1]", task: task("shred") } }]))).toEqual([wrong]);
    expect(await findings({ ...job([task("shared")], null) })).toEqual(['error unknown_environment_variables_key: Environment variables "shared" may not exist.']);
  });

  test("near miss (unknown_environment_variables_key): the right key, and another letter case, which wasn't tested", async () => {
    expect(await findings(job([task("shared")]))).toEqual([]);
    expect(await findings(job([task("Shared")]))).toEqual([]);
  });

  test("a target that adds the entry, or spoils the key, is told apart", async () => {
    const own = job([task("${var.key}")]);
    expect(await findings({ ...own, variables: { key: { default: "shared" } }, targets: { dev: {}, prod: { variables: { key: "shred" } } } })).toEqual([wrong.replace(": Env", ': Target "prod": Env')]);
  });

  test("a key that can't be known is said to be not checked", async () => {
    expect(await findings({ ...job([task("${var.key}")]), variables: { key: { description: "none" } } })).toEqual([
      'info check_incomplete: Not checked: whether the job has the environment variables "${var.key}", as a name uses a variable that isn\'t known yet.',
    ]);
  });
});

describe("a traffic route's served entity (#1525)", () => {
  const first = { name: "first", entity_name: "main.ml.a", entity_version: "1" };

  test("is found when the endpoint doesn't have it", async () => {
    for (const field of ["served_entity_name", "served_model_name"]) {
      expect(await findings(endpoint({ [field]: "frist" }, [first]))).toEqual(['error unknown_served_entity: Served entity "frist" may not exist. Did you mean "first"?']);
    }
  });

  test("near miss (unknown_served_entity): the right name, and an entity whose name Databricks makes up", async () => {
    expect(await findings(endpoint({ served_entity_name: "first" }, [first]))).toEqual([]);
    expect(await findings(endpoint({ served_entity_name: "a-1" }, [{ entity_name: "main.ml.a", entity_version: "1" }]))).toEqual([]);
  });
});
