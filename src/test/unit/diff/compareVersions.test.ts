import { describe, expect, test } from "@jest/globals";
import { parse } from "yaml";
import { BundleDiffSchema, type BundleChange } from "../../../bundle/diff/bundleDiff.js";
import { compareVersions, type VersionsToCompare, type VersionToCompare } from "../../../bundle/diff/compareVersions.js";
import { compareValues, sameValue } from "../../../bundle/diff/compareValues.js";
import { withHiddenValues } from "../../../bundle/diff/hiddenValues.js";
import { VariableFiller } from "../../../bundle/diff/resolvedResources.js";
import { WrittenBundle } from "../../../bundle/diff/writtenBundle.js";
import { signedOutConfig } from "../../signedOutCli.js";

type Files = Record<string, string> | string;

function version(name: "old" | "new", given: Files): VersionToCompare {
  const files = typeof given === "string" ? { "databricks.yml": given } : given;
  const written = new WrittenBundle(name, Object.entries(files).map(([file, text]) => ({ file, text })), (text, target) => String(new VariableFiller(config, target).text(text)));
  const config = withHiddenValues(signedOutConfig(Object.values(files)), written);
  return { config, written, warnings: [] };
}
function compare(old: Files, now: Files, more: Partial<VersionsToCompare> = {}) {
  const result = compareVersions({ old: version("old", old), new: version("new", now), cliVersion: "v1.33.0", ...more });
  BundleDiffSchema.parse({ schemaVersion: 1, status: "compared", base: { commit: "c" }, ...result });
  return result;
}
const settingOf = ({ path }: BundleChange) => path.map((part) => (typeof part === "string" ? part : `[${part.value}]`)).join(".");
/** `~ name: one > two` for each change. */
const lines = (changes: readonly BundleChange[]) =>
  changes.map((each) => `${{ added: "+", removed: "-", changed: "~" }[each.change]} ${settingOf(each) || each.resource.key}: ${[each.before, each.after].filter((value) => value !== undefined).map((value) => (typeof value === "object" ? JSON.stringify(value) : value)).join(" > ")}`);

const TARGETS = "targets: { dev: {}, prod: {} }\n";
const changed = (...files: string[]) => files.map((file) => ({ file, change: "changed" as const }));
const job = (settings: string, more = TARGETS) => `resources:\n  jobs:\n    a:\n${settings.split("\n").map((line) => `      ${line}`).join("\n")}\n${more}`;

describe("the part of a job a change belongs to", () => {
  test("a task, a dependency between tasks, shared compute, and the job itself", () => {
    const { changes } = compare(
      job("name: one\njob_clusters: [{ job_cluster_key: k, new_cluster: { num_workers: 1 } }]\ntasks:\n  - task_key: load\n  - task_key: clean\n    max_retries: 1"),
      job("name: two\njob_clusters: [{ job_cluster_key: k, new_cluster: { num_workers: 2 } }]\ntasks:\n  - task_key: load\n  - task_key: clean\n    max_retries: 2\n    depends_on: [{ task_key: load }]"),
    );
    expect(Object.fromEntries(changes.map((change) => [settingOf(change), change.jobPart]))).toEqual({
      name: { kind: "job" },
      "job_clusters.[k].new_cluster.num_workers": { kind: "shared", list: "job_clusters", name: "k" },
      "tasks.[clean].max_retries": { kind: "task", task: "clean" },
      "tasks.[clean].depends_on.[load]": { kind: "edge", from: "load", to: "clean" },
    });
  });

  test("the outcome a dependency waits for belongs to the same edge", () => {
    const waits = (outcome: string) => job(`tasks:\n  - task_key: check\n  - task_key: go\n    depends_on: [{ task_key: check, outcome: "${outcome}" }]`);
    const [change] = compare(waits("true"), waits("false")).changes;
    expect(change).toMatchObject({ change: "changed", jobPart: { kind: "edge", from: "check", to: "go" }, before: "true", after: "false" });
  });
});

describe("what counts as a change", () => {
  test("list items with a name are matched by it, whatever their order", () => {
    const tasks = (...items: string[]) => job(`tasks: [${items.join(", ")}]`);
    expect(compare(tasks("{ task_key: a }", "{ task_key: b }"), tasks("{ task_key: b }", "{ task_key: a }")).changes).toEqual([]);
  });

  test("list items without a name are added or removed as a whole", () => {
    const libraries = (...items: string[]) => job(`tasks: [{ task_key: t, libraries: [${items.join(", ")}] }]`);
    const pandas = '{ pypi: { package: "pandas==1" } }';
    const numpy = '{ pypi: { package: "numpy" } }';
    expect(lines(compare(libraries(numpy, pandas), libraries('{ pypi: { package: "pandas==2" } }', numpy)).changes)).toEqual([
      '- tasks.[t].libraries: {"pypi":{"package":"pandas==1"}}',
      '+ tasks.[t].libraries: {"pypi":{"package":"pandas==2"}}',
    ]);
    expect(compare(libraries(numpy, pandas), libraries(pandas, numpy)).changes).toEqual([]);
    expect(compare(libraries(numpy), libraries(numpy, numpy)).changes).toHaveLength(1);
  });

  test("a list entry that is empty now, as while it is typed, and one that is a plain value (#1352)", () => {
    const waits = (list: string) => job(`tasks:\n  - task_key: load\n  - task_key: go\n    depends_on: ${list}`);
    expect(lines(compare(waits("[{ task_key: load }]"), waits("[null]")).changes)).toEqual(['~ tasks.[go].depends_on: [{"task_key":"load"}] > [null]']);
    expect(() => compare(waits("[null]"), waits("[{ task_key: load }]"))).not.toThrow();
    const libraries = (list: string) => job(`tasks: [{ task_key: t, libraries: ${list} }]`);
    for (const now of ["[null]", "[0]", "[a.whl]", "[[a.whl]]"]) {
      expect(lines(compare(libraries("[{ whl: a.whl }]"), libraries(now)).changes).join("\n")).toContain('tasks.[t].libraries: [{"whl":"a.whl"}] > ');
      expect(() => compare(libraries(now), libraries("[{ whl: a.whl }]"))).not.toThrow();
    }
  });

  test("a schedule replaced by a trigger is one removed and one added, without a warning", () => {
    const { changes } = compare(job("schedule: { quartz_cron_expression: 0 0 1 * * ?, timezone_id: UTC }"), job("trigger: { periodic: { interval: 1, unit: DAYS } }"));
    expect(changes.map(({ change, path: parts, warning }) => [change, parts, warning])).toEqual([["removed", ["schedule"], undefined], ["added", ["trigger"], undefined]]);
  });

  test("a number and the same number as text are one value, and an empty setting is no setting", () => {
    expect(compare(job("timeout_seconds: 1200"), job('timeout_seconds: "1200"\nschedule:')).changes).toEqual([]);
  });

  test("a job that runs code from a Git repository keeps its paths", () => {
    const text = job("git_source: { git_url: u, git_provider: gitHub, git_branch: main }\ntasks: [{ task_key: t, notebook_task: { notebook_path: src/n } }]");
    expect(compare({ "databricks.yml": text }, { "databricks.yml": TARGETS, "resources/a.yml": text.replace(TARGETS, "") }).changes).toEqual([]);
  });

  test("a package's file moves with its YAML, a package's name doesn't", () => {
    const environment = (...dependencies: string[]) => job(`environments: [{ environment_key: e, spec: { dependencies: [${dependencies.join(", ")}] } }]`, "");
    const from = { "databricks.yml": TARGETS, "resources/a.yml": environment("../dist/x.whl", "-r ../req.txt", "pandas") };
    const to = { "databricks.yml": TARGETS, "a.yml": environment("./dist/x.whl", "-r ./req.txt", "pandas") };
    expect(compare(from, to).changes).toEqual([]);
  });

  test("resources with names every object has", () => {
    const named = (key: string, name: string) => `resources: { jobs: { ${key}: { name: ${name} } } }\n${TARGETS}`;
    for (const key of ["constructor", "toString", "hasOwnProperty"]) expect(lines(compare(named(key, "one"), named(key, "two")).changes)).toEqual(["~ name: one > two"]);
    expect(lines(compare(TARGETS, named("constructor", "one")).changes)).toEqual(["+ constructor: "]);
  });
});

describe("what the CLI fills in or renames by itself", () => {
  const schedule = (more = "") => `schedule: { quartz_cron_expression: 0 0 1 * * ?, timezone_id: UTC${more} }`;
  const one = (type: string, settings: string) => `resources: { ${type}: { a: { ${settings} } } }\n${TARGETS}`;

  test("a default written down or taken out is no change", () => {
    const pairs: [string, string][] = [
      [job("name: n"), job("name: n\nmax_concurrent_runs: 1\nqueue: { enabled: true }")],
      [job(schedule()), job(schedule(", pause_status: UNPAUSED"))],
      [one("sql_warehouses", "name: w"), one("sql_warehouses", 'name: w, auto_stop_mins: "120"')],
    ];
    for (const [without, written] of pairs) {
      expect(compare(without, written).changes).toEqual([]);
      expect(compare(written, without).changes).toEqual([]);
    }
  });

  test("a default that replaces another value, or comes with its block, is a change", () => {
    expect(lines(compare(job("max_concurrent_runs: 5"), job("max_concurrent_runs: 1")).changes)).toEqual(["~ max_concurrent_runs: 5 > 1"]);
    expect(lines(compare(job("max_concurrent_runs: 5"), job("name: n")).changes)).toEqual(["- max_concurrent_runs: 5", "+ name: n"]);
    expect(lines(compare(job("name: n"), job(`name: n\n${schedule(", pause_status: UNPAUSED")}`)).changes)).toHaveLength(1);
    expect(lines(compare(job("name: n"), job("name: n\nqueue: { enabled: false }")).changes)).toEqual(['+ queue: {"enabled":false}']);
  });

  test("a schedule switched on in a development target is a change there, since the mode pauses it", () => {
    const targets = (dev: string, more = "") => `${more}targets: { dev: ${dev}, live: { mode: production }, prod: {} }\n`;
    const written = (more: string) => compare(job(schedule(), more), job(schedule(", pause_status: UNPAUSED"), more)).changes.map((change) => change.targets);
    expect(written(targets("{ mode: development }"))).toEqual([["dev"]]);
    expect(written(targets("{ presets: { trigger_pause_status: PAUSED } }"))).toEqual([["dev"]]);
    expect(written(targets("{ presets: { name_prefix: x } }"))).toEqual([]);
    expect(written(targets("{}", "presets: { trigger_pause_status: PAUSED }\n"))).toEqual([["dev", "live", "prod"]]);
    // With no target in common, any target's mode counts.
    const renamed = (mode: string) => compare(job(schedule(), `targets: { dev: { mode: ${mode} } }\n`), job(schedule(", pause_status: UNPAUSED"), "targets: { test: {} }\n")).preview.changes;
    expect(renamed("development")).toHaveLength(1);
    expect(renamed("production")).toEqual([]);
  });

  test("a task's code from Git counts only when the job had a Git source before", () => {
    const git = "git_source: { git_url: u, git_provider: gitHub, git_branch: main }\n";
    const task = (source = "") => `tasks: [{ task_key: t, for_each_task: { inputs: "[1]", task: { task_key: i, notebook_task: { notebook_path: n${source} } } } }]`;
    expect(compare(job(git + task()), job(git + task(", source: GIT"))).changes).toEqual([]);
    expect(lines(compare(job(task()), job(git + task(", source: GIT"))).changes)).toContain("+ tasks.[t].for_each_task.task.notebook_task.source: GIT");
    expect(compare(job(git + task()), job(git + task(", source: WORKSPACE"))).changes).toHaveLength(1);
  });

  test("a job cluster without workers is a change next to autoscaling", () => {
    const cluster = (settings: string) => job(`job_clusters: [{ job_cluster_key: k, new_cluster: { spark_version: "15"${settings} } }]`);
    expect(compare(cluster(""), cluster(", num_workers: 0")).changes).toEqual([]);
    expect(lines(compare(cluster(", autoscale: { max_workers: 2 }"), cluster(", num_workers: 0")).changes)).toContain("+ job_clusters.[k].new_cluster.num_workers: 0");
  });

  test("served_models moved to served_entities shows only what else changed, on the line it is written", () => {
    const old = (settings: string) => `resources:\n  model_serving_endpoints:\n    a:\n      config:\n        served_models:\n          - name: x\n            model_name: c.s.m\n${settings}${TARGETS}`;
    const now = (settings: string) => old(settings).replace("served_models", "served_entities").replaceAll("model_name", "entity_name").replaceAll("model_version", "entity_version");
    const version1 = '            model_version: "1"\n';
    expect(compare(old(version1), now(version1)).changes).toEqual([]);
    expect(compare(now(version1), old(version1)).changes).toEqual([]);
    const show = (from: string, to: string) => compare(from, to).changes.map((change) => [lines([change])[0], change.location?.version, change.location?.line]);
    expect(show(old(version1), now(""))).toEqual([["- config.served_entities.[x].entity_version: 1", "old", 8]]);
    expect(show(now(""), old(version1))).toEqual([["+ config.served_entities.[x].entity_version: 1", "new", 8]]);
    expect(show(old(version1), old(version1.replace("1", "2")))).toEqual([["~ config.served_models.[x].model_version: 1 > 2", "new", 8]]);
    // The CLI loses a `true` here, so the new name does switch it on.
    const burst = "            burst_scaling_enabled: true\n";
    expect(show(old(burst), now(burst))).toEqual([["+ config.served_entities.[x].burst_scaling_enabled: true", "new", 8]]);
    // Not a block: left as it is.
    expect(lines(compare(one("model_serving_endpoints", "config: { served_models: [x] }"), one("model_serving_endpoints", "config: { served_entities: [x] }")).changes)).toEqual([]);
  });
});

describe("a target's own settings", () => {
  const withDev = (base: string, dev: string, type = "jobs") => `resources: { ${type}: { a: ${base} } }\ntargets: { dev: { resources: { ${type}: { a: ${dev} } } }, prod: {} }\n`;

  test("a change every target has is one entry, another value in one target is its own", () => {
    const { changes } = compare(withDev("{ name: one, description: x }", "{ name: dev }"), withDev("{ name: two, description: y }", "{ name: dev }"));
    expect(changes.map((change) => [settingOf(change), change.targets])).toEqual([
      ["description", ["dev", "prod"]],
      ["name", ["prod"]],
    ]);
  });

  test("the line is the target's own when the setting is written there", () => {
    const base = job("name: one", "targets:\n  dev:\n    resources:\n      jobs:\n        a:\n          name: dev\n  prod: {}\n");
    const { changes } = compare(base, base.replace("name: dev", "name: dev2").replace("name: one", "name: two"));
    expect(changes.map(({ targets, location }) => [targets, location?.line])).toEqual([[["dev"], 10], [["prod"], 4]]);
  });

  test("permissions keep the higher level for one group", () => {
    const base = "{ permissions: [{ group_name: g, level: CAN_VIEW }] }";
    const withLevel = (level: string) => withDev(base, `{ permissions: [{ group_name: g, level: ${level} }] }`);
    expect(compare(withLevel("CAN_VIEW"), `resources: { jobs: { a: ${base} } }\n${TARGETS}`).changes).toEqual([]);
    expect(compare(`resources: { jobs: { a: ${base} } }\n${TARGETS}`, withLevel("CAN_MANAGE")).changes.map(({ targets }) => targets)).toEqual([["dev"], ["dev"]]);
  });

  test("a privilege granted again is not a change", () => {
    const grants = "{ grants: [{ principal: p, privileges: [SELECT] }] }";
    expect(compare(`resources: { schemas: { a: ${grants} } }\n${TARGETS}`, withDev(grants, grants, "schemas")).changes).toEqual([]);
  });

  test("an app's resource is replaced, a pipeline's default cluster is joined", () => {
    const app = withDev('{ resources: [{ name: r, description: d, secret: { key: k } }] }', "{ resources: [{ name: r, job: { id: 1 } }] }", "apps");
    expect(lines(compare(app.replace("description: d, ", ""), app).changes)).toEqual(["+ resources.[r].description: d"]);
    expect(compare(app.replace("description: d, ", ""), app).changes[0]!.targets).toEqual(["prod"]);
    const pipeline = (label: string) => withDev("{ clusters: [{ num_workers: 1 }] }", `{ clusters: [{ ${label}node_type_id: n }] }`, "pipelines");
    expect(compare(pipeline("label: default, "), pipeline("")).changes).toEqual([]);
  });

  test("an instance pool decides a cluster's machine", () => {
    const cluster = (settings: string) => job(`tasks: [{ task_key: t, new_cluster: { ${settings} } }]`);
    const pool = "instance_pool_id: p, aws_attributes: { instance_profile_arn: i, zone_id: ";
    expect(compare(cluster(`${pool}a }, node_type_id: x`), cluster(`${pool}b }`)).changes).toEqual([]);
    expect(compare(cluster("num_workers: 1"), cluster("num_workers: 1, driver_instance_pool_id: p")).changes).toEqual([]);
  });

  test("no target in common: only the preview is compared, and each target is listed", () => {
    const { targets, changes, preview, notAnalyzed, settings } = compare(job("name: one", "targets: { dev: {} }\n"), job("name: two", "targets: { test: {} }\n"));
    expect(targets).toEqual([]);
    expect(changes).toEqual([]);
    expect(preview.changes).toMatchObject([{ change: "changed", targets: [] }]);
    expect([notAnalyzed, settings]).toEqual([[], []]);
    expect(preview.settings).toMatchObject([{ change: "removed", path: ["targets", "dev"] }, { change: "added", path: ["targets", "test"] }]);
  });
});

describe("a resource that is gone and a new one", () => {
  const jobs = (all: Record<string, string>, more = TARGETS) => `resources: { jobs: { ${Object.entries(all).map(([key, settings]) => `${key}: { ${settings} }`).join(", ")} } }\n${more}`;
  const twins = (old: string, now: string) => compare(old, now).changes.map(({ resource, sameSettingsAs }) => [resource.key, sameSettingsAs]);

  test("each names the other when their settings are the very same", () => {
    expect(twins(jobs({ a: "name: x, tasks: [{ task_key: t }]" }), jobs({ b: "tasks: [{ task_key: t }], name: x" }))).toEqual([["a", "b"], ["b", "a"]]);
  });

  test("not when a setting differs, when two could be meant, or when there is nothing in them", () => {
    expect(twins(jobs({ a: "name: x" }), jobs({ b: "name: y" }))).toEqual([["a", undefined], ["b", undefined]]);
    expect(twins(jobs({ a: "name: x" }), jobs({ b: "name: x", c: "name: x" }))).toEqual([["a", undefined], ["b", undefined], ["c", undefined]]);
    expect(twins(jobs({ a: "" }), jobs({ b: "" }))).toEqual([["a", undefined], ["b", undefined]]);
  });

  test("not when they differ in one of the targets", () => {
    const prod = "targets: { dev: {}, prod: { resources: { jobs: { b: { max_concurrent_runs: 9 } } } } }\n";
    const { changes, preview } = compare(jobs({ a: "name: x" }), jobs({ b: "name: x" }, prod));
    expect(changes.map(({ resource, targets, sameSettingsAs }) => [resource.key, targets, sameSettingsAs])).toEqual([["a", ["dev", "prod"], undefined], ["b", ["dev", "prod"], undefined]]);
    expect(preview.changes.map(({ sameSettingsAs }) => sameSettingsAs)).toEqual(["b", "a"]);
  });
});

describe("the structural preview", () => {
  const workers = (shared: number, prod: number, dev = "{}") =>
    `resources: { jobs: { a: { name: x, max_concurrent_runs: ${shared} } } }\ntargets:\n  dev: ${dev}\n  prod: { resources: { jobs: { a: { max_concurrent_runs: ${prod} } } } }\n`;
  const found = (changes: readonly BundleChange[]) => changes.map(({ before, after, targets }) => [before, after, targets]);

  test("has its own changes, with the values no target changes", () => {
    const { changes, preview } = compare(workers(2, 10), workers(3, 20));
    expect(found(preview.changes)).toEqual([[2, 3, []]]);
    expect(found(changes)).toEqual([[2, 3, ["dev"]], [10, 20, ["prod"]]]);
  });

  test("a change every target hides is in the preview alone, and a target's own change is not in it", () => {
    const own = "{ resources: { jobs: { a: { max_concurrent_runs: 7 } } } }";
    const hidden = compare(workers(2, 10, own), workers(3, 10, own));
    expect([found(hidden.preview.changes), hidden.changes]).toEqual([[[2, 3, []]], []]);
    const only = compare(workers(2, 10), workers(2, 20));
    expect([only.preview.changes, found(only.changes)]).toEqual([[], [[10, 20, ["prod"]]]]);
  });

  test("a variable has its default there, and the value each target sets in the targets", () => {
    const bundle = (shared: string, prod: string) => `variables: { v: { default: ${shared} } }\nresources: { jobs: { a: { name: "x-\${var.v}" } } }\ntargets: { dev: {}, prod: { variables: { v: ${prod} } } }\n`;
    const { changes, preview } = compare(bundle("one", "live"), bundle("two", "live"));
    expect(preview.changes).toMatchObject([{ before: "x-one", after: "x-two", variables: [{ name: "v" }] }]);
    expect(found(changes)).toEqual([["x-one", "x-two", ["dev"]]]);
  });

  test("a secret only a target writes down is hidden in the preview too", () => {
    const bundle = (name: string) => `resources: { jobs: { a: { name: ${name} } }, secrets: { s: { scope: k, key: s } } }\ntargets: { dev: { resources: { secrets: { s: { value: ${name}-key } } } } }\n`;
    const text = JSON.stringify(compare(bundle("token"), bundle("token").replace("name: token ", "name: token-key ")).preview.changes);
    expect(text).toContain("valueHidden");
    expect(text).not.toContain("token-key");
  });
});

describe("variables", () => {
  const withVariables = (name: string, variables: string) => `variables:\n${variables}\n${job(`name: ${name}`)}`;

  test("a change made by a variable names it and the line it is set on", () => {
    const { changes } = compare(withVariables("${var.x}", "  x:\n    default: one"), withVariables("${var.x}", "  x:\n    default: two"));
    expect(changes).toMatchObject([{ before: "one", after: "two", location: { file: "databricks.yml", line: 7 }, variables: [{ name: "x", location: { line: 3 } }] }]);
  });

  test("through another variable, only the one that changed is named", () => {
    const text = (value: string) => withVariables("job ${var.x}", `  x: { default: "\${var.y}!" }\n  y: { default: ${value} }`);
    const [change] = compare(text("one"), text("two")).changes;
    expect(change).toMatchObject({ before: "job one!", after: "job two!", variables: [{ name: "y" }] });
  });

  test("a variable two types of resource use is one change on each", () => {
    const text = (value: string) => `variables: { c: { default: ${value} } }\nresources:\n  schemas: { s: { catalog_name: "\${var.c}" } }\n  volumes: { v: { catalog_name: "\${var.c}" } }\n${TARGETS}`;
    expect(compare(text("one"), text("two")).changes).toMatchObject([
      { resource: { type: "schemas" }, path: ["catalog_name"], variables: [{ name: "c" }] },
      { resource: { type: "volumes" }, path: ["catalog_name"], variables: [{ name: "c" }] },
    ]);
  });

  test("variables that lead back to themselves stay as written", () => {
    expect(compare(withVariables("one", '  x: { default: "${var.x}" }'), withVariables("${var.x}", '  x: { default: "${var.x}" }')).changes).toMatchObject([{ after: "${var.x}" }]);
  });

  test("a value only a signed-in CLI knows is listed, not guessed", () => {
    const lookup = "  w: { lookup: { warehouse: one } }";
    const { changes, notAnalyzed } = compare(withVariables("${var.w}", lookup), withVariables("${var.w}", lookup.replace("one", "two")));
    expect(changes).toMatchObject([{ change: "changed", variables: [{ name: "w" }] }]);
    expect(notAnalyzed).toEqual([{ code: "needsSignIn", reference: "${var.w}", resources: [{ type: "jobs", key: "a" }] }]);
  });
});

describe("secrets", () => {
  const withSecret = (value: string | undefined, more = "") => `resources:\n  secrets:\n    s: { name: n${value === undefined ? "" : `, value: ${value}`} }\n${more}${TARGETS}`;

  test("a new value is a change without its values", () => {
    const { changes } = compare(withSecret("hunter1"), withSecret("hunter2"));
    expect(changes).toMatchObject([{ change: "changed", path: ["value"], valueHidden: true }]);
    expect(JSON.stringify(changes)).not.toContain("hunter");
  });

  test("a secret without a value is no change, though the CLI prints one", () => {
    const { changes, notAnalyzed } = compare(withSecret(undefined), withSecret(undefined));
    expect({ changes, notAnalyzed }).toEqual({ changes: [], notAnalyzed: [] });
  });

  test("its value is hidden everywhere else too", () => {
    const withJob = (value: string) => withSecret(value, `  jobs: { a: { tags: { t: "x-${value}" } } }\n`);
    const result = compare(withJob("hunter1"), withJob("hunter2"));
    expect(result.changes.map(({ resource, valueHidden }) => [resource.type, valueHidden])).toEqual([["secrets", true], ["jobs", true]]);
    expect(JSON.stringify(result)).not.toContain("hunter");
  });

  test("so is a variable marked sensitive", () => {
    const text = (value: string) => `variables: { pw: { default: ${value}, sensitive: true } }\n${job("name: j-${var.pw}")}`;
    const result = compare(text("hunter1"), text("hunter2"));
    expect(result.changes).toMatchObject([{ valueHidden: true, variables: [{ name: "pw" }] }]);
    expect(JSON.stringify(result)).not.toContain("hunter");
  });

  test.each([
    ["marked now, and no longer used", ["{ default: hunter1 }", "${var.pw}"], ["{ default: other, sensitive: true }", "plain"]],
    ["marked now, with its default taken out", ["{ default: hunter1 }", "${var.pw}"], ["{ sensitive: true }", "${var.pw}-x"]],
    ["no longer marked, and used now", ["{ default: other, sensitive: true }", "plain"], ["{ default: hunter2 }", "${var.pw}"]],
  ] as [string, [string, string], [string, string]][])("a variable only one version marks as sensitive is one in both: %s", (_, before, after) => {
    const [old, now] = [before, after].map(([variable, name]) => `variables: { pw: ${variable} }\n${job(`name: "${name}"`)}`) as [string, string];
    const result = compare(old, now);
    expect(result.changes).toMatchObject([{ path: ["name"], valueHidden: true }]);
    expect(JSON.stringify(result)).not.toContain("hunter");
  });

  const NAME = (name: string) => `resources: { jobs: { a: { name: "${name}" } } }\n${TARGETS}`;
  test.each([
    ["with a variable in a part of its block", `variables: { env: { default: dev }, db: { default: { url: "db://\${var.env}/hunter1" } } }\n${NAME("${var.db.url}")}`, `variables: { env: { default: dev }, db: { type: complex, sensitive: true } }\n${NAME("plain")}`],
    ["whose block only names another variable", `variables: { pw: { default: hunter1 }, db: { default: { user: app, password: "\${var.pw}" } } }\n${NAME("${var.db.password}")}`, `variables: { pw: { default: none }, db: { type: complex, sensitive: true } }\n${NAME("plain")}`],
    ["with the bundle's name in it, in a setting of the bundle", `bundle: { name: shop }\nvariables: { tok: { default: "\${bundle.name}-hunter1" } }\npresets: { tags: { k: "\${var.tok}" } }\n${NAME("a")}`, `bundle: { name: shop }\nvariables: { tok: { default: "\${bundle.name}-hunter2", sensitive: true } }\npresets: { tags: { k: plain } }\n${NAME("a")}`],
    ["under another name, with a variable in it", `variables: { env: { default: dev }, tok: { default: "\${var.env}-hunter1", sensitive: true } }\n${NAME("a")}`, `variables: { env: { default: dev }, api: { default: "\${var.env}-hunter1" } }\n${NAME("${var.api}")}`],
  ])("the value of a sensitive variable is hidden however it is written: %s", (_, old, now) => {
    const result = compare(old, now);
    expect([...result.changes, ...result.settings].length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain("hunter");
  });

  test("a yes or no is no secret, and never hides another one", () => {
    const at = (flag: boolean, sensitive: boolean) => `variables: { flag: { default: ${flag}, sensitive: ${sensitive} } }\nresources: { jobs: { a: { tasks: [{ task_key: t, disable_auto_optimization: ${flag} }] } } }\n${TARGETS}`;
    for (const sensitive of [true, false]) {
      const { changes, settings } = compare(at(true, sensitive), at(false, true));
      expect(changes).toMatchObject([{ path: ["tasks", { value: "t" }, "disable_auto_optimization"], before: true, after: false }]);
      expect(settings.find(({ path }) => path[2] === "default")).toMatchObject({ valueHidden: true });
    }
  });

  test("a secret whose value comes from a sensitive variable", () => {
    const text = (value: string) => `variables: { pw: { default: ${value}, sensitive: true } }\n${withSecret('"${var.pw}"')}`;
    expect(compare(text("hunter1"), text("hunter2")).changes).toMatchObject([{ resource: { type: "secrets" }, valueHidden: true, variables: [{ name: "pw" }] }]);
    expect(compare(text("hunter1"), text("hunter1")).changes).toEqual([]);
  });

  test("a value given only at deploy is listed", () => {
    const text = `variables: { pw: {} }\n${withSecret('"${var.pw}"')}`;
    expect(compare(text, text)).toMatchObject({ changes: [], notAnalyzed: [{ code: "secretValue", resource: { type: "secrets", key: "s" } }] });
  });

  test("a CLI warning that quotes one is not repeated", () => {
    const now = { ...version("new", withSecret("hunter2")), warnings: [{ severity: "warning" as const, message: "odd value hunter2" }] };
    expect(JSON.stringify(compare(withSecret("hunter1"), withSecret("hunter1"), { new: now as VersionToCompare }))).not.toContain("hunter");
  });
});

describe("what a deployment may do", () => {
  test("a renamed schema was created again only before v1.27.0", () => {
    const schema = (name: string) => `resources: { schemas: { s: { name: ${name}, catalog_name: c } } }\n${TARGETS}`;
    const warning = (cliVersion: string | undefined) => compare(schema("one"), schema("two"), { cliVersion }).changes[0]!.warning;
    expect([warning("v1.26.0"), warning("v1.27.0"), warning(undefined)]).toEqual(["mayBeRecreated", undefined, undefined]);
  });

  // Each case was deployed on CLI v1.33.0, 2026-12-24: the refused ones twice, with the same error.
  describe("a resource that prevent_destroy protects (#1213, live)", () => {
    const GUARDED = ", lifecycle: { prevent_destroy: true }";
    const guard = (value: string) => `, lifecycle: { prevent_destroy: ${value} }`;
    const bundle = (resources: string) => `variables: { keep: { default: true }, unset: {} }\nresources: ${resources}\n${TARGETS}`;
    const volume = (schema: string, more = "") => bundle(`{ volumes: { v: { name: v, catalog_name: c, schema_name: ${schema}${more} } } }`);
    const schema = (catalog: string, more = "") => bundle(`{ schemas: { s: { name: s, catalog_name: ${catalog}${more} } } }`);
    const warnings = (before: string, after: string) => compare(before, after).changes.flatMap(({ warning }) => warning ?? []);

    test.each<[string, string, string, string[]]>([
      ["a volume stays protected: the deploy stops", volume("a", GUARDED), volume("b", GUARDED), ["mayStopDeploy"]],
      ["a schema stays protected: the deploy stops", schema("a", GUARDED), schema("b", GUARDED), ["mayStopDeploy"]],
      ["the guard is added in the same change: the deploy stops", volume("a"), volume("b", GUARDED), ["mayStopDeploy"]],
      ["the guard is removed in the same change: recreated", volume("a", GUARDED), volume("b"), ["mayBeRecreated"]],
      ["the guard is switched off in the same change: recreated", volume("a", GUARDED), volume("b", guard("false")), ["mayBeRecreated"]],
      ["the guard is off: recreated", volume("a", guard("false")), volume("b", guard("false")), ["mayBeRecreated"]],
      ["no guard: recreated", volume("a"), volume("b"), ["mayBeRecreated"]],
      ["a guard written as text", volume("a", guard('"true"')), volume("b", guard('"true"')), ["mayStopDeploy"]],
      ["the resource is taken out with its guard: deleted", volume("a", GUARDED), bundle("{}"), ["mayBeDeleted"]],
      ["near miss: a change that only updates the volume", volume("a", GUARDED), volume("a", `${GUARDED}, comment: x`), []],
      ["near miss: only the guard changes", volume("a"), volume("a", GUARDED), []],
      ["a guard from a variable", volume("a", guard('"${var.keep}"')), volume("b", guard('"${var.keep}"')), ["mayStopDeploy"]],
      ["near miss: a guard from a variable with no value may be off", volume("a", guard('"${var.unset}"')), volume("b", guard('"${var.unset}"')), ["mayBeRecreated"]],
    ])("%s", (_name, before, after, expected) => expect(warnings(before, after)).toEqual(expected));
  });

  // What the CLI does with these, and many more, is asked of it in `recreatedByReference.integration.test.ts`.
  describe("a resource that takes a value from another one (#1232)", () => {
    const REFERS = 'name: v, catalog_name: "${resources.schemas.s.catalog_name}", schema_name: "${resources.schemas.s.name}"';
    const bundle = (schema: string, volume = REFERS, more = "") => `${more}resources:\n  schemas: { s: { ${schema} } }\n  volumes:\n    v: { ${volume} }\n${TARGETS}`;
    const told = (before: string, after: string, more?: Partial<VersionsToCompare>) => compare(before, after, more).changes.filter(({ resource }) => resource.type !== "schemas");

    test("has the old and new value, the line that refers to it, and which resource is behind it", () => {
      expect(told(bundle("name: s, catalog_name: one"), bundle("name: s, catalog_name: two"))).toEqual([
        {
          resource: { type: "volumes", key: "v" }, layer: "names", change: "changed", path: ["catalog_name"], before: "one", after: "two",
          follows: { type: "schemas", key: "s" }, warning: "mayBeRecreated", contents: "lost", targets: ["dev", "prod"], location: { version: "new", file: "databricks.yml", line: 4, column: 19 },
        },
      ]);
    });

    test("an edited variable behind the other resource is behind this one too", () => {
      const at = (catalog: string) => bundle('name: s, catalog_name: "${var.c}"', REFERS, `variables: { c: { default: ${catalog} } }\n`);
      expect(told(at("one"), at("two"))).toMatchObject([{ path: ["catalog_name"], onlyVariables: true, variables: [{ name: "c", location: { line: 1 } }], follows: { key: "s" } }]);
    });

    test("one target only", () => {
      const at = (catalog: string) => bundle("name: s, catalog_name: one").replace("prod: {}", `prod: { resources: { schemas: { s: { catalog_name: ${catalog} } } } }`);
      expect(told(at("two"), at("three"))).toMatchObject([{ before: "two", after: "three", targets: ["prod"], warning: "mayBeRecreated" }]);
    });

    test("what the CLI only knows at a deploy has no old and new value", () => {
      const at = (id: string) => `resources:\n  postgres_projects: { p: { project_id: ${id} } }\n  postgres_branches: { b: { branch_id: dev, parent: "\${resources.postgres_projects.p.id}" } }\n${TARGETS}`;
      const [, branch] = compare(at("one"), at("two")).changes;
      expect(branch).toMatchObject({ resource: { type: "postgres_branches" }, path: ["parent"], follows: { type: "postgres_projects", key: "p" }, warning: "mayBeRecreated" });
      expect(branch).not.toHaveProperty("before");
      expect(branch).not.toHaveProperty("after");
    });

    test("the resource named is the one that changed, not one in between", () => {
      const at = (catalog: string) => `resources:\n  schemas:\n    a: { name: a, catalog_name: ${catalog} }\n    b: { name: b, catalog_name: "\${resources.schemas.a.catalog_name}" }\n  volumes: { v: { name: v, catalog_name: "\${resources.schemas.b.catalog_name}", schema_name: b } }\n${TARGETS}`;
      expect(compare(at("one"), at("two")).changes.map(({ resource, follows }) => [resource.key, follows?.key])).toEqual([["a", undefined], ["b", "a"], ["v", "a"]]);
    });

    test("not a setting that only updates the resource, nor one that was edited too, which is told as an edit", () => {
      const commented = (schema: string, volume: string) => bundle(schema, `name: v, catalog_name: ${volume}, schema_name: x, comment: "\${resources.schemas.s.catalog_name}"`);
      expect(told(commented("name: s, catalog_name: one", "c"), commented("name: s, catalog_name: two", "c"))).toEqual([]);
      for (const written of ["two", "three"]) {
        const [edited, ...others] = told(bundle("name: s, catalog_name: one"), bundle("name: s, catalog_name: two", REFERS.replace("${resources.schemas.s.catalog_name}", written)));
        expect(edited).toMatchObject({ path: ["catalog_name"], after: written, warning: "mayBeRecreated" });
        expect([edited!.follows, others]).toEqual([undefined, []]);
      }
    });

    test("a guard on it stops the deploy", () => {
      const guarded = `${REFERS}, lifecycle: { prevent_destroy: true }`;
      expect(told(bundle("name: s, catalog_name: one", guarded), bundle("name: s, catalog_name: two", guarded))).toMatchObject([{ warning: "mayStopDeploy" }]);
    });

    test.each(["id", "catalog_name"])("resources that take their %s from each other, or from one that isn't there, end nowhere", (field) => {
      const from = (key: string) => `catalog_name: "\${resources.schemas.${key}.${field}}"`;
      const circle = (more: string) => `resources:\n  schemas:\n    a: { name: a, ${from("b")}${more} }\n    b: { name: b, ${from("a")} }\n    c: { name: c, ${from("gone")} }\n    d: { name: d, ${from("d")} }\n${TARGETS}`;
      expect(compare(circle(""), circle(", comment: x")).changes).toMatchObject([{ path: ["comment"] }]);
    });

    test("each reference is followed once, however often it is written", () => {
      const twice = (key: string) => `"\${resources.schemas.${key}.catalog_name}\${resources.schemas.${key}.catalog_name}"`;
      const others = Array.from({ length: 40 }, (_, index) => `    s${index + 1}: { name: n, catalog_name: ${twice(`s${index}`)} }`).join("\n");
      const at = (catalog: string) => `resources:\n  schemas:\n    s0: { name: n, catalog_name: ${catalog} }\n${others}\n${TARGETS}`;
      expect(compare(at("one"), at("two")).changes.filter(({ follows }) => follows?.key === "s0")).toHaveLength(40);
    });

    test("no value of a secret in it", () => {
      const at = (value: string) => `resources:\n  secrets: { k: { name: k, catalog_name: c, schema_name: s, value: ${value} } }\n  schemas: { s: { name: s, catalog_name: ${value} } }\n  volumes: { v: { ${REFERS} } }\n${TARGETS}`;
      const result = compare(at("hunter1"), at("hunter2"));
      expect(result.changes.filter(({ resource }) => resource.type === "volumes")).toMatchObject([{ valueHidden: true }]);
      expect(JSON.stringify(result)).not.toContain("hunter");
    });
  });

  describe("a set of materialized features is created again", () => {
    const set = (...features: string[]) => `resources: { materialization_sets: { s: { materialized_features: [${features.join(", ")}] } } }\n${TARGETS}`;
    const one = (more = "") => `{ feature_name: c.s.one${more} }`;
    const two = "{ feature_name: c.s.two }";
    const offline = ", offline_store_config: { catalog_name: c }";
    const trigger = ", external_trigger: {}";
    const STREAMED = ", streaming_mode: { mode: RTM }";
    const WARNED = "mayBeRecreated";
    test.each<[string, string, string, string[], (string | undefined)[], string?]>([
      ["when a setting leaves a feature that stays", set(one(", budget_policy_id: b")), set(one()), ["- materialized_features.[c.s.one].budget_policy_id"], [WARNED]],
      ["when a feature is added", set(one()), set(two, one()), ["+ materialized_features.[c.s.two]"], [WARNED]],
      ["not when a feature is removed", set(one(), two), set(two), ["- materialized_features.[c.s.one]"], [undefined]],
      ["not when they only change places", set(one(), two), set(two, one()), [], []],
      ["not when a feature gets an offline store", set(one()), set(one(offline)), ["+ materialized_features.[c.s.one].offline_store_config"], [undefined]],
      ["when a feature loses its offline store", set(one(offline)), set(one()), ["- materialized_features.[c.s.one].offline_store_config"], [WARNED]],
      ["when a block without settings is added", set(one()), set(one(trigger)), ["+ materialized_features.[c.s.one].external_trigger"], [WARNED]],
      ["not when one of two entries for a feature gets an offline store", set(one(), one(STREAMED)), set(one(offline), one(STREAMED)), ["- materialized_features", "+ materialized_features"], [undefined, undefined]],
      ["not when one of two entries for a feature is removed", set(one(), one(STREAMED)), set(one(STREAMED)), ["- materialized_features"], [undefined]],
      ["when one of two entries for a feature loses a setting", set(one(", budget_policy_id: b"), one(STREAMED)), set(one(), one(STREAMED)), ["- materialized_features", "+ materialized_features"], [WARNED, WARNED]],
      ["not for that block before v1.33.0", set(one()), set(one(trigger)), ["+ materialized_features.[c.s.one].external_trigger"], [undefined], "v1.32.0"],
    ])("%s", (_, before, after, rows, warnings, cliVersion = "v1.33.0") => {
      const { changes } = compare(before, after, { cliVersion });
      expect(changes.map((change) => `${{ added: "+", removed: "-", changed: "~" }[change.change]} ${settingOf(change)}`)).toEqual(rows);
      expect(changes.map(({ warning }) => warning)).toEqual(warnings);
    });
  });

  // Each asked of Databricks CLI v1.33.0 (#1137).
  test.each<[string, string, string, string, string | undefined]>([
    ["a pipeline's ingestion taken out as a whole", "pipelines", "name: p, ingestion_definition: { objects: [] , connector_type: CDC }", "name: p", "mayBeRecreated"],
    ["one setting of that ingestion", "pipelines", "name: p, ingestion_definition: { connector_type: CDC }", "name: p, ingestion_definition: { connector_type: QUERY_BASED }", undefined],
    ["a serving endpoint's config added as a whole", "model_serving_endpoints", "name: e", "name: e, config: { served_entities: [{ name: a, entity_name: m }] }", "mayBeRecreated"],
    ["one more model in that config", "model_serving_endpoints", "name: e, config: { served_entities: [{ name: a }] }", "name: e, config: { served_entities: [{ name: a }, { name: b }] }", undefined],
    ["an empty text added", "catalogs", "name: c", 'name: c, storage_root: ""', undefined],
    ["an empty text taken out", "catalogs", 'name: c, storage_root: ""', "name: c", undefined],
    ["a text that becomes empty", "catalogs", "name: c, storage_root: s3://x", 'name: c, storage_root: ""', "mayBeRecreated"],
    ["a secret scope's kind taken out", "secret_scopes", "name: s, backend_type: DATABRICKS", "name: s", "mayBeRecreated"],
  ])("%s", (_, type, before, after, warning) => {
    const bundle = (body: string) => `resources: { ${type}: { x: { ${body} } } }\n${TARGETS}`;
    expect(compare(bundle(before), bundle(after), { cliVersion: "v1.33.0" }).changes.map((change) => change.warning)).toEqual([warning]);
  });

  test("a type nobody tested gives no warning", () => {
    const text = `resources: { brand_new: { x: { name: n } } }\n${TARGETS}`;
    expect(compare(text, TARGETS).changes).toEqual([expect.not.objectContaining({ warning: expect.anything() })]);
    expect(compare(text.replace("brand_new", "volumes"), TARGETS).changes).toMatchObject([{ warning: "mayBeDeleted" }]);
  });
});

describe("what is not compared is listed", () => {
  test("a CLI warning in both versions once, an error's note not at all", () => {
    const warnings = [
      { severity: "warning" as const, message: "unknown field: nme", path: "resources\\a.yml", line: 3, column: 5 },
      { severity: "error" as const, message: "no such target" },
    ];
    const [old, now] = (["old", "new"] as const).map((name) => ({ ...version(name, TARGETS), warnings: warnings as unknown as VersionToCompare["warnings"] }));
    expect(compare(TARGETS, TARGETS, { old: old!, new: now! }).notAnalyzed).toEqual([
      { code: "cliWarning", message: "unknown field: nme", versions: ["old", "new"], location: { version: "new", file: "resources/a.yml", line: 3, column: 5 } },
    ]);
  });

  test("the bundle's Python code, in either section it can be written in", () => {
    const python = 'python: { resources: ["resources:load", "more.jobs:load"], mutators: ["change:all"] }\n';
    const named = ["change.py", "more/jobs.py", "resources/__init__.py", "src/resources/a/b.py"];
    const others = ["jobs.py", "resources.txt", "resources2.py"];
    const files = changed(...named, ...others);
    for (const section of [python, `experimental: { ${python.trim()} }\n`]) {
      expect(compare(TARGETS, `${TARGETS}${section}`, { changedFiles: files }).notAnalyzed).toEqual([
        { code: "pythonCode", changedFiles: named, versions: ["new"] },
        { code: "codeFiles", files: changed("jobs.py", "resources2.py") },
      ]);
    }
    expect(compare(TARGETS, `${TARGETS}python: { resources: ["--output=x:y", 3] }\n`, { changedFiles: changed("x.py") }).notAnalyzed).toMatchObject([
      { code: "pythonCode", changedFiles: [] },
      { code: "codeFiles" },
    ]);
  });

  test("changed code files that no resource names, but no other file", () => {
    const code = ["a.ipynb", "etl/b.SQL", "init.sh", "sales.lvdash.json"];
    expect(compare(TARGETS, TARGETS, { changedFiles: changed("README.md", ...code, "other/x.js", "package.json") }).notAnalyzed).toEqual([{ code: "codeFiles", files: changed(...code) }]);
    expect(compare(TARGETS, TARGETS, { changedFiles: changed("README.md", "../beside/x.py") }).notAnalyzed).toEqual([]);
  });

  test("files left out come first", () => {
    expect(compare(TARGETS, TARGETS, { leftOut: [{ file: "me.yml", reason: "ignoredByGit" }] }).notAnalyzed).toEqual([{ code: "file", file: "me.yml", reason: "ignoredByGit" }]);
  });
});

describe("values that look alike as text", () => {
  const VALUES: unknown[] = [undefined, null, "", "undefined", "null", 0, false];
  const same = () => false;

  test("missing, null, empty and the words for them are all different, both ways, and each equals itself", () => {
    for (const before of VALUES) {
      for (const after of VALUES) {
        const isOne = before === after;
        expect([before, after, compareValues(before, after, same).length]).toEqual([before, after, isOne ? 0 : 1]);
        expect([before, after, sameValue({ a: before }, { a: after }, "", same)]).toEqual([before, after, isOne]);
      }
    }
    expect(compareValues([null], [null], same)).toEqual([]);
    // The rule for a reference and the name it stands for is never asked about nothing.
    expect(sameValue(undefined, "undefined", "", (a, b) => String(a) === String(b))).toBe(false);
    expect(sameValue(1200, "1200", "", same)).toBe(true);
  });

  test("a description that is the word undefined, added and removed", () => {
    expect(lines(compare(job("name: n"), job('name: n\ndescription: "undefined"')).changes)).toEqual(["+ description: undefined"]);
    expect(lines(compare(job('name: n\ndescription: "undefined"'), job("name: n")).changes)).toEqual(["- description: undefined"]);
  });
});

test("a name that a variable holds as a number names the same task, cluster and environment", () => {
  const settings = (path: string, workers: number, wheel: string) =>
    job(
      `job_clusters: [{ job_cluster_key: "\${var.k}", new_cluster: { num_workers: ${workers} } }]
environments: [{ environment_key: "\${var.k}", spec: { dependencies: [${wheel}] } }]
tasks:
  - { task_key: "\${var.k}", job_cluster_key: "\${var.k}", notebook_task: { notebook_path: ${path} } }
  - { task_key: next, environment_key: "\${var.k}", depends_on: [{ task_key: "\${var.k}" }], notebook_task: { notebook_path: n } }`,
      `variables: { k: { default: 123 } }\n${TARGETS}`,
    );
  const { changes, wires } = compare(settings("one", 1, "a"), settings("two", 2, "b"));
  expect(changes.map((change) => [settingOf(change), change.jobPart])).toEqual([
    ["job_clusters.[123].new_cluster.num_workers", { kind: "shared", list: "job_clusters", name: "123" }],
    ["environments.[123].spec.dependencies", { kind: "shared", list: "environments", name: "123" }],
    ["tasks.[123].notebook_task.notebook_path", { kind: "task", task: "123" }],
  ]);
  expect(wires.map(({ from, to, kind }) => [from.part, to.part, kind].map((part) => (typeof part === "object" ? Object.values(part).at(-1) : part)).join(" "))).toEqual([
    "123 123 uses",
    "123 next runsAfter",
    "123 next uses",
  ]);
  // Another setting keeps the kind of value it has.
  const retries = (value: number) => job('max_concurrent_runs: "${var.r}"', `variables: { r: { default: ${value} } }\n${TARGETS}`);
  expect(compare(retries(2), retries(3)).changes).toMatchObject([{ before: 2, after: 3 }]);
});

describe("a list that is written but empty", () => {
  test("its last item is removed as from any list, and the first one added", () => {
    const [none, empty, one] = [job("name: n"), job("name: n\ntasks: []"), job("name: n\ntasks: [{ task_key: t, max_retries: 1 }]")];
    for (const without of [none, empty]) {
      expect(compare(one, without).changes).toMatchObject([{ change: "removed", path: ["tasks", { key: "task_key", value: "t" }], jobPart: { kind: "task", task: "t" }, layer: "addedOrRemoved", location: { version: "old" } }]);
      expect(compare(without, one).changes).toMatchObject([{ change: "added", path: ["tasks", { key: "task_key", value: "t" }], location: { version: "new" } }]);
    }
  });

  test("a pipeline's last wheel is a package, not code", () => {
    const pipeline = (libraries: string) => `resources: { pipelines: { p: { name: p, libraries: ${libraries} } } }\n${TARGETS}`;
    expect(compare(pipeline("[{ whl: a.whl }]"), pipeline("[]")).changes).toMatchObject([{ change: "removed", listItem: true, layer: "compute", before: { whl: "a.whl" } }]);
  });
});

test("a bundle whose own mode is development changes the defaults too, unless the target says otherwise", () => {
  const before = (more: string) => job("schedule: { quartz_cron_expression: 0 0 1 * * ?, timezone_id: UTC }", more);
  const after = (more: string) => job("schedule: { quartz_cron_expression: 0 0 1 * * ?, timezone_id: UTC, pause_status: UNPAUSED }\nmax_concurrent_runs: 1", more);
  const found = (more: string) => {
    const { changes, preview } = compare(before(more), after(more));
    return [changes.map((change) => [settingOf(change), change.targets]), preview.changes.length];
  };
  const both = (...targets: string[]) => [["max_concurrent_runs", targets], ["schedule.pause_status", targets]];
  const root = "bundle: { name: b, mode: development }\n";
  const [everywhere, inDev, nowhere] = [both("dev", "prod"), both("dev"), []];
  const sorted = ([changes, preview]: unknown[]) => [[...(changes as unknown[][])].sort(), preview];
  expect(sorted(found(root + TARGETS))).toEqual([everywhere, 2]);
  expect(sorted(found(`${root}targets: { dev: {}, prod: { mode: production } }\n`))).toEqual([inDev, 2]);
  expect(sorted(found(`${root}targets: { dev: { bundle: { mode: development } }, prod: { bundle: { mode: production } } }\n`))).toEqual([inDev, 2]);
  expect(sorted(found(`bundle: { name: b, mode: production }\n${TARGETS}`))).toEqual([nowhere, 0]);
});

test("the same change written in two places keeps each target's own line", () => {
  const text = (value: number) => `variables: { r: { default: ${value} } }
${job(`max_concurrent_runs: ${value}`, "")}targets:
  dev: {}
  prod:
    resources: { jobs: { a: { max_concurrent_runs: ${value} } } }
`;
  const [change, ...others] = compare(text(2), text(3)).changes;
  expect(others).toEqual([]);
  expect(change).toMatchObject({ targets: ["dev", "prod"], location: { version: "new", line: 5 }, writtenAt: [{ targets: ["prod"], location: { version: "new", line: 9 } }] });
  const gone = compare(text(2), text(2).replaceAll(/ +max_concurrent_runs: 2\n/g, "").replace("max_concurrent_runs: 2 ", ""));
  expect(gone.changes.filter(({ change: kind }) => kind === "removed")).toMatchObject([{ targets: ["dev", "prod"], location: { version: "old", line: 5 }, writtenAt: [{ targets: ["prod"], location: { version: "old", line: 9 } }] }]);
});

describe("changed files the resources name", () => {
  type File = NonNullable<VersionsToCompare["changedFiles"]>[number];
  const files = (...names: (string | File)[]): File[] => names.map((file) => (typeof file === "string" ? { file, change: "changed" } : file));
  const added = (file: string): File => ({ file, change: "added" });
  const removed = (file: string): File => ({ file, change: "removed" });
  const text = (resources: string) => `resources: { ${resources} }\n${TARGETS}`;
  const compared = (resources: string, changedFiles: File[], now = resources, more: Partial<VersionsToCompare> = {}) => compare(text(resources), text(now), { changedFiles, ...more });
  /** `jobs.a tasks.[t].notebook_task.notebook_path: src/n.py = src/n.py` for each setting with changed files behind it. */
  const uses = ({ changes }: ReturnType<typeof compare>) =>
    changes.flatMap((each) => (each.content ? [`${each.resource.type}.${each.resource.key} ${settingOf(each)}: ${each.content.named} = ${each.content.files.join(", ")}`] : []));
  const unnamed = ({ notAnalyzed }: ReturnType<typeof compare>) => notAnalyzed.flatMap((entry) => (entry.code === "codeFiles" ? entry.files.map(({ file }) => file) : []));
  const task = (settings: string, more = "") => `jobs: { a: { ${more} tasks: [{ task_key: t, ${settings} }] } }`;
  const environment = (dependency: string) => `jobs: { a: { environments: [{ environment_key: e, spec: { dependencies: ['${dependency}'] } }] } }`;

  test.each([
    ["a notebook", task("notebook_task: { notebook_path: ./src/n.ipynb }"), "src/n.ipynb", "jobs.a tasks.[t].notebook_task.notebook_path: src/n.ipynb"],
    ["a Python file", task("spark_python_task: { python_file: src/a.py }"), "src/a.py", "jobs.a tasks.[t].spark_python_task.python_file: src/a.py"],
    ["a SQL file", task("sql_task: { file: { path: ./q.sql } }"), "q.sql", "jobs.a tasks.[t].sql_task.file.path: q.sql"],
    ["a dbt project", task("dbt_task: { project_directory: ./dbt, commands: [dbt run] }"), "dbt/dbt_project.yml", "jobs.a tasks.[t].dbt_task.project_directory: dbt/"],
    ["a requirements file of a task", task("libraries: [{ requirements: ./requirements.txt }]"), "requirements.txt", "jobs.a tasks.[t].libraries.requirements: requirements.txt"],
    ["a wheel of a task", task("libraries: [{ whl: dist/a.whl }]"), "dist/a.whl", "jobs.a tasks.[t].libraries.whl: dist/a.whl"],
    ["a wheel by its pattern", task("libraries: [{ whl: ./dist/*.whl }]"), "dist/a-1.0.whl", "jobs.a tasks.[t].libraries.whl: dist/*.whl"],
    ["a task that runs for each", task("for_each_task: { inputs: '[1]', task: { task_key: i, libraries: [{ jar: ./a.jar }] } }"), "a.jar", "jobs.a tasks.[t].for_each_task.task.libraries.jar: a.jar"],
    ["a wheel of an environment", environment("./dist/a.whl[x]"), "dist/a.whl", "jobs.a environments.[e].spec.dependencies: dist/a.whl"],
    ["a requirements file of an environment", environment("-r ./requirements.txt"), "requirements.txt", "jobs.a environments.[e].spec.dependencies: requirements.txt"],
    ["a source file of a pipeline", "pipelines: { a: { libraries: [{ file: { path: ./p.sql } }] } }", "p.sql", "pipelines.a libraries.file.path: p.sql"],
    ["a notebook of a pipeline", "pipelines: { a: { libraries: [{ notebook: { path: ./p.py } }] } }", "p.py", "pipelines.a libraries.notebook.path: p.py"],
    ["a pipeline's folder, however deep", "pipelines: { a: { libraries: [{ glob: { include: ./etl/** } }] } }", "etl/silver/orders/x.sql", "pipelines.a libraries.glob.include: etl/**"],
    ["a requirements file of a pipeline", "pipelines: { a: { environment: { dependencies: ['--requirement=./requirements.txt'] } } }", "requirements.txt", "pipelines.a environment.dependencies: requirements.txt"],
    ["a package installed from its folder", "pipelines: { a: { environment: { dependencies: [-e ./lib] } } }", "lib/pyproject.toml", "pipelines.a environment.dependencies: lib/"],
    ["a dashboard", "dashboards: { a: { display_name: a, file_path: ./a.lvdash.json } }", "a.lvdash.json", "dashboards.a file_path: a.lvdash.json"],
    ["an alert's definition", "alerts: { a: { file_path: ./src/a.dbalert.json } }", "src/a.dbalert.json", "alerts.a file_path: src/a.dbalert.json"],
    ["a Genie space", "genie_spaces: { a: { title: a, file_path: ./a.geniespace.json } }", "a.geniespace.json", "genie_spaces.a file_path: a.geniespace.json"],
    ["an app", "apps: { a: { name: a, source_code_path: ./web } }", "web/static/x.js", "apps.a source_code_path: web/"],
    ["a wheel of an environment, without a ./", environment("dist/a.whl"), "dist/a.whl", "jobs.a environments.[e].spec.dependencies: dist/a.whl"],
    ["a requirements file, without a ./", environment("-r requirements.txt"), "requirements.txt", "jobs.a environments.[e].spec.dependencies: requirements.txt"],
    ["a wheel of a cluster", "clusters: { a: { libraries: [{ whl: ./dist/*.whl }] } }", "dist/a.whl", "clusters.a libraries.whl: dist/*.whl"],
    ["the archive of an AI Runtime task", task("ai_runtime_task: { code_source_path: ./code.tgz }"), "code.tgz", "jobs.a tasks.[t].ai_runtime_task.code_source_path: code.tgz"],
  ])("%s, and no other file", (_what, resources, file, use) => {
    const result = compared(resources, files(file, "README.md", "other/requirements.txt", "dbt-old/x.yml", "webs/y.js", "etl2/z.txt"));
    expect(uses(result)).toEqual([`${use} = ${file}`]);
    expect([result.files, unnamed(result), result.changes]).toEqual([files(file), [], [expect.objectContaining({ change: "changed", targets: ["dev", "prod"], location: expect.objectContaining({ line: 1 }) })]]);
    expect(uses(compared(resources, files("README.md")))).toEqual([]);
    // Named by the old version only: it still changed, and nothing says so.
    expect(unnamed(compared(resources, files(file), ""))).toEqual([file]);
  });

  test("one file of a job, a task of it and a pipeline is one file, with each that uses it", () => {
    const resources = "jobs: { a: { tasks: [{ task_key: x, notebook_task: { notebook_path: s.py } }, { task_key: y, notebook_task: { notebook_path: ./s.py } }] } }, pipelines: { p: { libraries: [{ notebook: { path: s.py } }] } }";
    const result = compared(resources, files("s.py"));
    expect(result.files).toEqual(files("s.py"));
    expect(result.changes.map(({ resource, jobPart }) => [resource.key, jobPart])).toEqual([["a", { kind: "task", task: "x" }], ["a", { kind: "task", task: "y" }], ["p", undefined]]);
  });

  test("a folder is one entry with every changed file in it, new and gone ones too", () => {
    const result = compared("apps: { a: { name: a, source_code_path: ./web } }", [...files("web/a.js"), added("web/b.js"), removed("web/c.js")]);
    expect(uses(result)).toEqual(["apps.a source_code_path: web/ = web/a.js, web/b.js, web/c.js"]);
    expect(result.files.map(({ change }) => change)).toEqual(["changed", "added", "removed"]);
  });

  test("a new file behind a new setting, or gone with it, is the setting's change alone, and still listed", () => {
    const [from, to] = ["one.py", "two.py"].map((file) => task(`notebook_task: { notebook_path: ${file} }`)) as [string, string];
    const moved = compared(from, [removed("one.py"), added("two.py")], to);
    expect([uses(moved), unnamed(moved), lines(moved.changes)]).toEqual([[], [], ["~ tasks.[t].notebook_task.notebook_path: one.py > two.py"]]);
    expect(moved.files).toEqual([removed("one.py"), added("two.py")]);
    // The one it names now was there before, and was edited too: that is a second change.
    const edited = compared(from, files("two.py"), to);
    expect([uses(edited), edited.changes.length]).toEqual([["jobs.a tasks.[t].notebook_task.notebook_path: two.py = two.py"], 2]);
    const whole = compared("", [added("one.py")], from);
    expect([uses(whole), unnamed(whole), whole.files, whole.changes.length]).toEqual([[], [], [added("one.py")], 1]);
    const gone = compared(from, [removed("one.py")], "");
    expect([unnamed(gone), gone.files]).toEqual([[], [removed("one.py")]]);
    // The setting stayed, and its file is gone or is there at last.
    for (const file of [removed("one.py"), added("one.py")]) expect(uses(compared(from, [file]))).toHaveLength(1);
  });

  test("only in the targets that use it, and in the preview with the variable's own value", () => {
    const path = (more: string) => `variables: { n: { default: one } }\nresources: { ${task('notebook_task: { notebook_path: "./${var.n}.py" }')} }\ntargets: { dev: {}, prod: { variables: { n: two } }${more} }\n`;
    const result = compare(path(""), path(""), { changedFiles: files("one.py", "two.py") });
    expect(result.changes.map(({ content, targets }) => [content?.named, targets])).toEqual([["one.py", ["dev"]], ["two.py", ["prod"]]]);
    expect([result.preview.changes.map(({ content }) => content?.named), unnamed(result)]).toEqual([["one.py"], []]);
  });

  test("not from a workspace path, a package's name, or the folder a pipeline imports from", () => {
    for (const resources of [
      task("libraries: [{ requirements: /Workspace/requirements.txt }], notebook_task: { notebook_path: /Workspace/n.py }"),
      task("libraries: [{ whl: 's3://b/requirements.txt' }, { jar: 'dbfs:/requirements.txt' }]"),
      environment("pandas"),
      "pipelines: { a: { root_path: ./etl } }",
      // The CLI sends these two as they are written.
      "cluster_policies: { a: { name: a, libraries: [{ whl: ./n.py }] } }",
      "clusters: { a: { libraries: [{ requirements: ./requirements.txt }] } }",
    ]) {
      const result = compared(resources, files("requirements.txt", "pandas", "n.py", "etl/x.py"));
      expect([uses(result), unnamed(result)]).toEqual([[], ["n.py", "etl/x.py"]]);
    }
  });

  test("a job that runs from a Git repository uses the files there, which is said only when code changed here", () => {
    const resources = task("notebook_task: { notebook_path: src/n.py }, dbt_task: { project_directory: dbt }", "git_source: { git_url: u, git_provider: gitHub, git_branch: main },");
    expect(compared(resources, files("src/n.py")).notAnalyzed).toEqual([{ code: "codeFiles", files: files("src/n.py") }, { code: "gitSource", resources: [{ type: "jobs", key: "a" }] }]);
    expect(compared(resources, files("dbt/dbt_project.yml")).notAnalyzed).toEqual([]);
    expect(compared("apps: { a: { name: a, git_source: { branch: main } } }", files("app.py")).notAnalyzed).toEqual([{ code: "codeFiles", files: files("app.py") }]);
  });

  const GIT = "git_source: { git_url: u, git_provider: gitHub, git_branch: main },";

  test("such a job still installs the libraries that are here, but not from a requirements file", () => {
    const resources = `jobs: { a: { ${GIT} environments: [{ environment_key: e, spec: { dependencies: [dist/a.whl, -r ./req.txt, -e ./lib, pandas] } }], tasks: [{ task_key: t, libraries: [{ whl: ./dist/b*.whl }, { requirements: ./req.txt }] }, { task_key: f, for_each_task: { task: { task_key: i, libraries: [{ jar: c.jar }] } } }] } }`;
    expect(uses(compared(resources, files("dist/a.whl", "dist/b1.whl", "c.jar", "req.txt", "lib/setup.py")))).toEqual([
      "jobs.a environments.[e].spec.dependencies: dist/a.whl = dist/a.whl",
      "jobs.a tasks.[t].libraries.whl: dist/b*.whl = dist/b1.whl",
      "jobs.a tasks.[f].for_each_task.task.libraries.jar: c.jar = c.jar",
    ]);
  });

  test("a cluster's wheel is counted from the bundle folder, and an environment's from its YAML file", () => {
    const both = "resources: { clusters: { c: { libraries: [{ whl: ./dist/a.whl }] } }, jobs: { a: { environments: [{ environment_key: e, spec: { dependencies: [dist/a.whl] } }] } } }\n";
    const usesWith = (top: string, more = "") => {
      const from = { "databricks.yml": `${top}targets: { dev: {}, prod: { ${more} } }\n`, "resources/a.yml": both };
      return compare(from, from, { changedFiles: files("dist/a.whl", "resources/dist/a.whl", "../dist/a.whl") }).changes.map(({ resource, targets, content }) => `${resource.key} ${content?.files.join()} ${targets.join()}`);
    };
    const environments = "a resources/dist/a.whl dev,prod";
    expect(usesWith("").sort()).toEqual([environments, "c dist/a.whl dev,prod"]);
    expect(usesWith("sync: { paths: [src, ./dist] }\n").sort()).toEqual([environments, "c dist/a.whl dev,prod"]);
    // Above the bundle folder, the CLI counts from a folder this doesn't work out.
    expect(usesWith("sync: { paths: [., ../shared] }\n")).toEqual([environments]);
    expect(usesWith("", "sync: { paths: [., ../shared] }").sort()).toEqual([environments, "c dist/a.whl dev"]);
  });

  test("the bundle's own files are not code, with a dbt project beside them", () => {
    expect(uses(compared(task("dbt_task: { project_directory: ., commands: [dbt run] }"), files("databricks.yml", "dbt_project.yml", "../x.sql")))).toEqual(["jobs.a tasks.[t].dbt_task.project_directory: ./ = dbt_project.yml"]);
  });

  test("an app at the bundle's top, in a folder, and never in one with a name that starts alike", () => {
    const filesOf = (folder: string, ...names: string[]) => compared(`apps: { a: { name: a, source_code_path: "${folder}" } }`, files(...names)).files.map(({ file }) => file);
    for (const top of [".", "./"]) expect(filesOf(top, "app.js", "static/style.css")).toEqual(["app.js", "static/style.css"]);
    for (const inside of ["web/app", "./web/app", "./web/app/", "web/./app"]) {
      expect(filesOf(inside, "web/app/main.js", "web/app/css/a.css", "web/application/b.js", "web/c.css")).toEqual(["web/app/main.js", "web/app/css/a.css"]);
    }
    expect(filesOf("../shared", "../shared/a.js", "shared/b.js")).toEqual(["../shared/a.js"]);
  });

  test("through a link inside the repository, and never through one that leaves it", () => {
    const links = new Map([["link.py", { to: "real/n.py" }], ["web", { to: "../site" }], ["out", { reason: "outsideRepository" as const }]]);
    const resources = `${task("notebook_task: { notebook_path: link.py }, spark_python_task: { python_file: out/x.py }")}, apps: { a: { name: a, source_code_path: ./web/app } }`;
    const result = compared(resources, files("real/n.py", "../site/app/a.js", "out/x.py"), resources, { links });
    expect(uses(result)).toEqual(["jobs.a tasks.[t].notebook_task.notebook_path: link.py = real/n.py", "apps.a source_code_path: web/app/ = ../site/app/a.js"]);
    expect(result.notAnalyzed).toContainEqual({ code: "file", file: "out", reason: "outsideRepository" });
  });

  test("files a deploy leaves out are named with the rule, only where the upload is what brings them", () => {
    const notUploaded = (target: string | undefined) => (file: string) => (target === "prod" && file !== "web/a.js" ? ("syncExclude" as const) : undefined);
    const left = (resources: string, ...names: string[]) => compared(resources, files(...names), resources, { notUploaded }).changes.map(({ targets, content }) => [targets, content?.notUploaded]);
    expect(left("apps: { a: { name: a, source_code_path: ./web } }", "web/a.js", "web/t.js")).toEqual([[["dev"], undefined], [["prod"], [{ file: "web/t.js", by: "syncExclude" }]]]);
    // The CLI reads a dashboard's file itself, and uploads a wheel on its own.
    expect(left("dashboards: { a: { display_name: a, file_path: ./a.lvdash.json } }", "a.lvdash.json")).toEqual([[["dev", "prod"], undefined]]);
    expect(left(task("libraries: [{ whl: ./a.whl }]"), "a.whl")).toEqual([[["dev", "prod"], undefined]]);
  });
});

describe("the same values in another order", () => {
  const change = (type: string, before: string, after: string) => lines(compare(`resources: { ${type}: { a: { ${before} } } }\n${TARGETS}`, `resources: { ${type}: { a: { ${after} } } }\n${TARGETS}`).changes);

  test.each([
    ["jobs", (list: string) => `email_notifications: { on_failure: [${list}] }`],
    ["jobs", (list: string) => `environments: [{ environment_key: e, spec: { dependencies: [${list}] } }]`],
    ["schemas", (list: string) => `name: a, grants: [{ principal: p, privileges: [${list}] }]`],
    ["pipelines", (list: string) => `ingestion_definition: { objects: [{ table: { source_table: t, table_configuration: { exclude_columns: [${list}] } } }] }`],
  ])("are no change where the order says nothing: %s", (type, settings) => {
    expect(change(type, settings("x, y, y"), settings("y, x, y"))).toEqual([]);
    expect(change(type, settings("x, y"), settings("x, z"))).not.toEqual([]);
    expect(change(type, settings("x, y"), settings("y, x, z"))).not.toEqual([]);
  });

  test("are a change for a program's arguments, and where the order can recreate the resource", () => {
    const parameters = (list: string) => `tasks: [{ task_key: t, spark_python_task: { python_file: a.py, parameters: [${list}] } }]`;
    expect(change("jobs", parameters("x, y"), parameters("y, x"))).toHaveLength(1);
    const columns = (list: string) => `name: a, exclude_columns: [${list}]`;
    const { changes } = compare(`resources: { feature_specs: { a: { ${columns("x, y")} } } }\n${TARGETS}`, `resources: { feature_specs: { a: { ${columns("y, x")} } } }\n${TARGETS}`);
    expect(changes).toMatchObject([{ path: ["exclude_columns"], warning: "mayBeRecreated" }]);
  });
});

describe("a secret that is part of a name", () => {
  const text = (secret: string) => `variables: { key: { default: ${secret}, sensitive: true } }
resources:
  jobs:
    a:
      name: ${secret}
      tags: { ${secret}: x }
      job_clusters: [{ job_cluster_key: "c-\${var.key}", new_cluster: { num_workers: 1 } }]
      tasks:
        - { task_key: "t-\${var.key}", job_cluster_key: "c-\${var.key}", max_retries: 1 }
        - { task_key: next, depends_on: [{ task_key: "t-\${var.key}" }] }
${TARGETS}`;

  test("is nowhere in the answer, and what it names is still joined", () => {
    const compared = compare(text("sentinel-old"), text("sentinel-new"));
    expect(JSON.stringify(compared)).not.toMatch(/sentinel/);
    const tasks = compared.changes.flatMap(({ change, jobPart, path }) => (jobPart?.kind === "task" && path.length === 2 ? [[change, jobPart.task]] : []));
    expect(tasks.map(([change]) => change)).toEqual(["removed", "added"]);
    const [[, old], [, now]] = tasks as [[string, string], [string, string]];
    expect(old).not.toBe(now);
    const waits = compared.wires.filter(({ kind }) => kind === "runsAfter").map(({ from, old: before, new: after }) => [from.part?.kind === "task" && from.part.task, before !== undefined, after !== undefined]);
    expect(waits).toEqual([[old, true, false], [now, false, true]]);
  });

  test("with a part only the workspace knows, it is hidden too", () => {
    const partly = (secret: string) => job('name: "${var.key}"', `variables: { key: { default: "${secret}-\${workspace.current_user.id}", sensitive: true } }\n${TARGETS}`);
    const compared = compare(partly("sentinel-old"), partly("sentinel-new"));
    expect(compared.changes).toMatchObject([{ path: ["name"], valueHidden: true }]);
    expect(JSON.stringify(compared)).not.toMatch(/sentinel/);
  });
});

describe("whether only a variable was edited, or the setting too", () => {
  const bundle = (variables: string, settings: string, targets = TARGETS) => `variables: { ${variables} }\nresources: { jobs: { a: { ${settings} } } }\n${targets}`;
  const flags = (old: string, now: string) => compare(old, now).changes.map((change) => [settingOf(change), change.onlyVariables ?? false]);

  test("the same words with another value: only the variable", () => {
    expect(flags(bundle("v: { default: one }", 'name: "x-${var.v}"'), bundle("v: { default: two }", 'name: "x-${var.v}"'))).toEqual([["name", true]]);
  });

  test("a setting that is written in other words is an edit of its own, though its variable changed too", () => {
    expect(flags(bundle("v: { default: one }", 'name: "x-${var.v}"'), bundle("v: { default: two }", 'name: "y-${var.v}"'))).toEqual([["name", false]]);
    // A fixed value that now comes from a new variable.
    expect(flags(bundle("", "max_concurrent_runs: 1"), bundle("v: { default: 2 }", 'max_concurrent_runs: "${var.v}"'))).toEqual([["max_concurrent_runs", false]]);
    // A setting that wasn't there, and one that is gone.
    expect(flags(bundle("", "name: a"), bundle("v: { default: 2 }", 'name: a, max_concurrent_runs: "${var.v}"'))).toEqual([["max_concurrent_runs", false]]);
    expect(flags(bundle("v: { default: 2 }", 'name: a, max_concurrent_runs: "${var.v}"'), bundle("", "name: a"))).toEqual([["max_concurrent_runs", false]]);
  });

  test("a setting inside a block that comes whole from a variable, and an item of a list", () => {
    const block = (size: string) => bundle(`c: { type: complex, default: { num_workers: 1${size} } }`, 'job_clusters: [{ job_cluster_key: m, new_cluster: "${var.c}" }]');
    const inBlock = flags(block(""), block(", node_type_id: big"));
    expect(inBlock).toEqual([[expect.stringContaining("node_type_id"), true]]);
    const list = (jar: string, item = '"${var.j}"') => bundle(`j: { default: ${jar} }`, `tasks: [{ task_key: t, libraries: [{ jar: ${item} }] }]`);
    expect(flags(list("/a.jar"), list("/b.jar")).map(([, only]) => only)).toEqual([true, true]);
    expect(flags(list("/a.jar", "/c.jar"), list("/b.jar")).map(([, only]) => only)).not.toContain(true);
  });

  test("the same variable once more in a list, and of two items with one value the one that changed", () => {
    const list = (variables: string, ...jars: string[]) => bundle(variables, `tasks: [{ task_key: t, libraries: [${jars.map((jar) => `{ jar: "${jar}" }`).join(", ")}] }]`);
    // Written once more by hand: never only the variable.
    expect(flags(list("j: { default: /a.jar }", "${var.j}"), list("j: { default: /b.jar }", "${var.j}", "${var.j}")).map(([, only]) => only)).not.toContain(true);
    const { changes } = compare(list("a: { default: /x.jar }, b: { default: /x.jar }", "${var.a}", "${var.b}"), list("a: { default: /x.jar }, b: { default: /y.jar }", "${var.a}", "${var.b}"));
    expect(changes.map(({ variables, onlyVariables }) => [variables?.map(({ name }) => name), onlyVariables])).toEqual([[["b"], true], [["b"], true]]);
  });

  test("an item added or removed by hand is never put down to a variable that ends up with the same value", () => {
    const list = (b: string, ...jars: string[]) => bundle(`a: { default: /x.jar }, b: { default: ${b} }`, `tasks: [{ task_key: t, libraries: [${jars.map((jar) => `{ jar: "${jar}" }`).join(", ")}] }]`);
    const of = (old: string, now: string, kind: string) => compare(old, now).changes.filter(({ change }) => change === kind).map(({ onlyVariables }) => onlyVariables ?? false);
    const added = of(list("/y.jar", "${var.a}", "${var.b}"), list("/x.jar", "${var.a}", "${var.b}", "${var.a}"), "added");
    expect(added).toEqual([false, false]);
    const removed = of(list("/x.jar", "${var.a}", "${var.b}", "${var.a}"), list("/y.jar", "${var.a}", "${var.b}"), "removed");
    expect(removed).toEqual([false, false]);
  });

  test("a setting that is new because a target's own block is shorter is written where it is now", () => {
    const text = (top: string) => bundle("v: { default: 1 }", `max_concurrent_runs: 1${top}`, "targets: { dev: {}, prod: { resources: { jobs: { a: { max_concurrent_runs: 5 } } } } }\n");
    const { changes } = compare(text(""), text(", name: n"));
    expect(changes).toMatchObject([{ change: "added", targets: ["dev", "prod"], location: { version: "new", line: 2 } }]);
    expect(changes[0]).not.toHaveProperty("writtenAt");
  });

  test("said for each target when it differs between them", () => {
    const text = (value: string, prod: string) => bundle(`v: { default: ${value} }`, 'name: "${var.v}"', `targets: { dev: {}, prod: { resources: { jobs: { a: { name: "${prod}" } } } } }\n`);
    const [change, ...others] = compare(text("one", "one"), text("two", "${var.v}")).changes;
    expect(others).toEqual([]);
    expect(change).toMatchObject({ targets: ["dev", "prod"], onlyVariables: true, writtenAt: [{ targets: ["prod"] }] });
    expect(change!.writtenAt![0]).not.toHaveProperty("onlyVariables");
  });
});
