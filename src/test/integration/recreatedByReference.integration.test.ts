import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { compareVersions } from "../../bundle/diff/compareVersions.js";
import { WrittenBundle } from "../../bundle/diff/writtenBundle.js";
import { isAtLeastVersion } from "../../databricksCli/parsing.js";
import { signedOutConfig } from "../signedOutCli.js";
import { databricksCli } from "./bundleSchemaSettings.js";
import { CliPlanner, type Resources } from "./cliFacts.js";
import { startDeployedWorkspace, type Body, type DeployedWorkspace } from "./deployedWorkspace.js";

/**
 * What the next deploy creates again when one resource takes a value from another (#1232): the
 * installed CLI is asked, and the Bundle Changes tab has to say the same. The answers are for the
 * latest release, with those of older ones where they differ.
 */
const cliVersion = /v\d+\.\d+\.\d+/.exec(spawnSync(databricksCli, ["--version"], { encoding: "utf-8" }).stdout ?? "")?.[0] ?? "unknown";

let folder: string;
let workspace: DeployedWorkspace;
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "dbi-by-reference-"));
  workspace = await startDeployedWorkspace();
});
afterAll(async () => {
  await workspace.close();
  await rm(folder, { recursive: true, force: true });
});

const SCHEMA = "${resources.schemas.s.name}";
const SCHEMAS_CATALOG = "${resources.schemas.s.catalog_name}";
const CATALOG = "${resources.catalogs.c.name}";

const catalog = (name: string): Resources => ({ catalogs: { c: { name } } });
const schema = (name: string, catalogName = "main", more: Body = {}): Resources => ({ schemas: { s: { name, catalog_name: catalogName, ...more } } });
const inSchema = (type: "volumes" | "registered_models" | "secrets") => (schemaName: string, catalogName = "main", more: Body = {}): Resources => ({
  [type]: { x: { name: "x", catalog_name: catalogName, schema_name: schemaName, ...(type === "secrets" ? { value: "${var.pw}" } : {}), ...more } },
});
const [volume, model, secret] = [inSchema("volumes"), inSchema("registered_models"), inSchema("secrets")];
const index = (name: string, endpoint = "e"): Resources => ({
  vector_search_indexes: { i: { name, endpoint_name: endpoint, index_type: "DELTA_SYNC", primary_key: "id", delta_sync_index_spec: { source_table: "main.z.t", pipeline_type: "TRIGGERED" } } },
});
const endpoint = (name: string, type = "STANDARD"): Resources => ({ vector_search_endpoints: { e: { name, endpoint_type: type } } });
const monitor = (more: Body = {}): Resources => ({ quality_monitors: { q: { table_name: `main.${SCHEMA}.t`, output_schema_name: "main.x", assets_dir: "/x", snapshot: {}, ...more } } });
const ingestion = (connection: string): Resources => ({
  pipelines: {
    gateway: { name: "g", gateway_definition: { connection_name: connection, gateway_storage_catalog: "main", gateway_storage_schema: "x" } },
    ingestion: { name: "i", catalog: "main", schema: "t", ingestion_definition: { ingestion_gateway_id: "${resources.pipelines.gateway.id}" } },
  },
});
const usesSchema: Resources = {
  pipelines: { p: { name: "p", gateway_definition: { connection_name: "c", gateway_storage_catalog: "main", gateway_storage_schema: SCHEMA } } },
  model_serving_endpoints: { m: { name: "m", config: { auto_capture_config: { catalog_name: "main", schema_name: SCHEMA } } } },
};
const database = (name: string): Resources => ({
  database_instances: { d: { name, capacity: "CU_1" } },
  database_catalogs: { c: { name: "cat", database_instance_name: "${resources.database_instances.d.name}", database_name: "p" } },
});
const postgres = (projectId: string): Resources => ({
  postgres_projects: { p: { project_id: projectId, pg_version: 17 } },
  postgres_branches: { b: { branch_id: "dev", parent: "${resources.postgres_projects.p.id}" } },
  postgres_endpoints: { e: { endpoint_id: "x", parent: "${resources.postgres_branches.b.id}", endpoint_type: "ENDPOINT_TYPE_READ_ONLY" } },
});
const all = (...parts: Resources[]): Resources => Object.assign({}, ...parts) as Resources;
const STORED = (at: string) => ({ storage_root: `s3://${at}` });

/** What older releases create again, up to the release named. */
type Older = Record<string, string[]>;
const MODEL_AND_SECRET: (what: string, ...before: string[]) => Older = (what, ...before) => ({ "v1.27.0": [...before, what].sort(), "v1.29.0": [what] });

const CASES: [name: string, deployed: Resources, now: Resources, recreated: string[], older?: Older][] = [
  // What a deploy creates again through a reference.
  ["another catalog for a schema: its volume too", all(schema("a"), volume(SCHEMA, SCHEMAS_CATALOG)), all(schema("a", "other"), volume(SCHEMA, SCHEMAS_CATALOG)), ["schemas.s", "volumes.x"]],
  ["another catalog for a schema: its registered model too", all(schema("a"), model(SCHEMA, SCHEMAS_CATALOG)), all(schema("a", "other"), model(SCHEMA, SCHEMAS_CATALOG)), ["registered_models.x", "schemas.s"]],
  ["another catalog for a schema: its secret too", all(schema("a"), secret(SCHEMA, SCHEMAS_CATALOG)), all(schema("a", "other"), secret(SCHEMA, SCHEMAS_CATALOG)), ["schemas.s", "secrets.x"]],
  ["a schema renamed, which a serving endpoint and a pipeline store into", all(schema("a"), usesSchema), all(schema("b"), usesSchema), ["model_serving_endpoints.m", "pipelines.p"], { "v1.27.0": ["model_serving_endpoints.m", "pipelines.p", "schemas.s"] }],
  ["a schema renamed, which is in a monitor's table name", all(schema("a"), monitor()), all(schema("b"), monitor()), ["quality_monitors.q"], { "v1.27.0": ["quality_monitors.q", "schemas.s"] }],
  ["a schema renamed, which is only part of the volume's setting", all(schema("a"), volume(`x_${SCHEMA}`)), all(schema("b"), volume(`x_${SCHEMA}`)), ["volumes.x"], { "v1.27.0": ["schemas.s", "volumes.x"] }],
  ["a schema renamed, which is the secret's own name", all(schema("a"), secret("z", "main", { name: SCHEMA })), all(schema("b"), secret("z", "main", { name: SCHEMA })), ["secrets.x"], { "v1.27.0": ["schemas.s", "secrets.x"] }],
  ["a schema renamed, whose ID is in an index's name", all(schema("a"), index("${resources.schemas.s.id}.i")), all(schema("b"), index("${resources.schemas.s.id}.i")), ["vector_search_indexes.i"], { "v1.27.0": ["schemas.s", "vector_search_indexes.i"] }],
  ["a schema created again, whose ID is in an index's name", all(schema("a", "main", STORED("a")), index("${resources.schemas.s.id}.i")), all(schema("a", "main", STORED("b")), index("${resources.schemas.s.id}.i")), ["schemas.s", "vector_search_indexes.i"]],
  ["a schema renamed and created again: its volume can't move along", all(schema("a", "main", STORED("a")), volume(SCHEMA)), all(schema("b", "main", STORED("b")), volume(SCHEMA)), ["schemas.s", "volumes.x"]],
  ["a schema renamed in another catalog, which the volume doesn't follow", all(schema("a"), volume(SCHEMA)), all(schema("b", "other"), volume(SCHEMA)), ["schemas.s", "volumes.x"]],
  ["a vector search endpoint renamed: its index too", all(endpoint("one"), index("main.s.i", "${resources.vector_search_endpoints.e.name}")), all(endpoint("two"), index("main.s.i", "${resources.vector_search_endpoints.e.name}")), ["vector_search_endpoints.e", "vector_search_indexes.i"]],
  ["another connection for a gateway: the pipeline with its ID too", ingestion("one"), ingestion("two"), ["pipelines.gateway", "pipelines.ingestion"]],
  ["a database instance renamed: its catalog too", database("one"), database("two"), ["database_catalogs.c", "database_instances.d"]],
  ["another ID for a Postgres project: its branch, and the endpoint in that", postgres("one"), postgres("two"), ["postgres_branches.b", "postgres_endpoints.e", "postgres_projects.p"]],

  // What only moves along with a catalog or schema that is renamed.
  ["a schema renamed: its volume moves", all(schema("a"), volume(SCHEMA)), all(schema("b"), volume(SCHEMA)), [], { "v1.27.0": ["schemas.s", "volumes.x"] }],
  ["a schema renamed: its registered model moves", all(schema("a"), model(SCHEMA)), all(schema("b"), model(SCHEMA)), [], MODEL_AND_SECRET("registered_models.x", "schemas.s")],
  ["a schema renamed: its secret moves", all(schema("a"), secret(SCHEMA)), all(schema("b"), secret(SCHEMA)), [], MODEL_AND_SECRET("secrets.x", "schemas.s")],
  ["a schema renamed, and its volume in plain text", all(schema("a"), volume("a")), all(schema("b"), volume("b")), [], { "v1.27.0": ["schemas.s", "volumes.x"] }],
  ["a schema renamed, and its registered model in plain text", all(schema("a"), model("a")), all(schema("b"), model("b")), [], MODEL_AND_SECRET("registered_models.x", "schemas.s")],
  ["a schema renamed, and its secret in plain text", all(schema("a"), secret("a")), all(schema("b"), secret("b")), [], MODEL_AND_SECRET("secrets.x", "schemas.s")],
  ["a schema renamed, and its volume now refers to it", all(schema("a"), volume("a")), all(schema("b"), volume(SCHEMA)), [], { "v1.27.0": ["schemas.s", "volumes.x"] }],
  ["a schema and its volume both renamed", all(schema("a"), volume(SCHEMA)), all(schema("b"), volume(SCHEMA, "main", { name: "y" })), [], { "v1.27.0": ["schemas.s", "volumes.x"] }],
  ["a catalog renamed: its schema and volume move", all(catalog("one"), schema("a", CATALOG), volume(SCHEMA, SCHEMAS_CATALOG)), all(catalog("two"), schema("a", CATALOG), volume(SCHEMA, SCHEMAS_CATALOG)), [], { "v1.27.0": ["schemas.s", "volumes.x"] }],
  ["a catalog renamed, and all in it in plain text", all(catalog("one"), schema("a", "one"), volume("a", "one")), all(catalog("two"), schema("a", "two"), volume("a", "two")), [], { "v1.27.0": ["schemas.s", "volumes.x"] }],

  // What looks like it, and isn't.
  ["a volume that moves to another schema", all({ schemas: { s: { name: "a", catalog_name: "main" }, t: { name: "b", catalog_name: "main" } } }, volume("a")), all({ schemas: { s: { name: "a", catalog_name: "main" }, t: { name: "b", catalog_name: "main" } } }, volume("b")), ["volumes.x"]],
  ["a volume that comes from another schema to the renamed one", all(schema("a"), volume("z")), all(schema("b"), volume(SCHEMA)), ["volumes.x"], { "v1.27.0": ["schemas.s", "volumes.x"] }],
  ["another catalog for a schema and its volume in plain text", all(schema("a"), volume("a")), all(schema("a", "other"), volume("a", "other")), ["schemas.s", "volumes.x"]],
  ["an endpoint created again under the same name", all(endpoint("one"), index("main.s.i", "${resources.vector_search_endpoints.e.name}")), all(endpoint("one", "STORAGE_OPTIMIZED"), index("main.s.i", "${resources.vector_search_endpoints.e.name}")), ["vector_search_endpoints.e"]],
  ["a schema with another comment, whose ID is in an index's name", all(schema("a", "main", { comment: "x" }), index("${resources.schemas.s.id}.i")), all(schema("a", "main", { comment: "y" }), index("${resources.schemas.s.id}.i")), []],
];

function expectedOn(version: string, latest: string[], older: Older = {}): string[] {
  const [first] = Object.entries(older).filter(([until]) => isAtLeastVersion(version, until) === false);
  return first ? first[1] : latest;
}

/** The resources our comparison says a deploy may create again. */
function saidBy(deployed: Resources, now: Resources): string[] {
  const version = (name: "old" | "new", resources: Resources) => {
    const text = JSON.stringify({ bundle: { name: "t" }, variables: { pw: {} }, targets: { dev: { default: true } }, resources });
    return { config: signedOutConfig([text]), written: new WrittenBundle(name, [{ file: "databricks.yml", text }], (value) => value), warnings: [] };
  };
  const { changes } = compareVersions({ old: version("old", deployed), new: version("new", now), cliVersion });
  return [...new Set(changes.flatMap(({ resource, warning }) => (warning === "mayBeRecreated" ? [`${resource.type}.${resource.key}`] : [])))].sort();
}

describe(`what a deploy creates again through another resource (${cliVersion})`, () => {
  test.concurrent.each(CASES)("%s", async (_, deployed, now, latest, older) => {
    const cli = await new CliPlanner(await mkdtemp(path.join(folder, "case-")), workspace, cliVersion).recreated(deployed, now);
    const expected = expectedOn(cliVersion, latest, older);
    expect({ cli, said: saidBy(deployed, now) }).toEqual({ cli: expected, said: expected });
  }, 60_000);
});
