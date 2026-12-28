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
  const { variables, workspace, ...config } = CASES[name]!;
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

/** Whether the CLI stops at a variable, also one that is only set (#1336). A bare `${var}` crashes it (#1163). */
async function cliStops(dir: string, target: string): Promise<boolean> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DATABRICKS_") && !key.startsWith("BUNDLE_VAR_")));
  let output = "";
  try {
    ({ stderr: output } = await execFileAsync(cli, ["bundle", "validate", "-t", target, "-o", "json"], {
      cwd: dir,
      timeout: 60_000,
      maxBuffer: 20 * 1024 * 1024,
      env: { ...env, DATABRICKS_CONFIG_FILE: path.join(root, "empty.cfg"), DATABRICKS_TOKEN: "not-a-real-token" },
    }));
  } catch (error) {
    output = (error as { stderr?: string }).stderr ?? "";
  }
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
