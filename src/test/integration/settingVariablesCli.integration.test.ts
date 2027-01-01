import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inspectorFindings } from "../../bundle/inspectBundle.js";
import { validateBundle } from "../../bundle/validateBundle.js";

/**
 * Misspelled variables outside tasks (#229) through the real CLI: for each case, the inspector
 * reads the structural preview and says which targets fail, and `bundle validate -t <target>`
 * against a fake workspace on 127.0.0.1 says which really do. They must agree, so a CLI release
 * that changes where it fills variables in, or in which order it merges a target, fails here.
 * No login: an empty config file and a made-up token.
 */

const execFileAsync = promisify(execFile);
const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";

type Section = Record<string, unknown>;
const TYPO = "${var.typo}";
const VARIABLES: Section = { ok: { default: "1" }, map: { type: "complex", default: { a: 1 } } };
const job = (settings: Section = {}): Section => ({ resources: { jobs: { j: { name: "j", ...settings } } } });
const cluster = (nodeType: string) => [{ job_cluster_key: "m", new_cluster: { spark_version: "16.4.x-scala2.12", node_type_id: nodeType, num_workers: 1 } }];
/** Variables that are, or hold, another variable (#1501). */
const THROUGH: Section = {
  small: { type: "complex", default: { node: "m5d.large" } },
  cluster: { type: "complex", default: "${var.small}" },
  again: { type: "complex", default: "${var.cluster}" },
  team: { type: "complex", default: { name: "data" } },
  full: { type: "complex", default: { tags: "${var.team}" } },
  items: { type: "complex", default: [{ x: "one" }, { x: "two" }] },
  list: { type: "complex", default: "${var.items}" },
  sizes: { type: "complex", default: { dev: { node: "a" } } },
  size: { type: "complex", default: "${var.sizes.dev}" },
  by_target: { type: "complex", default: {} },
};
const through = (description: string, config: Section = {}, variables: Section = {}): Section =>
  ({ ...job({ description }), ...config, variables: { ...THROUGH, ...variables } });
/** What the `prod` target sets. */
const prod = (config: Section): Section => ({ targets: { dev: { default: true }, prod: config } });

const CASES: Record<string, Section> = {
  declared: job({ description: "${var.ok} ${var.map.a}" }),
  // Where the CLI fills variables in.
  job_name: job({ name: TYPO }),
  job_tag: job({ tags: { a: TYPO } }),
  job_cluster: job({ job_clusters: cluster(TYPO) }),
  job_notification: job({ email_notifications: { on_failure: [TYPO] } }),
  pipeline_configuration: { resources: { pipelines: { p: { name: "p", configuration: { k: TYPO } } } } },
  schema_name: { resources: { schemas: { s: { catalog_name: "main", name: TYPO } } } },
  bundle_permissions: { ...job(), permissions: [{ level: "CAN_VIEW", user_name: TYPO }] },
  bundle_run_as: { ...job(), run_as: { user_name: TYPO } },
  root_path: { ...job(), workspace: { root_path: `/Workspace/x/${TYPO}` } },
  sync_exclude: { ...job(), sync: { exclude: [TYPO] } },
  unused_variable: { ...job(), variables: { z: { default: TYPO } } },
  a_key_is_text: job({ tags: { [TYPO]: "x" } }),
  part_of_a_text: job({ description: `a \${var.ok} b ${TYPO} c` }),
  missing_field: job({ description: "${var.map.nope}" }),
  field_of_plain_value: job({ description: "${var.ok.x}" }),
  not_a_reference: job({ description: "${ var.typo } ${var.a..b}" }),
  escaped: job({ description: "$${var.typo}" }),
  no_name: job({ description: "run ${var} first" }),
  // A field read through another variable: filled in for a resource only.
  through_a_variable: through("${var.cluster.node} ${var.again.node} ${var.full.tags.name} ${var.list[1].x} ${var.size.node}"),
  through_a_variable_no_such_field: through("${var.cluster.nope}"),
  through_a_variable_past_a_missing_one: through("${var.size.node}", {}, { sizes: { type: "complex", default: {} } }),
  through_a_variable_in_a_variable: through("x", {}, { z: { default: "${var.cluster.node}" } }),
  through_a_part_in_a_variable: through("x", {}, { z: { default: "${var.full.tags.name}" } }),
  through_a_variable_in_root_path: through("x", { workspace: { root_path: "/Workspace/x/${var.cluster.node}" } }),
  through_a_variable_on_the_way: through("${var.size.node}", {}, { sizes: { type: "complex", default: "${var.by_size}" }, by_size: { type: "complex", default: { dev: { node: "a" } } } }),
  through_a_variable_prod_sets: through("${var.by_target.node}", prod({ variables: { by_target: "${var.small}" } })),
  // What a target's own setting replaces.
  prod_replaces_a_value: { ...job({ description: TYPO }), ...prod(job({ description: "fine" })) },
  prod_replaces_a_map_entry: { ...job({ tags: { a: TYPO } }), ...prod(job({ tags: { a: "fine" } })) },
  prod_adds_a_map_entry: { ...job({ tags: { a: TYPO } }), ...prod(job({ tags: { b: "fine" } })) },
  prod_empties_a_map: { ...job({ tags: { a: TYPO } }), ...prod(job({ tags: {} })) },
  prod_adds_to_a_list: { ...job({ email_notifications: { on_failure: [TYPO] } }), ...prod(job({ email_notifications: { on_failure: ["a@example.com"] } })) },
  prod_changes_a_cluster: { ...job({ job_clusters: cluster(TYPO) }), ...prod(job({ job_clusters: [{ job_cluster_key: "m", new_cluster: { node_type_id: "x" } }] })) },
  prod_replaces_run_as: { ...job(), run_as: { user_name: TYPO }, ...prod({ run_as: { service_principal_name: "x" } }) },
  prod_replaces_a_job_run_as: { ...job({ run_as: { user_name: TYPO } }), ...prod(job({ run_as: { service_principal_name: "x" } })) },
  prod_replaces_a_default: { ...job(), variables: { z: { default: TYPO } }, ...prod({ variables: { z: "fine" } }) },
  prod_breaks_a_tag: { ...job(), ...prod(job({ tags: { a: TYPO } })) },
  prod_breaks_a_variable: { ...job({ description: "${var.ok}" }), ...prod({ variables: { ok: TYPO } }) },
  // A target's value for a variable the bundle doesn't declare.
  prod_sets_an_undeclared_one: { ...job(), ...prod({ variables: { typo: "x" } }) },
  prod_sets_it_to_nothing: { ...job(), ...prod({ variables: { typo: null } }) },
  prod_declares_it_there: { ...job(), ...prod({ variables: { typo: { description: "d", default: "x" } } }) },
  prod_sets_it_in_other_letters: { ...job(), ...prod({ variables: { OK: "x" } }) },
  prod_sets_one_that_is_used: { ...job({ description: TYPO }), ...prod({ variables: { typo: "x" } }) },
  prod_sets_one_whose_field_is_used: { ...job({ description: "${var.typo.a}" }), ...prod({ variables: { typo: { type: "complex", default: { a: "x" } } } }) },
  prod_sets_one_that_another_uses: { ...job({ description: "${var.z}" }), variables: { z: { default: TYPO } }, ...prod({ variables: { typo: "x" } }) },
  dev_uses_what_prod_sets: { ...job(), targets: { dev: { default: true, ...job({ description: TYPO }) }, prod: { variables: { typo: "x" } } } },
  both_set_an_undeclared_one: { ...job({ description: TYPO }), targets: { dev: { default: true, variables: { typo: "x" } }, prod: { variables: { typo: "x" } } } },
  prod_sets_a_declared_one: { ...job(), ...prod({ variables: { ok: "2", map: { default: { a: 2 } } } }) },
  both_set_one_declared_with_nothing: { ...job(), variables: { z: null }, targets: { dev: { default: true, variables: { z: "x" } }, prod: { variables: { z: "x" } } } },
};

const GONE = "${resources.pipelines.gone.id}";
const load = (pipelineId: string, taskKey = "load") => ({ tasks: [{ task_key: taskKey, pipeline_task: { pipeline_id: pipelineId } }] });
const app = (id: string, settings: Section = {}): Section =>
  ({ resources: { apps: { web: { name: "web", source_code_path: ".", resources: [{ name: "job", job: { id, permission: "CAN_VIEW" }, ...settings }] } } } });

/** References to a resource the bundle doesn't have, in list items a target changes (#1453). */
const REFERENCES: Record<string, Section> = {
  gone_in_a_task: job(load(GONE)),
  gone_prod_replaces_a_task_setting: { ...job(load(GONE)), ...prod(job(load("a-1"))) },
  gone_prod_adds_a_task: { ...job(load(GONE)), ...prod(job(load("a-1", "other"))) },
  gone_prod_changes_a_task: { ...job(load(GONE)), ...prod(job({ tasks: [{ task_key: "load", max_retries: 1 }] })) },
  gone_prod_names_a_task_by_variable: { ...job(load(GONE, "t1")), ...prod(job(load("a-1", "t${var.ok}"))) },
  gone_prod_replaces_a_parameter: { ...job({ parameters: [{ name: "p", default: GONE }] }), ...prod(job({ parameters: [{ name: "p", default: "1" }] })) },
  gone_prod_replaces_a_cluster_setting: { ...job({ job_clusters: cluster(GONE) }), ...prod(job({ job_clusters: [{ job_cluster_key: "m", new_cluster: { node_type_id: "x" } }] })) },
  gone_prod_adds_a_library: {
    ...job({ tasks: [{ task_key: "load", libraries: [{ pypi: { package: GONE } }] }] }),
    ...prod(job({ tasks: [{ task_key: "load", libraries: [{ pypi: { package: "a" } }] }] })),
  },
  gone_prod_replaces_a_pipeline_cluster: {
    resources: { pipelines: { p: { name: "p", clusters: [{ num_workers: 1, policy_id: GONE }] } } },
    ...prod({ resources: { pipelines: { p: { clusters: [{ label: "Default", policy_id: "ABC" }] } } } }),
  },
  gone_prod_replaces_an_app_resource: { ...app("1", { description: GONE }), ...prod(app("2")) },
};

let server: http.Server;
let host: string;
let root: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url?.split("?")[0] ?? "";
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        url.endsWith("/scim/v2/Me")
          ? { id: "1", userName: "tester@example.com" }
          : url.endsWith("/workspace/get-status")
            ? { object_type: "DIRECTORY", path: "/" }
            : {},
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  root = mkdtempSync(path.join(os.tmpdir(), "dbi-setting-variables-"));
  writeFileSync(path.join(root, "empty.cfg"), "");
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

/** JSON is YAML, so the case is written as it is. */
function writeCase(name: string): string {
  const dir = path.join(root, name);
  mkdirSync(dir);
  const { variables, workspace, ...config } = (CASES[name] ?? REFERENCES[name])!;
  const bundle = {
    bundle: { name: `settings_${name}` },
    targets: { dev: { default: true }, prod: {} },
    ...config,
    variables: { ...VARIABLES, ...(variables as Section | undefined) },
    workspace: { host, ...(workspace as Section | undefined) },
  };
  writeFileSync(path.join(dir, "databricks.yml"), JSON.stringify(bundle, null, 1));
  return dir;
}

/** What `bundle validate -t <target> -o json` prints, and its messages. */
async function validated(dir: string, target: string): Promise<{ stdout: string; stderr: string }> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DATABRICKS_") && !key.startsWith("BUNDLE_VAR_")));
  try {
    return await execFileAsync(cli, ["bundle", "validate", "-t", target, "-o", "json"], {
      cwd: dir,
      timeout: 60_000,
      maxBuffer: 20 * 1024 * 1024,
      env: { ...env, DATABRICKS_CONFIG_FILE: path.join(root, "empty.cfg"), DATABRICKS_TOKEN: "not-a-real-token" },
    });
  } catch (error) {
    const { stdout = "", stderr = "" } = error as { stdout?: string; stderr?: string };
    return { stdout, stderr };
  }
}

/** Whether the CLI stops at a variable, also one that is only set (#1336). A bare `${var}` crashes it (#1163). */
async function cliStops(dir: string, target: string): Promise<boolean> {
  const { stderr: output } = await validated(dir, target);
  if (/reference does not exist: \$\{var\.|is not defined but is assigned a value|expected a map to index "variables\.|unexpectedly had a fatal error/.test(output)) return true;
  // Anything else would mean the fake workspace didn't get the CLI as far as variables.
  expect(output).not.toMatch(/^Error:/m);
  return false;
}

describe(`misspelled variables outside tasks match the CLI (${cli})`, () => {
  test.each(Object.keys(CASES))("%s", async (name) => {
    const dir = writeCase(name);
    const [preview, dev, prodStops] = await Promise.all([validateBundle(dir, undefined, cli), cliStops(dir, "dev"), cliStops(dir, "prod")]);
    if (!preview.ok) throw new Error(JSON.stringify(preview.error));
    const found = (await inspectorFindings(preview, dir)).issues.filter((issue) => issue.kind === "unresolved_variable");
    const says = (target: string) => found.some((issue) => !/\(targets? "/.test(issue.detail!) || new RegExp(`\\(targets? .*"${target}"`).test(issue.detail!));
    // [target, the CLI stops, the inspector says so]
    expect([["dev", dev, says("dev")], ["prod", prodStops, says("prod")]].filter(([, stops, said]) => stops !== said)).toEqual([]);
    expect(found.filter((issue) => !issue.line)).toEqual([]);
  });
});

describe(`references to a missing resource match what the CLI deploys (${cli})`, () => {
  test.each(Object.keys(REFERENCES))("%s", async (name) => {
    const dir = writeCase(name);
    /** Whether the target still has the reference once the CLI has merged its settings: deploy stops at it. */
    const deploysIt = async (target: string) => {
      const { stdout, stderr } = await validated(dir, target);
      expect(stderr).not.toMatch(/^Error:/m);
      return JSON.stringify((JSON.parse(stdout) as { resources: unknown }).resources).includes(GONE);
    };
    const [preview, dev, inProd] = await Promise.all([validateBundle(dir, undefined, cli), deploysIt("dev"), deploysIt("prod")]);
    if (!preview.ok) throw new Error(JSON.stringify(preview.error));
    const found = (await inspectorFindings(preview, dir)).issues.filter((issue) => issue.kind === "resource_reference_not_found");
    const says = (target: string) => found.some(({ title }) => !/ that targets? "/.test(title) || title.includes(`"${target}"`));
    // [target, the CLI deploys it, the inspector says so]
    expect([["dev", dev, says("dev")], ["prod", inProd, says("prod")]].filter(([, deploys, said]) => deploys !== said)).toEqual([]);
    expect(dev).toBe(true);
  });
});
