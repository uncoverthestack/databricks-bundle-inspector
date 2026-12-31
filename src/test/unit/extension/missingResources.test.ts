import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { signedOutConfig } from "../../signedOutCli.js";

describe("a reference to a resource the bundle doesn't have (#1431)", () => {
  let root: string;
  beforeAll(() => { root = mkdtempSync(path.join(tmpdir(), "dbi-missing-resource-")); });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  const VOLUME = "  volumes:\n    landing: { name: landing, catalog_name: main, schema_name: raw }\n";
  const job = (settings: string) => `  jobs:\n    nightly:\n      name: nightly\n${settings}`;
  const tag = (value: string) => job(`      tags:\n        about: "${value}"\n`);

  /** The findings for a bundle's files, as `[line, title]`. With a target, the config is what the CLI makes of it. */
  async function found(yaml: string, picked?: { target: string; config: string }) {
    writeFileSync(path.join(root, "databricks.yml"), yaml);
    const bundle = signedOutConfig([picked?.config ?? yaml]);
    const graph = await extractBundleGraph(bundle, root, picked ? { target: picked.target } : {});
    return buildInspectorIssues(graph, bundle, [], root, picked?.target).filter((issue) => issue.kind === "resource_reference_not_found");
  }
  const bundle = (resources: string, before = "") => `bundle:\n  name: shop\n${before}resources:\n${resources}`;

  test("names the resource, its line and the key one letter off, with a quick fix", async () => {
    const [issue, ...more] = await found(bundle(VOLUME + tag("${resources.volumes.landin.name}")));
    expect(more).toEqual([]);
    expect(issue).toMatchObject({
      severity: "error",
      line: 10,
      resourceId: "resources.jobs.nightly",
      title: "${resources.volumes.landin.name} names a resource this bundle doesn't have, so deploy may fail. Did you mean ${resources.volumes.landing.name}?",
      fixHint: 'Change it to ${resources.volumes.landing.name} if you meant that one, or add resources.volumes.landin to the bundle. Deploy stops because it "is not defined in the bundle configuration".',
    });
    expect(JSON.stringify(issue!.fix)).toContain("${resources.volumes.landing.name}");
  });

  test("the type written as one, and a type or key with nothing like it", async () => {
    const hint = async (reference: string) => (await found(bundle(VOLUME + tag(reference))))[0]?.fixHint;
    expect(await hint("${resources.volume.landing.name}")).toMatch(/^Change it to \$\{resources\.volumes\.landing\.name\}\. Deploy/);
    expect(await hint("${resources.schemas.other.name}")).toMatch(/^Use a resource the bundle has, or add resources\.schemas\.other to the bundle\./);
  });

  test("in every setting of a resource, on the task for a task's own", async () => {
    const tasks = '      tasks:\n        - task_key: load\n          pipeline_task: { pipeline_id: "${resources.pipelines.gone.id}" }\n';
    const permission = '      permissions:\n        - { level: CAN_VIEW, group_name: "${resources.jobs.gone.name}" }\n';
    const issues = await found(bundle(job(permission + tasks)));
    expect(issues.map(({ line, taskId, resourceId }) => [line, taskId ?? resourceId])).toEqual([
      [8, "resources.jobs.nightly"],
      [11, "resources.jobs.nightly.tasks.load"],
    ]);
  });

  test("a resource only another target has: named with the targets that lack it", async () => {
    const targets = (...lacking: string[]) => `targets:\n  prod:\n    resources:\n${VOLUME.replace(/^/gm, "    ").trimEnd()}\n${lacking.map((name) => `  ${name}: {}\n`).join("")}`;
    const titles = async (...lacking: string[]) => (await found(bundle(tag("${resources.volumes.landing.name}"), targets(...lacking)))).map(({ title }) => title.split(", so")[0]);
    expect(await titles("dev")).toEqual(['${resources.volumes.landing.name} names a resource that target "dev" doesn\'t have']);
    expect(await titles("dev", "test")).toEqual(['${resources.volumes.landing.name} names a resource that targets "dev" and "test" don\'t have']);
    expect(await titles()).toEqual([]);
  });

  describe("in a list item a target changes by its name (#1453)", () => {
    const gone = (name: string) => `\${resources.pipelines.${name}.id}`;
    const NIGHTLY = job(`      parameters:
        - { name: pid, default: "${gone("in_parameter")}" }
      job_clusters:
        - { job_cluster_key: main, new_cluster: { num_workers: 1, policy_id: "${gone("in_cluster")}" } }
      tasks:
        - task_key: load
          pipeline_task: { pipeline_id: "${gone("in_task")}" }
        - task_key: loop
          for_each_task: { inputs: "[1]", task: { task_key: each, pipeline_task: { pipeline_id: "${gone("in_loop")}" } } }
`);
    const REPLACED = `parameters: [{ name: pid, default: "1" }], job_clusters: [{ job_cluster_key: main, new_cluster: { policy_id: ABC } }],
        tasks: [{ task_key: load, pipeline_task: { pipeline_id: a-1 } }, { task_key: loop, for_each_task: { task: { pipeline_task: { pipeline_id: a-1 } } } }]`;
    const target = (name: string, resources: string) => `  ${name}: { resources: { ${resources} } }\n`;
    const nightly = (name: string, settings: string) => target(name, `jobs: { nightly: { ${settings} } }`);
    /** The resource each finding names, with the targets it is about. */
    const named = async (resources: string, ...targets: string[]) =>
      (await found(bundle(resources, `variables: { load: { default: load } }\ntargets:\n${targets.join("")}`)))
        .map(({ title }) => [/pipelines\.(\w+)/.exec(title)![1], ...title.split(" that ")[1]?.match(/(?<=")\w+(?=")/g) ?? []]);

    test("near miss (resource_reference_not_found): one every target replaces stays quiet", async () => {
      expect(await named(NIGHTLY, nightly("dev", REPLACED), nightly("prod", REPLACED))).toEqual([]);
    });

    test("one that only some targets replace names the others", async () => {
      const others = ["in_parameter", "in_cluster", "in_task", "in_loop"].map((name) => [name, "dev"]);
      expect(await named(NIGHTLY, "  dev: {}\n", nightly("prod", REPLACED))).toEqual(others);
    });

    test("another item, or another setting of the same one, replaces nothing", async () => {
      const otherwise = `parameters: [{ name: other, default: "1" }], job_clusters: [{ job_cluster_key: main, new_cluster: { num_workers: 2 } }],
        tasks: [{ task_key: load, max_retries: 1 }, { task_key: Loop, for_each_task: { task: { pipeline_task: { pipeline_id: a-1 } } } }]`;
      expect(await named(NIGHTLY, nightly("dev", otherwise))).toEqual([["in_parameter"], ["in_cluster"], ["in_task"], ["in_loop"]]);
    });

    test("a list inside the item only grows", async () => {
      const libraries = job(`      tasks:\n        - task_key: load\n          libraries: [{ whl: "${gone("in_library")}" }]\n`);
      expect(await named(libraries, nightly("dev", "tasks: [{ task_key: load, libraries: [{ whl: a.whl }] }]"))).toEqual([["in_library"]]);
    });

    test("the item's name can come from a variable", async () => {
      const task = job(`      tasks:\n        - task_key: "\${var.load}"\n          pipeline_task: { pipeline_id: "${gone("in_task")}" }\n`);
      expect(await named(task, nightly("dev", "tasks: [{ task_key: load, pipeline_task: { pipeline_id: a-1 } }]"))).toEqual([]);
    });

    test("a target's app resource replaces the bundle's whole; a pipeline cluster with no label is the default one", async () => {
      const app = `  apps:\n    web:\n      name: web\n      resources:\n        - { name: job, description: "${gone("in_app")}", job: { id: "1", permission: CAN_VIEW } }\n`;
      const changed = (name: string) => target("dev", `apps: { web: { resources: [{ name: ${name}, job: { id: "2", permission: CAN_VIEW } }] } }`);
      expect(await named(app, changed("job"))).toEqual([]);
      expect(await named(app, changed("other"))).toEqual([["in_app"]]);
      const pipeline = `  pipelines:\n    sales:\n      name: sales\n      clusters:\n        - { num_workers: 1, policy_id: "${gone("in_cluster")}" }\n`;
      expect(await named(pipeline, target("dev", "pipelines: { sales: { clusters: [{ label: Default, policy_id: ABC }] } }"))).toEqual([]);
    });
  });

  test("a setting a target writes is checked in that target", async () => {
    const inTarget = (name: string) => bundle(VOLUME + job(""), `targets:\n  dev:\n    resources:\n      jobs:\n        nightly:\n          description: "\${resources.volumes.${name}.name}"\n`);
    expect((await found(inTarget("landin"))).map(({ line, title }) => [line, title.includes('target "dev"')])).toEqual([[8, true]]);
    expect(await found(inTarget("landing"))).toEqual([]);
  });

  test("from a variable, once a target is picked: on the line that uses it, with no quick fix", async () => {
    const yaml = bundle(VOLUME + tag("${var.volume}"), 'variables:\n  volume:\n    default: "${resources.volumes.landin.name}"\ntargets:\n  dev: {}\n');
    expect(await found(yaml)).toEqual([]);
    const config = bundle(VOLUME + tag("${resources.volumes.landin.name}")).replace("name: shop", "name: shop\n  target: dev");
    const issues = await found(yaml, { target: "dev", config });
    expect(issues.map(({ line, fix, fixHint }) => [line, fix, fixHint?.includes("in the variable's value")])).toEqual([[15, undefined, true]]);
  });

  test("written once with an anchor: on the line that has the text", async () => {
    const two = '  jobs:\n    a:\n      tags: &tags\n        about: "${resources.volumes.gone.name}"\n    b:\n      tags: *tags\n';
    expect((await found(bundle(two))).map(({ line }) => line)).toContain(7);
  });

  test("near miss (resource_reference_not_found): a resource it has, escaped text, a comment and the CLI's own stay quiet", async () => {
    for (const quiet of ["${resources.volumes.landing.name}", "$${resources.volumes.gone.name}", "${ resources.volumes.gone.name }", "{{resources.volumes.gone.name}}", "resources.volumes.gone.name", "${resources.internal_immutable_snapshots.immutable.full_path}"]) {
      expect([quiet, await found(bundle(VOLUME + tag(quiet)))]).toEqual([quiet, []]);
    }
    expect(await found(bundle(`${VOLUME}${job("")}`, 'variables:\n  unused:\n    default: "${resources.volumes.gone.name}"\n'))).toEqual([]);
  });

  test("near miss: a bundle whose Python can add resources isn't judged", async () => {
    expect(await found(bundle(tag("${resources.volumes.gone.name}"), "python:\n  resources: [\"resources:load_resources\"]\n"))).toEqual([]);
  });

  test("a Run Job task's job_id has one finding, whichever check gives it", async () => {
    const call = (reference: string, targets = "") => bundle(job(`      tasks:\n        - task_key: call\n          run_job_task: { job_id: "${reference}" }\n`), targets);
    expect(await found(call("${resources.jobs.gone.id}"))).toEqual([]);
    expect(await found(call("${resources.job.nightly.id}"))).toEqual([]);
    // run_job_unknown_job is quiet when some target has the job, so this names the one that doesn't.
    const prodOnly = "targets:\n  dev: {}\n  prod:\n    resources:\n      jobs:\n        child: { name: child }\n";
    expect((await found(call("${resources.jobs.child.id}", prodOnly))).map(({ title }) => title.includes('target "dev"'))).toEqual([true]);
  });
});
