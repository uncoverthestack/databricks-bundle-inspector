import { describe, expect, test } from "@jest/globals";
import { boxMark, changeAsText, changedFiles, changesOn, checksOf, countEdits, editedFirst, filesNamed, foldAlike, joinedWords, markOf, onlyWords, reachOf, resourceLines, scopeOf, sharedFiles, tasksFirst, type JoinedCheck, type PlacedChange } from "../../../bundle/diff/words/bundleChanges.js";
import { settingAsText } from "../../../bundle/diff/words/bundleSettings.js";
import { listed, plural, shortened, valueText } from "../../../bundle/diff/words/changeWords.js";
import { goneSentence, resourceGroupWords } from "../../../webview/lib/overviewView.js";
import { RECREATE_SETTINGS } from "../../../bundle/diff/recreateSettings.js";
import { notComparedNotes } from "../../../bundle/diff/words/compareWords.js";
import { changedBundle, copiedLines, copiedText } from "../../changedBundle.js";

/** Each change as `where: sentence`, as the tab says it. */
const said = (changes: readonly PlacedChange[], targets = 1) =>
  changes.map((change) => `${change.whole && !change.taskId ? "" : `${change.ownerKind} ${change.ownerKey}${change.where ? `, ${change.whereKind} ${change.where}` : ""}: `}${changeAsText(change, targets)}`);

const TARGETS = "targets: { dev: {}, prod: {} }\n";
const job = (settings: string, more = TARGETS) => `resources: { jobs: { nightly: { ${settings} } } }\n${more}`;

describe("a change says what it is about", () => {
  test("every form a change can have", async () => {
    const old = `resources:
  jobs:
    nightly:
      name: Nightly
      job_clusters: [{ job_cluster_key: main, new_cluster: { num_workers: 1, spark_conf: { spark.sql.shuffle.partitions: 8 } } }]
      permissions: [{ user_name: a@b.c, level: CAN_VIEW }]
      tasks:
        - { task_key: load, job_cluster_key: main, notebook_task: { notebook_path: load.py, base_parameters: { country: de } }, libraries: [{ pypi: { package: pandas==2.1 } }, { whl: ./a.whl }] }
        - { task_key: check, condition_task: { op: EQUAL_TO, left: a, right: b } }
        - { task_key: clean, depends_on: [{ task_key: load }, { task_key: check, outcome: "true" }] }
        - { task_key: export_csv, notebook_task: { notebook_path: e.py } }
  schemas: { raw: { name: raw, catalog_name: main } }
${TARGETS}`;
    const now = `resources:
  jobs:
    nightly:
      name: Nightly run
      job_clusters: [{ job_cluster_key: main, new_cluster: { num_workers: 4, spark_conf: { spark.sql.shuffle.partitions: 16 } } }, { job_cluster_key: small, new_cluster: { num_workers: 1 } }]
      permissions: [{ user_name: a@b.c, level: CAN_MANAGE }]
      tasks:
        - { task_key: load, job_cluster_key: main, notebook_task: { notebook_path: load.py, base_parameters: { country: all } }, libraries: [{ pypi: { package: Pandas==2.2 } }, { whl: ./a.whl }, { jar: b.jar }] }
        - { task_key: check, condition_task: { op: EQUAL_TO, left: a, right: b } }
        - { task_key: clean, depends_on: [{ task_key: check, outcome: "false" }] }
        - { task_key: report, notebook_task: { notebook_path: r.py }, depends_on: [{ task_key: clean }] }
  schemas: { sales: { name: sales, catalog_name: main } }
${TARGETS}`;
    const { changes } = await changedBundle(old, now);
    expect(said(changes, 2).sort()).toEqual([
      "job nightly, cluster main: Spark setting spark.sql.shuffle.partitions changed: ~~8~~ → 16",
      "job nightly, cluster main: num_workers changed: ~~1~~ → 4",
      "job nightly, task clean: no longer waits for task ~~load~~",
      "job nightly, task clean: outcome of task check changed: ~~true~~ → false",
      "job nightly, task load: added to libraries: b.jar",
      "job nightly, task load: package pandas changed: ~~pandas==2.1~~ → Pandas==2.2",
      "job nightly, task load: parameter country changed: ~~de~~ → all",
      "job nightly: cluster small added",
      "job nightly: name changed: ~~Nightly~~ → Nightly run",
      "job nightly: permission a@b.c changed: ~~CAN_VIEW~~ → CAN_MANAGE",
      "job nightly: task report added",
      "job nightly: task ~~export_csv~~ removed",
      "schema sales added",
      "schema ~~raw~~ removed",
    ]);
    expect(changes.every(({ owner, box }) => owner !== "" && box !== "")).toBe(true);
    expect(changes.find(({ name }) => name === "num_workers")?.box).toBe("resources.jobs.nightly.job_clusters.main");
  });

  test("the old and the new item are one change only when there is one of each", async () => {
    const libraries = (...items: string[]) => job(`tasks: [{ task_key: t, libraries: [{ whl: a.whl }, ${items.join(", ")}] }]`);
    const pypi = (name: string) => `{ pypi: { package: "${name}" } }`;
    const words = async (old: string, now: string) => said((await changedBundle(old, now)).changes, 2).map((line) => line.replace(/^job nightly(?:, task t)?: /, ""));
    expect(await words(libraries(pypi("scikit-learn[x]==1.0")), libraries(pypi("scikit_learn[x]>=2")))).toEqual(["package scikit-learn changed: ~~scikit-learn[x]==1.0~~ → scikit_learn[x]>=2"]);
    expect(await words(libraries(pypi("a==1")), libraries(pypi("a==2"), pypi("a==3")))).toEqual(["removed from libraries: ~~a==1~~", "added to libraries: a==2", "added to libraries: a==3"]);
    expect(await words(libraries("{ whl: b-1.whl }"), libraries("{ whl: b-2.whl }"))).toEqual(["removed from libraries: ~~b-1.whl~~", "added to libraries: b-2.whl"]);

    const permissions = (...items: string[]) => job(`permissions: [{ group_name: all, level: CAN_VIEW }, ${items.join(", ")}]`);
    expect(await words(permissions("{ user_name: a@b.c, level: CAN_VIEW }"), permissions("{ user_name: a@b.c, level: IS_OWNER }", "{ user_name: d@b.c, level: CAN_VIEW }"))).toEqual([
      "permission a@b.c changed: ~~CAN_VIEW~~ → IS_OWNER",
      "added to permissions: user_name: d@b.c, level: CAN_VIEW",
    ]);
  });

  test("of a list of plain values, only what differs is said", async () => {
    const words = async (old: string, now: string) => said((await changedBundle(job(`tasks: [{ task_key: t, spark_python_task: { python_file: a.py, parameters: ${old} } }]`), job(`tasks: [{ task_key: t, spark_python_task: { python_file: a.py, parameters: ${now} } }]`))).changes, 2).map((line) => line.replace("job nightly, task t: ", ""));
    expect(await words("[--env, dev, --n, '1']", "[--env, prod, --n, '1']")).toEqual(["parameters changed: ~~dev~~ → prod"]);
    expect(await words("[a, b]", "[a, b, b, c]")).toEqual(["added to parameters: b, c"]);
    expect(await words("[a, b]", "[a]")).toEqual(["removed from parameters: ~~b~~"]);
    expect(await words("[a, b]", "[b, a]")).toEqual(["parameters changed: ~~a, b~~ → b, a"]);
  });

  test("a secret's value is never in the words", async () => {
    const secret = (value: string) => `resources: { secrets: { key: { scope: s, key: key, value: ${value} } } }\n${TARGETS}`;
    const { changes } = await changedBundle(secret("hunter-1"), secret("hunter-2"));
    expect(said(changes, 2)).toEqual(["secret key: value changed: ****"]);
    expect(JSON.stringify(changes)).not.toContain("hunter");
  });

  test("a long text starts just before the first place it differs", () => {
    const text = (word: string) => `${"a".repeat(300)} ${word} ${"b".repeat(300)}`;
    const [before, after] = shortened(text("old"), text("new"));
    expect(before).toMatch(/^…a{39} old b+…$/);
    expect(after).toMatch(/^…a{39} new b+…$/);
    expect(shortened("short", undefined)).toEqual(["short", undefined]);
    // One only added is cut at its end.
    expect(shortened(undefined, "c".repeat(200))).toEqual([undefined, `${"c".repeat(160)}…`]);
  });

  test("a block is told by its settings, whatever is in it", () => {
    expect(valueText({ quartz_cron_expression: "0 0 6 * * ?", timezone_id: "UTC" })).toBe("quartz_cron_expression: 0 0 6 * * ?, timezone_id: UTC");
    expect(valueText({ name: "p", default: "x" })).toBe("x");
    expect(valueText({ pypi: null, a: { b: [1, { c: 2 }] } })).toBe("pypi: null, a.b: 1, c: 2");
    // What is inside keeps the names of the blocks it is in.
    expect(valueText({ table: { source_table: "t", options: { keys: ["a", "b"], none: {} } } })).toBe("table.source_table: t, table.options.keys: a, b, table.options.none: {}");
    expect([null, false, 0, [], {}, ""].map(valueText)).toEqual(["null", "false", "0", "[]", "{}", '""']);
  });
});

describe("targets", () => {
  const old = `variables: { size: { default: 1 } }
${job("max_concurrent_runs: 1, tasks: [{ task_key: t, max_retries: 1 }]", "targets:\n  dev: {}\n  prod: { resources: { jobs: { nightly: { timeout_seconds: 10 } } } }\n")}`;
  const now = `variables: { size: { default: 1 } }
${job("max_concurrent_runs: 2, tasks: [{ task_key: t, max_retries: 2 }]", "targets:\n  dev: { resources: { jobs: { nightly: { max_concurrent_runs: 3 } } } }\n  prod: { resources: { jobs: { nightly: { timeout_seconds: 20 } } } }\n")}`;

  test("each target has its own changes, and the preview says where another value is", async () => {
    const [{ changes, more }, dev] = await Promise.all([changedBundle(old, now), changedBundle(old, now, { target: "dev" })]);
    expect(said(changes, 2)).toEqual([
      "job nightly: max_concurrent_runs changed: ~~1~~ → 2 (differs in dev)",
      "job nightly, task t: max_retries changed: ~~1~~ → 2",
    ]);
    expect(said(dev.changes, 2)).toEqual([
      "job nightly: max_concurrent_runs changed: ~~1~~ → 3 (differs in prod)",
      "job nightly, task t: max_retries changed: ~~1~~ → 2",
    ]);
    expect(more.map(({ target, changes }) => [target, said(changes, 2)])).toEqual([["prod", ["job nightly: timeout_seconds changed: ~~10~~ → 20 (prod only)"]]]);
  });

  test("a value still written as a variable is the same edit in the targets that fill it in", async () => {
    const named = (name: string) => `variables: { size: { description: x } }\n${job(`name: ${name}`, "targets: { dev: { variables: { size: 1 } }, prod: { variables: { size: 2 } } }\n")}`;
    const { diff, changes } = await changedBundle(named("a"), named('"b ${var.size}"'));
    expect(diff.changes.map(({ after }) => after)).toEqual(["b 1", "b 2"]);
    expect(changes).toMatchObject([{ after: "b ${var.size}", targets: ["dev", "prod"], differsIn: [] }]);
  });

  test("the words for a change that isn't in every target", () => {
    expect(onlyWords({ targets: ["dev"], differsIn: [] }, 2)).toBe("dev only");
    expect(onlyWords({ targets: ["dev", "prod"], differsIn: [] }, 2)).toBe("");
    // Every target has its own value for it.
    expect(onlyWords({ targets: [], differsIn: [] }, 2)).toBe("in no target");
    // One target to pick, which doesn't have it: as many names as targets, and not all of them.
    expect(onlyWords({ targets: ["stage"], differsIn: [], onlyRenamed: true }, 1)).toBe("stage only");
    expect(onlyWords({ targets: ["stage"], differsIn: [], onlyRenamed: true }, 0)).toBe("");
    // A bundle without targets in common has only the preview.
    expect(onlyWords({ targets: [], differsIn: [] }, 0)).toBe("");
  });

  test("two items added to one list are two places", async () => {
    const jars = (...names: string[]) => job(`tasks: [{ task_key: t, libraries: [${names.map((name) => `{ jar: ${name} }`).join(", ")}] }]`);
    const { diff } = await changedBundle(jars("a.jar"), jars("a.jar", "b.jar", "c.jar"));
    expect(scopeOf(diff, null).changes.map(({ targets, differsIn }) => [targets, differsIn])).toEqual([[["dev", "prod"], []], [["dev", "prod"], []]]);
  });
});

describe("what to check before a deploy", () => {
  const pipeline = (schema: string) => `clean: { catalog: main, schema: ${schema}, name: clean }`;
  const bundle = (schemas: string, pipelines: string) => `resources:\n  schemas: { ${schemas} }\n  pipelines: { ${pipelines} }\n${TARGETS}`;

  test("a removed schema may be deleted, and the same one under a new key may be a rename", async () => {
    const { changes } = await changedBundle(bundle("raw: { name: raw, catalog_name: main }", ""), bundle("landing: { name: raw, catalog_name: main }", ""));
    const [removed, added] = [changes.find(({ change }) => change === "removed"), changes.find(({ change }) => change === "added")];
    expect(removed?.check).toEqual({
      tag: "may be deleted",
      text: "The next deploy may delete this schema and everything in it. landing has the same settings, so this may be a rename. To keep the same schema, keep the key raw.",
      warns: "The next deploy may delete this schema and everything in it. landing has the same settings, so this may be a rename. To keep the same schema, keep the key raw.",
      places: [],
    });
    expect(added?.note).toBe("Same settings as raw.");
  });

  test("a removed schema, catalog or managed volume says that what is in it goes too, an external volume doesn't, and a recreated schema loses what is in it", async () => {
    const both = `resources:
  catalogs: { sales: { name: sales } }
  schemas: { raw: { name: raw, catalog_name: main }, moved: { name: moved, catalog_name: one } }
  volumes:
    files: { name: files, catalog_name: main, schema_name: other }
    managed: { name: managed, catalog_name: main, schema_name: other, volume_type: MANAGED }
    external: { name: external, catalog_name: main, schema_name: other, volume_type: EXTERNAL, storage_location: "s3://bucket/files" }
    unknown: { name: unknown, catalog_name: main, schema_name: other, volume_type: "\${var.not_declared}" }
${TARGETS}`;
    const { changes } = await changedBundle(both, `resources: { schemas: { moved: { name: moved, catalog_name: two } } }\n${TARGETS}`);
    expect(Object.fromEntries(changes.map(({ ownerKey, check }) => [ownerKey, check?.text]))).toEqual({
      sales: "The next deploy may delete this catalog and everything in it.",
      raw: "The next deploy may delete this schema and everything in it.",
      files: "The next deploy may delete this volume and everything in it.",
      managed: "The next deploy may delete this volume and everything in it.",
      external: "The next deploy may delete this volume.",
      unknown: "The next deploy may delete this volume.",
      moved: "The next deploy may delete and recreate this schema. Everything in it may be lost.",
    });
  });

  test("a removed catalog whose data is kept somewhere else doesn't say that the data goes (#1290)", async () => {
    const old = `resources:
  catalogs:
    own: { name: own, connection_name: "" }
    outside: { name: outside, connection_name: shop_db }
    shared: { name: shared, provider_name: partner, share_name: sales }
    moved: { name: moved, connection_name: one }
${TARGETS}`;
    const { changes } = await changedBundle(old, `resources: { catalogs: { moved: { name: moved, connection_name: two } } }\n${TARGETS}`);
    expect(Object.fromEntries(changes.map(({ ownerKey, check }) => [ownerKey, check?.text]))).toEqual({
      own: "The next deploy may delete this catalog and everything in it.",
      outside: "The next deploy may delete this catalog.",
      shared: "The next deploy may delete this catalog.",
      moved: "The next deploy may delete and recreate this catalog.",
    });
  });

  test("a removed pipeline takes its tables along only with cascade_on_destroy: true (#1290)", async () => {
    const old = `resources:
  pipelines:
    unset: { name: unset }
    kept: { name: kept, cascade_on_destroy: false }
    cascades: { name: cascades, cascade_on_destroy: true }
    unknown: { name: unknown, cascade_on_destroy: "\${var.not_declared}" }
    recreated: { name: recreated, cascade_on_destroy: true, storage: /one }
${TARGETS}`;
    const { changes } = await changedBundle(old, `resources: { pipelines: { recreated: { name: recreated, cascade_on_destroy: true, storage: /two } } }\n${TARGETS}`);
    expect(Object.fromEntries(changes.map(({ ownerKey, check }) => [ownerKey, check?.text]))).toEqual({
      unset: "The next deploy may delete this pipeline.",
      kept: "The next deploy may delete this pipeline.",
      cascades: "The next deploy may delete this pipeline and its tables.",
      unknown: "The next deploy may delete this pipeline.",
      recreated: "The next deploy may delete and recreate this pipeline.",
    });
  });

  test("a removed Lakebase project can be restored for some days, unless it is purged, and a branch or database can't", async () => {
    const old = `resources:
  postgres_projects:
    kept: { project_id: kept }
    unset: { project_id: unset, purge_on_delete: false }
    purged: { project_id: purged, purge_on_delete: true }
    unknown: { project_id: unknown, purge_on_delete: "\${var.not_declared}" }
  postgres_branches: { dev: { branch_id: dev, parent: projects/shop } }
  postgres_databases: { app: { database_id: app, parent: projects/shop/branches/production } }
  postgres_roles: { owner: { role_id: owner, parent: projects/shop/branches/production } }
${TARGETS}`;
    const { changes } = await changedBundle(old, TARGETS);
    const said = Object.fromEntries(changes.map(({ ownerKey, check }) => [ownerKey, check?.text]));
    const restored = " Databricks keeps a deleted project for some days, so it can be restored.";
    expect(said).toEqual({
      kept: `The next deploy may delete this Postgres project and everything in it.${restored}`,
      unset: `The next deploy may delete this Postgres project and everything in it.${restored}`,
      purged: "The next deploy may delete this Postgres project and everything in it.",
      unknown: "The next deploy may delete this Postgres project and everything in it.",
      dev: "The next deploy may delete this Postgres branch and everything in it.",
      app: "The next deploy may delete this Postgres database and everything in it.",
      owner: "The next deploy may delete this Postgres role.",
    });
  });

  test("one warning for several resources names only those that lose what is in them", async () => {
    const version = (value: string) => `variables: { c: { default: ${value} } }
resources:
  schemas: { raw: { name: raw, catalog_name: "\${var.c}" } }
  volumes:
    managed: { name: managed, catalog_name: "\${var.c}", schema_name: s }
    external: { name: external, catalog_name: "\${var.c}", schema_name: s, volume_type: EXTERNAL }
  registered_models: { m: { name: m, catalog_name: "\${var.c}", schema_name: s } }
${TARGETS}`;
    const { changes } = await changedBundle(version("one"), version("two"));
    const [joined] = checksOf(changes);
    expect(joinedWords(joined as JoinedCheck)).toBe("The next deploy may delete and recreate 1 schema, 2 volumes and 1 registered model. Everything in the schema and 1 volume may be lost.");
  });

  test("a setting that is the old name alone gets the line to write there", async () => {
    const { changes } = await changedBundle(bundle("raw: { name: raw, catalog_name: main }", pipeline("raw")), bundle("raw: { name: landing, catalog_name: main }", pipeline("raw")));
    const { check } = changes.find(({ renames }) => renames)!;
    expect(check?.text).toBe("clean still uses the old name. To follow the rename, write:");
    expect(check?.places).toEqual([{ box: "resources.pipelines.clean", label: "clean", location: expect.objectContaining({ version: "new", file: "databricks.yml" }), code: "schema: ${resources.schemas.raw.name}" }]);
  });

  test("a new catalog and a new name: the warning is on the one the pipeline didn't take, with its line", async () => {
    const version = (catalog: string, name: string, pipelineCatalog: string, pipelineSchema: string) => `resources:
  schemas: { raw: { catalog_name: ${catalog}, name: ${name} } }
  pipelines:
    clean:
      catalog: ${pipelineCatalog}
      schema: ${pipelineSchema}
${TARGETS}`;
    const old = version("shop", "raw", "shop", "raw");
    const checks = async (now: string) => (await changedBundle(old, now)).changes.flatMap(({ owner, renames, check }) => (check?.places.length ? [{ owner, renames, text: check.text, code: check.places[0]!.code, line: check.places[0]!.location?.line }] : []));
    const on = { owner: "resources.schemas.raw" };
    expect(await checks(version("store", "landing", "store", "raw"))).toEqual([
      { ...on, renames: true, text: expect.stringContaining("clean still uses the old name. To follow the rename, write:"), code: "schema: ${resources.schemas.raw.name}", line: 6 },
    ]);
    expect(await checks(version("store", "landing", "shop", "landing"))).toEqual([{ ...on, renames: false, text: expect.stringMatching(/clean still uses the old name\.$/), code: undefined, line: 5 }]);
    expect(await checks(version("store", "landing", "store", "landing"))).toEqual([]);
  });

  test("a longer text with the old name in it only gets its line", async () => {
    const volume = (schema: string, name: string) => `resources:
  schemas: { raw: { name: ${name}, catalog_name: main } }
  apps: { shop: { name: shop, source_code_path: ./app, resources: [{ name: t, uc_securable: { securable_full_name: main.${schema}.t, securable_type: TABLE, permission: SELECT } }] } }
${TARGETS}`;
    const { changes } = await changedBundle(volume("raw", "raw"), volume("raw", "landing"));
    const places = changes.flatMap(({ check }) => check?.places ?? []);
    for (const place of places) expect(place.code).toBeUndefined();
  });
});

describe("one edit in many places", () => {
  test("alike changes in three resources are one row, and those that came with a variable have the variable's own", async () => {
    const jobs = (retries: number, size: number) => `variables: { size: { default: ${size} } }
resources: { jobs: { ${["a", "b", "c"].map((key) => `${key}: { max_concurrent_runs: ${retries}, tasks: [{ task_key: t, new_cluster: { num_workers: "\${var.size}" } }] }`).join(", ")} } }
targets: { dev: {} }
`;
    const { changes, settings } = await changedBundle(jobs(1, 1), jobs(2, 5), { target: "dev" });
    const { folds, rest } = foldAlike(changes);
    expect(changes).toHaveLength(6);
    expect(rest).toEqual([]);
    expect(folds.map(({ list, boxes }) => [boxes.length, changeAsText(list[0]!, 1)])).toEqual([[3, "max_concurrent_runs changed: ~~1~~ → 2"]]);
    expect(settings.map((setting) => settingAsText(setting, 1))).toEqual(["variable size changed: ~~1~~ → 5, used by 3 resources"]);
  });

  test("new resources are never one row", async () => {
    const schemas = (...keys: string[]) => `resources: { schemas: { ${keys.map((key) => `${key}: { name: ${key}, catalog_name: main }`).join(", ")} } }\n${TARGETS}`;
    const { changes } = await changedBundle(schemas("a"), schemas("a", "b", "c", "d"));
    expect(foldAlike(changes)).toMatchObject({ folds: [], rest: [{}, {}, {}] });
  });
});

describe("the files the changes are written in", () => {
  let id = 0;
  const at = (file: string | undefined, variableFile?: string) =>
    ({
      id: id++,
      ...(file === undefined ? {} : { location: { file, line: 1, column: 1, version: "now" } }),
      ...(variableFile === undefined ? {} : { onlyVariables: true, variables: [{ name: "size", location: { file: variableFile, line: 1, column: 1, version: "now" } }] }),
    }) as unknown as PlacedChange;

  test("each file once, the most changed first, then by name", () => {
    expect(changedFiles([at("b.yml"), at("a.yml"), at("jobs/c.yml"), at("jobs/c.yml")])).toEqual([
      { file: "jobs/c.yml", count: 2 },
      { file: "a.yml", count: 1 },
      { file: "b.yml", count: 1 },
    ]);
  });

  test("a value from a variable counts for the file of the variable, and a change with no line for none", () => {
    expect(changedFiles([at("jobs.yml", "variables.yml"), at(undefined)])).toEqual([{ file: "variables.yml", count: 1 }]);
    expect(changedFiles([])).toEqual([]);
  });

  const inFiles = (root: string, more: Record<string, string>) => ({ "databricks.yml": `include: [${Object.keys(more).join(", ")}]\n${root}`, ...more });

  test("a fixed value that now comes from a new variable: both files", async () => {
    const bundle = (variables: string, runs: string) => inFiles(`${variables}${TARGETS}`, { "jobs.yml": `resources: { jobs: { a: { max_concurrent_runs: ${runs} } } }\n` });
    const { changes } = await changedBundle(bundle("", "1"), bundle("variables: { v: { default: 2 } }\n", '"${var.v}"'));
    expect(countEdits(changes)).toBe(1);
    expect(changedFiles(changes).map(({ file }) => file)).toEqual(["databricks.yml", "jobs.yml"]);
  });

  test("two variables in one text: the file of each", async () => {
    const bundle = (a: string, b: string) => inFiles(`variables: { a: { default: ${a} } }\nresources: { jobs: { j: { name: "\${var.a}-\${var.b}" } } }\n${TARGETS}`, { "b.yml": `variables: { b: { default: ${b} } }\n` });
    const { changes } = await changedBundle(bundle("x", "p"), bundle("y", "q"));
    expect(countEdits(changes)).toBe(2);
    expect(changedFiles(changes)).toEqual([{ file: "b.yml", count: 1 }, { file: "databricks.yml", count: 1 }]);
  });

  test("a value or a variable that a target no longer sets itself: the file it is gone from, never the one that counts now", async () => {
    const jobs = { "jobs.yml": 'variables: { v: { default: 1 } }\nresources: { jobs: { a: { max_concurrent_runs: 1, name: "${var.v}" } } }\n' };
    const bundle = (prod: string) => inFiles("targets: { dev: {}, prod: {} }\n", { ...jobs, "prod.yml": `targets: { prod: { ${prod} } }\n` });
    for (const own of ["resources: { jobs: { a: { max_concurrent_runs: 8 } } }", "variables: { v: 8 }"]) {
      const { changes } = await changedBundle(bundle(own), bundle(""), { target: "prod" });
      expect(changedFiles(changes)).toEqual([{ file: "prod.yml", count: 1 }]);
    }
  });

  test("a real comparison names the file of a removed job too", async () => {
    const { changes } = await changedBundle(job("max_concurrent_runs: 1"), TARGETS);
    expect(changedFiles(changes)).toEqual([{ file: "databricks.yml", count: changes.length }]);
  });
});

describe("files the resources name that changed", () => {
  const lines = (added: number, removed: number) => ({ added, removed });
  const task = (key: string, file: string) => `{ task_key: ${key}, notebook_task: { notebook_path: ${file} } }`;
  const bundle = (retries = 1) => `resources:
  jobs:
    nightly: { max_concurrent_runs: ${retries}, tasks: [${task("load", "src/load.py")}, ${task("again", "src/load.py")}, ${task("other", "src/other.py")}] }
    weekly: { tasks: [${task("load", "src/load.py")}] }
  apps: { shop: { name: shop, source_code_path: ./web } }
  dashboards: { sales: { display_name: s, file_path: ./sales.lvdash.json } }
${TARGETS}`;
  const load = { file: "src/load.py", change: "changed" as const, lines: lines(12, 3) };

  test("are said by name, with the lines that came and went", async () => {
    const { changes } = await changedBundle(bundle(), bundle(), {
      changedFiles: [load, { file: "web/a.js", change: "changed", lines: lines(1, 0) }, { file: "web/logo.png", change: "added" }, { file: "web/b.js", change: "removed", lines: lines(0, 4) }, { file: "sales.lvdash.json", change: "removed", lines: lines(0, 1) }],
    });
    expect(said(changes, 2)).toEqual([
      "job nightly, task load: src/load.py changed, 12 lines added, 3 removed",
      "job nightly, task again: src/load.py changed, 12 lines added, 3 removed",
      "job weekly, task load: src/load.py changed, 12 lines added, 3 removed",
      "app shop: web/ has 3 changed files, 1 line added, 4 removed: web/a.js, web/logo.png, web/b.js",
      "dashboard sales: sales.lvdash.json removed, 1 line removed",
    ]);
    expect(changes.map(({ layer }) => layer)).toEqual(Array(5).fill("code"));
    // The setting's own line was not edited.
    expect(changedFiles(changes)).toEqual([]);
    expect(filesNamed(changes).map(({ file }) => file)).toEqual(["sales.lvdash.json", "src/load.py", "web/a.js", "web/b.js", "web/logo.png"]);
  });

  test("a file is one change, however many tasks and jobs use it, and is on each of them", async () => {
    const { changes } = await changedBundle(bundle(), bundle(2), { changedFiles: [load] });
    expect(countEdits(changes)).toBe(2);
    expect([...tasksFirst(changes)].sort()).toEqual(["resources.jobs.nightly.tasks.again", "resources.jobs.nightly.tasks.load", "resources.jobs.weekly.tasks.load"]);
    expect(boxMark(changes, changes, "resources.jobs.nightly").count).toBe(2);
    expect(boxMark(changes, changes, "resources.jobs.weekly").count).toBe(1);
    expect(boxMark(changes, changes, "resources.apps.shop").count).toBe(0);
    expect(resourceLines(changes).map(({ owner, words }) => [owner, words])).toEqual([["resources.jobs.nightly", "2 changes"], ["resources.jobs.weekly", "src/load.py changed"]]);
  });

  test("a file several resources use is named as counted once, and one that only tasks of the same job use isn't", async () => {
    const { changes } = await changedBundle(bundle(), bundle(), { changedFiles: [load] });
    expect(sharedFiles(changes)).toEqual({ names: ["src/load.py"], words: "1 shared file is counted once." });
    expect(sharedFiles(changes.filter(({ owner }) => owner === "resources.jobs.nightly"))).toBeUndefined();
    expect(sharedFiles([])).toBeUndefined();

    const named = (name: string, inside = "") => changes.map((change) => ({ ...change, name, inside }));
    expect(sharedFiles([...changes, ...named("src/clean.py")])).toEqual({ names: ["src/clean.py", "src/load.py"], words: "2 shared files are each counted once." });
    expect(sharedFiles(named("dbt/", "has 2 changed files"))?.words).toBe("1 shared folder is counted once.");
    expect(sharedFiles([...changes, ...named("dbt/", "has 2 changed files")])?.words).toBe("2 shared files or folders are each counted once.");
  });

  test("the same file in three resources is one row", async () => {
    const jobs = (...keys: string[]) => `resources: { jobs: { ${keys.map((key) => `${key}: { tasks: [${task("load", "src/load.py")}] }`).join(", ")} } }\n${TARGETS}`;
    const { changes } = await changedBundle(jobs("a", "b", "c"), jobs("a", "b", "c"), { changedFiles: [load] });
    expect(foldAlike(changes)).toMatchObject({ folds: [{ boxes: ["resources.jobs.a", "resources.jobs.b", "resources.jobs.c"] }], rest: [] });
  });

  test("a setting that names another file, and that file's own change, are two", async () => {
    const jobs = (file: string) => job(`tasks: [${task("load", file)}]`);
    const { changes } = await changedBundle(jobs("src/old.py"), jobs("src/load.py"), { changedFiles: [load], target: "dev" });
    expect(said(changes, 2)).toEqual(["job nightly, task load: notebook_path changed: ~~src/old.py~~ → src/load.py", "job nightly, task load: src/load.py changed, 12 lines added, 3 removed"]);
    expect(changes.every(({ differsIn }) => differsIn.length === 0)).toBe(true);
  });

  test("what a deploy may leave out has the rule that does it, for a file, and names for a folder", async () => {
    const notes = async (files: string[], by: "gitignore" | "syncExclude" | "syncPaths" | "link" | "never") =>
      (await changedBundle(bundle(), bundle(), { changedFiles: files.map((file) => ({ file, change: "changed" })), notUploaded: () => (file) => (file === "web/a.js" ? undefined : by) })).changes.map(({ note }) => note);
    expect(await notes(["src/other.py"], "gitignore")).toEqual(["A deploy may not upload it: a Git ignore rule leaves it out."]);
    expect(await notes(["src/other.py"], "syncExclude")).toEqual(["A deploy may not upload it: sync.exclude leaves it out."]);
    expect(await notes(["src/other.py"], "syncPaths")).toEqual(["A deploy may not upload it: it is outside sync.paths."]);
    expect(await notes(["web/a.js", "web/t1.js", "web/t2.js"], "syncExclude")).toEqual(["A deploy may not upload web/t1.js and web/t2.js."]);
    expect(await notes(["web/t1.js", "web/t2.js", "web/t3.js", "web/t4.js"], "syncExclude")).toEqual(["A deploy may not upload 4 of these files."]);
    expect(await notes(["web/a.js"], "syncExclude")).toEqual([undefined]);
  });
});

describe("a variable that many resources use", () => {
  const KEYS = ["a", "b", "c", "d"];
  const bundle = (size: string, retries: number, extra = "") => `variables: { node: { default: ${size} } }
resources: { jobs: { ${KEYS.map((key) => `${key}: { ${key === "a" ? `max_concurrent_runs: ${retries}, ` : ""}job_clusters: [{ job_cluster_key: m, new_cluster: { node_type_id: "\${var.node}" } }], tasks: [{ task_key: t, job_cluster_key: m, new_cluster: { node_type_id: "\${var.node}" } }${key === "a" ? extra : ""}] }`).join(", ")} } }
targets: { dev: {} }
`;

  test("is one edit, in the counts and for its file", async () => {
    const { changes } = await changedBundle(bundle("small", 1), bundle("big", 2));
    expect(changes).toHaveLength(9);
    expect(countEdits(changes)).toBe(2);
    expect(countEdits([])).toBe(0);
    expect(changedFiles(changes)).toEqual([{ file: "databricks.yml", count: 2 }]);
  });

  test("leaves a quiet word on a box, task or cluster that nobody edited, and never hides an edit", async () => {
    const { changes } = await changedBundle(bundle("small", 1), bundle("big", 2));
    const mark = (id: string) => boxMark(changes, changes, `resources.jobs.${id}`);
    expect(mark("b")).toEqual({ count: 0, via: "via node", isNew: false, gone: false });
    expect(mark("a")).toMatchObject({ count: 1, via: "via node" });
    const cluster = mark("b.job_clusters.m");
    expect(cluster).toMatchObject({ count: 0, via: "via node" });
    expect(cluster).not.toHaveProperty("title");
    expect(markOf(changes, changes.filter(({ taskId }) => taskId === "resources.jobs.b.tasks.t"), "resources.jobs.b.tasks.t")).toMatchObject({ count: 0, via: "via node" });
  });

  test("the filter keeps what was edited, and everything when only the variable was", async () => {
    const both = (await changedBundle(bundle("small", 1), bundle("big", 2))).changes;
    expect(editedFirst(both).map(({ owner }) => owner)).toEqual(["resources.jobs.a"]);
    const { changes } = await changedBundle(bundle("small", 1), bundle("big", 1));
    expect(editedFirst(changes)).toHaveLength(8);
    expect(countEdits(changes)).toBe(1);
  });

  test("the filter in a job keeps the tasks a variable changed when only the job itself was edited", async () => {
    const text = (path: string, runs: number, retries = 1) => `variables: { p: { default: ${path} } }
resources: { jobs: { a: { max_concurrent_runs: ${runs}, tasks: [{ task_key: t, notebook_task: { notebook_path: "\${var.p}" } }, { task_key: u, max_retries: ${retries}, notebook_task: { notebook_path: ./u.py } }] } } }
targets: { dev: {} }
`;
    const tasks = async (old: string, now: string) => [...tasksFirst((await changedBundle(old, now)).changes)];
    expect(await tasks(text("./a.py", 1), text("./b.py", 2))).toEqual(["resources.jobs.a.tasks.t"]);
    expect(await tasks(text("./a.py", 1), text("./b.py", 2, 3))).toEqual(["resources.jobs.a.tasks.u"]);
  });

  test("the filter keeps all a variable changed when some of it has a warning and nothing else was edited", async () => {
    const text = (catalog: string) => `variables: { c: { default: ${catalog} } }
resources:
  schemas: { raw: { name: raw, catalog_name: "\${var.c}" } }
  jobs: { a: { tasks: [{ task_key: t, notebook_task: { notebook_path: ./a.py, base_parameters: { catalog: "\${var.c}" } } }] } }
targets: { dev: {} }
`;
    const { changes } = await changedBundle(text("shop"), text("store"));
    expect(changes.filter(({ check }) => check).map(({ owner }) => owner)).toEqual(["resources.schemas.raw"]);
    expect(editedFirst(changes).map(({ owner }) => owner).sort()).toEqual(["resources.jobs.a", "resources.schemas.raw"]);
  });

  test("a rename through a variable that leaves an old name behind is still looked at first", async () => {
    const text = (name: string, retries: number) => `variables: { n: { default: ${name} } }
resources:
  schemas: { raw: { name: "\${var.n}", catalog_name: main } }
  pipelines: { clean: { catalog: main, schema: raw } }
  jobs: { a: { max_concurrent_runs: ${retries} } }
targets: { dev: {} }
`;
    const { changes } = await changedBundle(text("raw", 1), text("landing", 2));
    expect(editedFirst(changes).map(({ owner }) => owner).sort()).toEqual(["resources.jobs.a", "resources.schemas.raw"]);
  });

  test("is one row too when each resource ends up with another text", async () => {
    const text = (env: string) => `variables: { env: { default: ${env} } }
resources: { jobs: { ${KEYS.map((key) => `${key}: { name: "${key}-\${var.env}" }`).join(", ")} } }
${TARGETS}`;
    const bundle = await changedBundle(text("one"), text("two"));
    expect(bundle.changes).toHaveLength(4);
    expect(foldAlike(bundle.changes)).toEqual({ folds: [], rest: [] });
    expect(copiedLines(bundle)).toEqual(["**Changes**", "- variable env changed: ~~one~~ → two, used by 4 resources (`databricks.yml:1`)"]);
  });

  test("never takes a fixed item in the same list with it", async () => {
    const text = (jar: string, more = "") => `variables: { j: { default: ${jar} } }
resources: { jobs: { a: { tasks: [{ task_key: t, libraries: [{ jar: "\${var.j}" }${more}] }] } } }
${TARGETS}`;
    const { changes } = await changedBundle(text("/a.jar"), text("/b.jar", ", { jar: /c.jar }"));
    expect(editedFirst(changes).map(({ after }) => after)).toEqual(["/c.jar"]);
    expect(countEdits(changes)).toBe(2);
  });

  test("is not what a new task that uses it is about", async () => {
    const text = (node: string, more = "") => `variables: { n: { default: ${node} } }
resources: { jobs: { a: { tasks: [{ task_key: t, notebook_task: { notebook_path: a.py } }${more}] } } }
${TARGETS}`;
    const { changes } = await changedBundle(text("small"), text("big", ', { task_key: u, new_cluster: { node_type_id: "${var.n}" } }'));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ whole: true, after: "u" });
    expect(changes[0]).not.toHaveProperty("variables");
  });
});

describe("a warning that one variable gives several resources", () => {
  /** Two schemas and a volume in the catalog of a variable, and whatever else is given. */
  const bundle = (catalog: string, { schemas = "", more = "", targets = "targets: { dev: {}, prod: {} }" } = {}) => `variables: { c: { default: ${catalog} } }
resources:
  schemas:
    raw: { name: raw, catalog_name: "\${var.c}" }
    clean: { name: clean, catalog_name: "\${var.c}" }
    ${schemas}
  volumes: { files: { name: files, schema_name: other, catalog_name: "\${var.c}" } }
  ${more}
${targets}
`;
  /** Each card: the resource, or all the names on it. */
  const cards = (changes: readonly PlacedChange[]) => checksOf(changes).map((check) => ("kinds" in check ? joinedWords(check, (names) => names.join(", ")) : `${check.ownerKey}: ${check.check!.text}`));

  test("one edited variable is one warning, with every resource by name", async () => {
    const { changes } = await changedBundle(bundle("shop"), bundle("store"));
    expect(cards(changes)).toEqual(["The next deploy may delete and recreate 2 schemas (raw, clean) and 1 volume (files). Everything in them may be lost."]);
    const [joined] = checksOf(changes);
    expect(joined).toMatchObject({ boxes: { length: 3 }, variables: [{ name: "c", location: { line: 1 } }], isAlike: { words: true, values: true } });
    // Each box still says it for itself.
    for (const id of ["resources.schemas.raw", "resources.schemas.clean", "resources.volumes.files"]) expect(boxMark(changes, changes, id).tag).toBe("may be recreated");
  });

  test("protected resources stop the deploy, and get a card of their own (#1213)", async () => {
    const guarded = (name: string) => `${name}: { name: ${name}, catalog_name: "\${var.c}", lifecycle: { prevent_destroy: true } }`;
    const { changes } = await changedBundle(bundle("shop", { schemas: guarded("kept") }), bundle("store", { schemas: guarded("kept") }));
    expect(cards(changes).sort()).toEqual([
      "The next deploy may delete and recreate 2 schemas (raw, clean) and 1 volume (files). Everything in them may be lost.",
      "kept: The next deploy may stop: prevent_destroy protects this schema from being deleted and recreated.",
    ]);
    expect(boxMark(changes, changes, "resources.schemas.kept").tag).toBe("deploy may stop");
    const both = { schemas: `${guarded("kept")}\n    ${guarded("too")}` };
    expect(cards((await changedBundle(bundle("shop", both), bundle("store", both))).changes)).toContain(
      "The next deploy may stop: prevent_destroy protects 2 schemas (kept, too) from being deleted and recreated.",
    );
  });

  test("an edit made by hand keeps a warning of its own, beside a variable or not", async () => {
    const extra = (catalog: string) => ({ schemas: `mine: { name: mine, catalog_name: ${catalog} }\n    mixed: { name: mixed, catalog_name: "${catalog}\${var.c}" }` });
    const { changes } = await changedBundle(bundle("shop", extra("a")), bundle("store", extra("b")));
    expect(cards(changes).sort()).toEqual([
      "The next deploy may delete and recreate 2 schemas (raw, clean) and 1 volume (files). Everything in them may be lost.",
      "mine: The next deploy may delete and recreate this schema. Everything in it may be lost.",
      "mixed: The next deploy may delete and recreate this schema. Everything in it may be lost.",
    ]);
  });

  test("a removed resource comes on its own, and an old name with what to write", async () => {
    const more = "pipelines: { p: { catalog: main, schema: old_name } }";
    const named = (name: string) => ({ schemas: `n: { name: ${name}, catalog_name: main }`, more });
    const old = bundle("shop", named("old_name")).replace("volumes: {", "volumes: { gone: { name: gone, schema_name: s, catalog_name: main },");
    const { changes } = await changedBundle(old, bundle("store", named("new_name")));
    const all = cards(changes);
    expect(all).toHaveLength(3);
    expect(all).toContain("gone: The next deploy may delete this volume and everything in it.");
    expect(all.find((card) => card.startsWith("n: "))).toContain("p still uses the old name. To follow the rename, write:");
  });

  test("a variable that leaves an old name behind is never joined: each says what to write", async () => {
    const text = (suffix: string) => `variables: { s: { default: ${suffix} } }
resources:
  schemas: { a: { name: "a\${var.s}", catalog_name: main }, b: { name: "b\${var.s}", catalog_name: main } }
  pipelines: { p: { catalog: main, schema: a_one }, q: { catalog: main, schema: b_one } }
${TARGETS}`;
    const { changes } = await changedBundle(text("_one"), text("_two"));
    const all = checksOf(changes);
    expect(all).toHaveLength(2);
    expect(all.every((check) => !("kinds" in check))).toBe(true);
  });

  test("resources the variable reaches in other targets are a warning of their own", async () => {
    const own = "targets: { dev: {}, prod: { resources: { schemas: { raw: { catalog_name: fixed } } } } }";
    const { changes } = await changedBundle(bundle("shop", { targets: own }), bundle("store", { targets: own }));
    expect(cards(changes).sort()).toEqual([
      "The next deploy may delete and recreate 1 schema (clean) and 1 volume (files). Everything in them may be lost.",
      "raw: The next deploy may delete and recreate this schema. Everything in it may be lost.",
    ]);
  });

  test("two settings of one resource are two warnings, and among others it is named once", async () => {
    const text = (value: string, others: string) => `variables: { v: { default: ${value} } }
resources: { volumes: { files: { name: files, schema_name: "\${var.v}", catalog_name: "\${var.v}" }${others} } }
${TARGETS}`;
    expect(cards((await changedBundle(text("a", ""), text("b", ""))).changes)).toHaveLength(2);
    const other = ', more: { name: more, schema_name: s, catalog_name: "\${var.v}" }';
    expect(cards((await changedBundle(text("a", other), text("b", other))).changes)).toEqual(["The next deploy may delete and recreate 2 volumes (files, more). Everything in them may be lost."]);
  });

  test("two variables are two warnings, and one with another text for each resource is still one", async () => {
    const text = (one: string, two: string) => `variables: { one: { default: ${one} }, two: { default: ${two} } }
resources:
  schemas: { a: { name: a, catalog_name: "a_\${var.one}" }, b: { name: b, catalog_name: "b_\${var.one}" }, c: { name: c, catalog_name: "\${var.two}" }, d: { name: d, catalog_name: "\${var.two}" } }
${TARGETS}`;
    const { changes } = await changedBundle(text("x", "y"), text("x2", "y2"));
    expect(cards(changes).sort()).toEqual(["The next deploy may delete and recreate 2 schemas (a, b). Everything in them may be lost.", "The next deploy may delete and recreate 2 schemas (c, d). Everything in them may be lost."]);
    expect(checksOf(changes).find((check) => "kinds" in check && check.variables![0]!.name === "one")).toMatchObject({ isAlike: { words: true, values: false } });
  });

  test("the copied text has the same warnings, with every name", async () => {
    expect(copiedLines(await changedBundle(bundle("shop"), bundle("store")))).toEqual([
      "**Check before you deploy**",
      "- variable c: catalog_name changed: ~~shop~~ → store. The next deploy may delete and recreate 2 schemas (raw and clean) and 1 volume (files). Everything in them may be lost.",
      "**Changes**",
      "- variable c changed: ~~shop~~ → store, used by 3 resources (`databricks.yml:1`)",
    ]);
  });

  test("every type of resource has a right word for several", () => {
    for (const type of [...Object.keys(RECREATE_SETTINGS), "cluster_policies", "postgres_branches"]) expect(plural(2, resourceGroupWords(type)).toLowerCase()).toBe(`2 ${type.replaceAll("_", " ")}`);
    expect([listed(["a"]), listed(["a", "b"]), listed(["a", "b", "c"])]).toEqual(["a", "a and b", "a, b and c"]);
  });
});

test("each resource on one line: the most changed first, and the only change in a few words", async () => {
  const text = (now: boolean) => `resources:
  schemas: { raw: { name: raw, catalog_name: main${now ? ", comment: new" : ""} }${now ? ", extra: { name: extra, catalog_name: main }" : ""} }
  jobs:
    one: { tasks: [{ task_key: t, notebook_task: { notebook_path: a.py } }${now ? ", { task_key: u, notebook_task: { notebook_path: a.py } }" : ""}] }
    two: { max_concurrent_runs: ${now ? 2 : 1}, job_clusters: [{ job_cluster_key: m, new_cluster: { num_workers: ${now ? 2 : 1} } }], tasks: [{ task_key: t, job_cluster_key: m, notebook_task: { notebook_path: a.py } }] }
    three: { tasks: [{ task_key: t${now ? ", libraries: [{ pypi: { package: pandas } }]" : ""}, notebook_task: { notebook_path: a.py } }] }
${TARGETS}`;
  const { changes } = await changedBundle(text(false), text(true));
  const lines = resourceLines(changes);
  expect(lines[0]).toMatchObject({ owner: "resources.jobs.two", kind: "job", words: "2 changes", first: { box: "resources.jobs.two" } });
  expect(new Map(lines.map(({ owner, words }) => [owner.split(".").at(-1), words]))).toEqual(
    new Map([["two", "2 changes"], ["one", "task u added"], ["three", "added to libraries"], ["raw", "comment"], ["extra", "added"]]),
  );
});

describe("what a change is connected to", () => {
  const bundle = (schema: string) => `resources:
  schemas: { raw: { name: ${schema}, catalog_name: main } }
  pipelines: { clean: { catalog: main, schema: "\${resources.schemas.raw.name}" } }
  jobs: { nightly: { tasks: [{ task_key: refresh, pipeline_task: { pipeline_id: "\${resources.pipelines.clean.id}" } }, { task_key: report, depends_on: [{ task_key: refresh }] }] } }
${TARGETS}`;

  test("resources further along, with the tasks that are reached", async () => {
    const { changes, diff } = await changedBundle(bundle("raw"), bundle("landing"));
    const renamed = changes.filter(({ renames }) => renames);
    expect(reachOf(renamed, diff.preview.wires, null)).toEqual([
      { box: "resources.pipelines.clean", label: "clean", kind: "pipeline", tasks: [] },
      { box: "resources.jobs.nightly", label: "nightly", kind: "job", tasks: ["refresh", "report"] },
    ]);
    expect(reachOf(renamed, diff.wires, "dev")).toHaveLength(2);
    expect(reachOf(renamed, diff.wires, "gone")).toEqual([]);
  });

  test("a mark has its count, its tag and whether the box is new or gone", async () => {
    const { changes } = await changedBundle(bundle("raw"), bundle("landing"));
    const mine = changes.filter(({ owner }) => owner === "resources.schemas.raw");
    expect(markOf(changes, mine, "resources.schemas.raw")).toEqual({ count: 1, rename: { before: "raw", after: "landing" }, isNew: false, gone: false });
    expect(markOf(changes, [], "resources.jobs.nightly")).toEqual({ count: 0, isNew: false, gone: false });
  });
});

test("the copied text has every change once, what to do, and what wasn't compared", async () => {
  const bundle = (schema: string, retries: number, warehouse: string) => `variables: { w: { default: ${warehouse} } }
resources:
  schemas: { raw: { name: ${schema}, catalog_name: main } }
  pipelines: { clean: { catalog: main, schema: raw } }
  jobs: { ${["a", "b", "c"].map((key) => `${key}: { max_concurrent_runs: ${retries}, tasks: [{ task_key: q, sql_task: { warehouse_id: "\${var.w}" } }] }`).join(", ")} }
targets: { dev: {}, prod: { resources: { jobs: { a: { timeout_seconds: ${retries} } } } } }
`;
  const shop = await changedBundle(bundle("raw", 1, "one"), bundle("landing", 2, "two"), { target: "dev", changedFiles: [{ file: "src/a.py", change: "changed" }, { file: "src/b.py", change: "removed" }] });
  expect(copiedText(shop, { target: "dev", notes: notComparedNotes(shop.diff.notAnalyzed) })).toBe(`**Changes in shop**, target dev: 5 changes in 4 resources. Compared with where your branch left main (c).

**Check before you deploy**

- schema raw: name changed: ~~raw~~ → landing (\`databricks.yml:3\`). pipeline clean (\`databricks.yml:4\`) still uses the old name. To follow the rename, write: \`schema: \${resources.schemas.raw.name}\`

**Changes**

- variable w changed: ~~one~~ → two, used by 3 resources (\`databricks.yml:1\`)
- 3 jobs (a, b and c): max_concurrent_runs changed: ~~1~~ → 2

**Target prod: 1 more change**

- job a: timeout_seconds changed: ~~1~~ → 2 (\`databricks.yml:6\`)

**Not compared**

- 2 code files changed that no resource names. Code that runs may still use them: src/a.py, ~~src/b.py~~
- Notebooks and other files may still use the old name of schema raw. Search for it there.`);
});

test("the copied text says that another target has something to check before a deploy", async () => {
  const bundle = (catalog: string) => `variables: { c: { default: dev } }
resources: { schemas: { raw: { name: raw, catalog_name: "\${var.c}" } } }
targets: { dev: {}, prod: { variables: { c: ${catalog} } } }
`;
  expect(copiedText(await changedBundle(bundle("one"), bundle("two"), { target: "dev" }), { target: "dev", noChanges: "No changes here" })).toBe(`**Changes in shop**, target dev. No changes here. Compared with where your branch left main (c).

**Target prod: 1 more change**

- schema raw: catalog_name changed: ~~one~~ → two, from variable c (\`databricks.yml:2\`). The next deploy may delete and recreate this schema. Everything in it may be lost.
- variable c changed: ~~one~~ → two, used by 1 resource (\`databricks.yml:3\`)`);
});

test("a text with several lines stays in its bullet", async () => {
  const text = (description: string) => job(`description: ${JSON.stringify(description)}`);
  const loads = await changedBundle(text("Loads sales\n# Owner\nme\n"), text("Loads sales\r\n\r\n- daily\n"));
  expect(copiedLines(loads, { notes: [{ text: "a: b\n# c", files: [] }] })).toEqual(["**Changes**", "- **job nightly**: description changed: ~~Loads sales # Owner me~~ → Loads sales - daily (`databricks.yml:1`)", "**Not compared**", "- a: b # c"]);
  expect(said((await changedBundle(text("\n"), text("x"))).changes, 2)).toEqual(['job nightly: description changed: ~~"\\n"~~ → x']);
});

describe("what a box on the overview shows", () => {
  const bundle = (schema: string, workers: number, extra = "") => `resources:
  schemas: { raw: { name: ${schema}, catalog_name: main } }
  pipelines: { clean: { catalog: main, schema: raw, name: ${workers > 1 ? "Clean" : "clean"} } }
  jobs:
    nightly:
      job_clusters: [{ job_cluster_key: main, new_cluster: { num_workers: ${workers} } }${extra}]
      tasks: [{ task_key: load, job_cluster_key: main, notebook_task: { notebook_path: a.py } }${extra ? ", { task_key: more, job_cluster_key: extra, notebook_task: { notebook_path: a.py } }" : ""}]
targets: { dev: {} }
`;

  test("a cluster inside a job is marked, and counted on the job only", async () => {
    const { changes } = await changedBundle(bundle("raw", 1), bundle("raw", 2, ", { job_cluster_key: extra, new_cluster: { num_workers: 1 } }"));
    const mark = (id: string) => boxMark(changes, changes, `resources.jobs.nightly${id}`);
    expect(mark("")).toMatchObject({ count: 3, isNew: false });
    expect(mark(".job_clusters.main")).toEqual({ count: 0, title: "Changed. Counted on nightly.", isNew: false, gone: false });
    expect(mark(".job_clusters.extra")).toEqual({ count: 0, title: "Changed. Counted on nightly.", isNew: true, gone: false });
    // Picking another kind of change takes the badge away, never the fact that the cluster is new.
    expect(boxMark(changes, [], "resources.jobs.nightly.job_clusters.extra")).toEqual({ count: 0, isNew: true, gone: false });
  });

  test("what still uses an old name says so, next to its own changes, and lists the rename", async () => {
    const { changes } = await changedBundle(bundle("raw", 1), bundle("landing", 2));
    expect(boxMark(changes, changes, "resources.pipelines.clean")).toMatchObject({ count: 1, tag: "uses old name", tagIsOnLine: true });
    const { own, oldNames } = changesOn(changes, "resources.pipelines.clean");
    expect([own, oldNames].map((list) => said(list))).toEqual([["pipeline clean: name changed: ~~clean~~ → Clean"], ["schema raw: name changed: ~~raw~~ → landing"]]);
    expect(changesOn(changes, "resources.schemas.raw").oldNames).toEqual([]);
  });

  test("the last use of a cluster removed leaves it out of the count of any other box", async () => {
    const { changes, overview } = await changedBundle(bundle("raw", 1, ", { job_cluster_key: extra, new_cluster: { num_workers: 1 } }"), bundle("raw", 1));
    expect([...overview.gone]).toEqual(["resources.jobs.nightly.job_clusters.extra"]);
    expect(boxMark(changes, changes, "resources.jobs.nightly.job_clusters.extra")).toMatchObject({ count: 0, gone: true });
    expect(boxMark(changes, changes, "resources.jobs.nightly")).toMatchObject({ count: 2, gone: false });
  });
});

test("a permission that goes from a group to a service principal of the same name is one taken away and one given", async () => {
  const permissions = (who: string, level: string) => job(`permissions: [{ ${who}: ops, level: ${level} }]`);
  const rows = async (old: string, now: string) => said((await changedBundle(old, now)).changes, 2);
  expect(await rows(permissions("group_name", "CAN_VIEW"), permissions("service_principal_name", "CAN_VIEW"))).toEqual([
    "job nightly: removed from permissions: ~~group_name: ops, level: CAN_VIEW~~",
    "job nightly: added to permissions: service_principal_name: ops, level: CAN_VIEW",
  ]);
  expect(await rows(permissions("group_name", "CAN_VIEW"), permissions("group_name", "CAN_MANAGE"))).toEqual(["job nightly: permission ops changed: ~~CAN_VIEW~~ → CAN_MANAGE"]);
});

test("a list whose order counts is told as a whole, in both versions", async () => {
  const task = (list: string) => job(`tasks: [{ task_key: t, spark_python_task: { python_file: a.py, parameters: ${list} } }]`);
  const words = async (old: string, now: string) => said((await changedBundle(task(old), task(now))).changes, 2);
  const row = (text: string) => [`job nightly, task t: parameters changed: ${text}`];
  expect(await words("[--mode, fast]", "[fast, --mode]")).toEqual(row("~~--mode, fast~~ → fast, --mode"));
  expect(await words("[--mode, fast]", "[fast, --mode, --verbose]")).toEqual(row("~~--mode, fast~~ → fast, --mode, --verbose"));
  expect(await words("[-v, a]", "[-v, -v, a]")).toEqual(row("~~-v, a~~ → -v, -v, a"));
  expect(await words("[--mode, fast]", "[slow, --mode]")).toEqual(row("~~--mode, fast~~ → slow, --mode"));
  expect(await words("[a, b]", "[b]")).toEqual(row("~~a, b~~ → b"));
});

test("an environment with a cluster's name marks the job, not the cluster", async () => {
  const text = (dependency: string, workers = 1) => job(`job_clusters: [{ job_cluster_key: shared, new_cluster: { num_workers: ${workers} } }], environments: [{ environment_key: shared, spec: { dependencies: [${dependency}] } }], tasks: [{ task_key: t, job_cluster_key: shared, notebook_task: { notebook_path: n } }]`);
  const cluster = "resources.jobs.nightly.job_clusters.shared";
  const { changes } = await changedBundle(text("a==1"), text("a==2"));
  expect(changes.map(({ box, whereKind, where }) => [box, whereKind, where])).toEqual([["resources.jobs.nightly", "environment", "shared"]]);
  expect(changesOn(changes, cluster).own).toEqual([]);
  expect(boxMark(changes, changes, cluster)).toMatchObject({ count: 0, isNew: false, gone: false });
  expect((await changedBundle(text("a==1"), text("a==1", 2))).changes.map(({ box }) => box)).toEqual([cluster]);
});

test("a removed task, or a removed cluster, is followed to what used it, and an added one to what uses it now", async () => {
  const [one, both] = [
    job("tasks: [{ task_key: b, notebook_task: { notebook_path: n } }]"),
    job("job_clusters: [{ job_cluster_key: c, new_cluster: { num_workers: 1 } }], tasks: [{ task_key: a, notebook_task: { notebook_path: n } }, { task_key: b, job_cluster_key: c, depends_on: [{ task_key: a }], notebook_task: { notebook_path: n } }]"),
  ];
  for (const [old, now] of [[both, one], [one, both]] as const) {
    const { changes, diff } = await changedBundle(old, now, { target: "dev" });
    const whole = changes.filter(({ form }) => form === "whole");
    expect(whole).toHaveLength(2);
    for (const change of whole) expect(reachOf([change], diff.wires, "dev", true)).toMatchObject([{ label: "nightly", tasks: ["b"] }]);
  }
});

test("each target's change opens its own line", async () => {
  const text = (value: number) => `resources:
  jobs:
    a: { max_concurrent_runs: ${value} }
targets:
  dev: {}
  prod:
    resources: { jobs: { a: { max_concurrent_runs: ${value} } } }
`;
  const at = async (target: string) => (await changedBundle(text(2), text(3), { target })).changes.map(({ location, differsIn, targets }) => [location?.line, differsIn, targets]);
  expect(await at("dev")).toEqual([[3, [], ["dev", "prod"]]]);
  expect(await at("prod")).toEqual([[7, [], ["dev", "prod"]]]);
});

test.each([null, "dev"])("a secret in a name is in no word, drawing or copied text, and its task is still joined (target %s)", async (target) => {
  const bundle = (secret: string) => `variables: { key: { default: ${secret}, sensitive: true } }
resources:
  jobs:
    nightly:
      name: ${secret}
      tasks: [{ task_key: "${secret}", notebook_task: { notebook_path: n } }, { task_key: b, depends_on: [{ task_key: "${secret}" }], notebook_task: { notebook_path: n } }]
    other: { tasks: [{ task_key: "t-\${var.key}", notebook_task: { notebook_path: n } }, { task_key: c, depends_on: [{ task_key: "t-\${var.key}" }], notebook_task: { notebook_path: n } }] }
${TARGETS}`;
  const secret = await changedBundle(bundle("sentinel-old"), bundle("sentinel-new"), { target });
  const { diff, drawn, changes, graph, overview } = secret;
  const text = copiedText(secret, { target });
  expect(JSON.stringify([diff, drawn, changes, graph, text, [...overview.links], overview.overview])).not.toMatch(/sentinel/);
  const tasks = changes.filter(({ whole, taskId }) => whole && taskId?.startsWith("resources.jobs.nightly."));
  expect(tasks.map(({ change }) => change)).toEqual(["removed", "added"]);
  // Shown as stars, with a number for the second one, or the two tasks would be one box.
  expect(tasks.map(({ taskId }) => taskId!.split(".").at(-1))).toEqual(["****", "****(2)"]);
  expect(text).toContain("\\*\\*\\*\\*(2)");
  expect(text).not.toContain("****");
  for (const { taskId, change } of tasks) {
    expect(graph.graph.nodes.map(({ id }) => id)).toContain(taskId);
    const wait = graph.graph.edges.find(({ source, target: to }) => source === taskId && to === "resources.jobs.nightly.tasks.b");
    expect(wait && graph.stateOf(wait.id)).toBe(change);
  }
});

test("a task with a secret in its name is never the same box as another task", async () => {
  const bundle = (retries: number) => `variables: { a: { default: sentinel-a, sensitive: true }, b: { default: sentinel-b, sensitive: true } }
resources:
  jobs:
    nightly:
      tasks:
${["\${var.a}", "\${var.b}", "\${var.a}2", "\${var.a}_2", "\${var.a}\${var.b}", "\${var.b}\${var.a}", "hidden_1", "hidden_2"].map((key) => `        - { task_key: "${key}", max_retries: ${retries}, notebook_task: { notebook_path: n } }`).join("\n")}
${TARGETS}`;
  const { changes, graph } = await changedBundle(bundle(1), bundle(2));
  expect(new Set(changes.map(({ taskId }) => taskId)).size).toBe(8);
  expect(graph.graph.nodes.filter(({ nodeType }) => nodeType === "task")).toHaveLength(8);
  expect(JSON.stringify([changes, graph.graph])).not.toContain("sentinel");
});

describe("a cluster only the old version has", () => {
  const job = (name: string, compute: string, clusters = "") => `    ${name}:
${clusters}      tasks: [{ task_key: load, ${compute}, notebook_task: { notebook_path: a.py } }]
`;
  const shared = "      job_clusters: [{ job_cluster_key: main, new_cluster: { num_workers: 1 } }]\n";
  const old = `resources:
  clusters: { own: { cluster_name: own, num_workers: 1 } }
  jobs:
${job("gone_job", "job_cluster_key: main", shared)}${job("kept_job", "job_cluster_key: main", shared)}${job("task_job", "new_cluster: { num_workers: 1 }")}${job("idle_job", "job_cluster_key: main", shared)}`;
  const now = `resources:
  jobs:
${job("kept_job", "environment_key: e")}${job("task_job", "environment_key: e")}${job("idle_job", "environment_key: e", shared)}`;

  test("says a job's cluster is part of the job, and only the bundle's own one may be deleted", async () => {
    const { overview, changes } = await changedBundle(old, now);
    const items = overview.overview.groups.flatMap(({ items }) => items).filter(({ id, kind }) => kind === "cluster" && overview.gone.has(id));
    expect(Object.fromEntries(items.map((item) => [`${item.definedIn?.replace("resources.jobs.", "") ?? "bundle"}/${item.label}`, goneSentence(item, overview.gone)]))).toEqual({
      "bundle/own": "Only in the old version.",
      "gone_job/main": "Part of gone_job, which was removed. Not a separate cluster.",
      "kept_job/main": "No longer used by kept_job. Part of the job, not a separate cluster.",
      "task_job/load": "No longer used by task_job. Part of the job, not a separate cluster.",
      "idle_job/main": "No longer used by idle_job. Part of the job, not a separate cluster.",
    });
    expect(changes.filter(({ check }) => check?.tag === "may be deleted").map(({ owner }) => owner).sort()).toEqual(["resources.clusters.own", "resources.jobs.gone_job"]);
  });
});

describe("a resource that only follows another one (#1232)", () => {
  const bundle = (catalog: string, volumes: string[], text = catalog) => `variables: { c: { default: ${catalog} } }
resources:
  schemas: { raw: { name: raw, catalog_name: "${text}", comment: ${catalog} } }
  volumes: { ${volumes.map((key) => `${key}: { name: ${key}, catalog_name: "\${resources.schemas.raw.catalog_name}", schema_name: raw }`).join(", ")} }
targets: { dev: {}, prod: {} }
`;

  test("is told, with what it follows, and is no edit", async () => {
    const follows = await changedBundle(bundle("one", ["files"]), bundle("two", ["files"]));
    const { changes } = follows;
    expect(countEdits(changes)).toBe(2);
    expect(copiedLines(follows, { settings: [] })).toEqual([
      "**Check before you deploy**",
      "- schema raw: catalog_name changed: ~~one~~ → two (`databricks.yml:3`). The next deploy may delete and recreate this schema. Everything in it may be lost.",
      "- volume files: catalog_name changed: ~~one~~ → two, from schema raw (`databricks.yml:4`). The next deploy may delete and recreate this volume. Everything in it may be lost.",
      "**Changes**",
      "- **schema raw**: comment changed: ~~one~~ → two (`databricks.yml:3`)",
    ]);
    const files = changes.filter(({ owner }) => owner === "resources.volumes.files");
    expect(markOf(changes, files, "resources.volumes.files")).toEqual({ count: 0, via: "via raw", tag: "may be recreated", isNew: false, gone: false });
    expect(changedFiles(changes)).toEqual([{ file: "databricks.yml", count: 2 }]);
    // Among what to look at first, beside the edits.
    expect(editedFirst(changes)).toEqual(changes);
  });

  test("several of them are one warning", async () => {
    const follows = await changedBundle(bundle("one", ["a", "b", "d"]), bundle("two", ["a", "b", "d"]));
    expect(checksOf(follows.changes)).toMatchObject([{ owner: "resources.schemas.raw" }, { cause: "schema raw", variables: [], does: "mayBeRecreated", isAlike: { words: true, values: true }, boxes: ["resources.volumes.a", "resources.volumes.b", "resources.volumes.d"] }]);
    expect(copiedLines(follows)).toContain("- schema raw: catalog_name changed: ~~one~~ → two. The next deploy may delete and recreate 3 volumes (a, b and d). Everything in them may be lost.");
  });

  test("with an edited variable behind all of it, there is one warning for the variable", async () => {
    const { changes } = await changedBundle(bundle("one", ["a", "b"], "${var.c}"), bundle("two", ["a", "b"], "${var.c}"));
    expect(checksOf(changes)).toMatchObject([{ cause: "variable c", variables: [{ name: "c" }], kinds: [{ kind: "schema", resources: [{ ownerKey: "raw" }] }, { kind: "volume", resources: [{ ownerKey: "a" }, { ownerKey: "b" }] }] }]);
  });
});
