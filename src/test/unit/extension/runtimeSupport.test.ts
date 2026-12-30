import { afterAll, describe, expect, test } from "@jest/globals";
import { parse } from "yaml";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import type { SourceFile } from "../../../bundle/jobStructure.js";
import {
  ENVIRONMENT_VERSIONS,
  RUNTIME_RELEASES,
  findRuntimeSupportProblems,
  newestLts,
  runtimeName,
  runtimeSupport,
  runtimeVersionOf,
  todayForChecks,
} from "../../../bundle/runtimeSupport.js";
import { defaultUnusedByTargets, resolveExpressionForTarget } from "../../../bundle/targetResolution.js";

// Issue 485: a hint a month before a runtime's end of support, a warning after it.
const TODAY = "2026-11-24";

const sourceFile = (file: string, text: string): SourceFile => ({ file, doc: parse(text), text, locations: undefined });

describe("reading spark_version (issue 485)", () => {
  test.each([
    ["15.4.x-scala2.12", "15.4"],
    ["15.4.x-photon-scala2.12", "15.4"],
    ["15.4.x-cpu-ml-scala2.12", "15.4"],
    ["16.4.x-gpu-ml-scala2.12", "16.4"],
    ["18.x-scala2.13", "18"],
    ["19.x-scala2.13", "19"],
    [" 13.3.x-scala2.12 ", "13.3"],
  ])("%s is version %s", (value, version) => {
    expect(runtimeVersionOf(value)).toBe(version);
  });

  test.each(["custom:my-image", "apache-spark-3.5", "", "latest", "15.4-scala2.12"])("%j names no version", (value) => {
    expect(runtimeVersionOf(value)).toBeUndefined();
  });

  test("LTS versions are named as Databricks writes them", () => {
    expect(runtimeName("18")).toBe("18 LTS");
    expect(runtimeName("15.4")).toBe("15.4 LTS");
    expect(runtimeName("18.2")).toBe("18.2");
  });
});

describe("where a version stands (issue 485)", () => {
  test("past end of support", () => {
    expect(runtimeSupport("13.3", TODAY)).toEqual({ state: "past_end_of_support", version: "13.3", date: "2026-08-22" });
    expect(runtimeSupport("18.2", TODAY)).toMatchObject({ state: "past_end_of_support" });
  });

  test("end of support on the day itself counts as past", () => {
    expect(runtimeSupport("15.4", "2027-08-19").state).toBe("past_end_of_support");
  });

  test("a hint starts a month before end of support, not earlier", () => {
    expect(runtimeSupport("14.3", "2027-01-15")).toEqual({ state: "ends_soon", version: "14.3", date: "2027-02-01" });
    expect(runtimeSupport("14.3", TODAY).state).toBe("supported");
    expect(runtimeSupport("15.4", "2027-07-20").state).toBe("ends_soon");
    expect(runtimeSupport("15.4", "2027-07-19").state).toBe("supported");
  });

  test("current LTS versions and 19, which has no date yet, are fine", () => {
    for (const version of ["16.4", "17.3", "18", "19"]) expect(runtimeSupport(version, TODAY).state).toBe("supported");
  });

  test("10.4 LTS and earlier are past end of life, as Databricks says", () => {
    for (const version of ["10.4", "9.1", "7.3", "10.0"]) expect(runtimeSupport(version, TODAY).state).toBe("end_of_life");
    expect(runtimeSupport("10.5", TODAY).state).toBe("past_end_of_support");
  });

  test("a version the table doesn't know is never guessed", () => {
    expect(runtimeSupport("20", TODAY).state).toBe("unknown");
    expect(runtimeSupport("19.1", TODAY).state).toBe("unknown");
  });

  test("the table's dates are real dates, and LTS versions get three years", () => {
    for (const [version, release] of Object.entries(RUNTIME_RELEASES)) {
      if (release.endOfSupport) expect({ version, ok: !Number.isNaN(Date.parse(release.endOfSupport)) }).toEqual({ version, ok: true });
    }
    expect(newestLts()).toEqual({ version: "18", endOfSupport: "2029-06-10" });
  });
});

describe("findings in a bundle (issue 485)", () => {
  const yaml = `resources:
  clusters:
    shared:
      spark_version: 13.3.x-scala2.12
    fresh:
      spark_version: 18.x-scala2.13
  jobs:
    nightly:
      job_clusters:
        - job_cluster_key: main
          new_cluster:
            spark_version: 14.3.x-photon-scala2.12
      tasks:
        - task_key: old
          new_cluster:
            spark_version: 9.1.x-scala2.12
        - task_key: loop
          for_each_task:
            inputs: "[1]"
            task:
              task_key: inner
              new_cluster:
                spark_version: 18.2.x-scala2.13
        - task_key: shared_one
          existing_cluster_id: abc
targets:
  prod:
    resources:
      clusters:
        shared:
          spark_version: 12.2.x-scala2.12
`;
  const file = sourceFile("/b/databricks.yml", yaml);
  const resources = (file.doc as { resources: Record<string, unknown> }).resources;

  test("one finding per old version, at its line, worded by how far past it is", () => {
    const findings = findRuntimeSupportProblems(resources, [file], { today: "2027-01-15" });
    const shown = findings.map((f) => [f.resourceId, f.taskKey ?? null, f.severity, f.location?.line, f.title]);
    expect(shown).toEqual([
      ["resources.clusters.shared", null, "warning", 4, "Databricks Runtime 13.3 LTS may be past end of support and no longer gets security fixes."],
      ["resources.jobs.nightly", null, "info", 12, "Databricks Runtime 14.3 LTS is supported until 2027-02-01."],
      ["resources.jobs.nightly", "old", "warning", 16, "Databricks Runtime 9.1 may be past end of life. Runs on it may fail to start."],
      ["resources.jobs.nightly", "loop", "warning", 23, "Databricks Runtime 18.2 may be past end of support and no longer gets security fixes."],
    ]);
    expect(findings[0]!.fixHint).toContain("The newest LTS is 18 LTS, supported until 2029-06-10.");
  });

  test("with a target picked, its override's value and line are used", () => {
    const prodResources = { ...resources, clusters: { shared: { spark_version: "12.2.x-scala2.12" } } };
    const [shared] = findRuntimeSupportProblems(prodResources, [file], { today: TODAY, activeTarget: "prod" });
    expect([shared!.title, shared!.location?.line]).toEqual([
      "Databricks Runtime 12.2 LTS may be past end of support and no longer gets security fixes.",
      31,
    ]);
  });

  test("a variable counts once it resolves, and is skipped when it can't", () => {
    const withVariable = { clusters: { c: { spark_version: "${var.runtime}" } } };
    const varFile = sourceFile("/b/c.yml", "resources:\n  clusters:\n    c:\n      spark_version: ${var.runtime}\n");
    const resolved = findRuntimeSupportProblems(withVariable, [varFile], { today: TODAY, resolve: () => "13.3.x-scala2.12" });
    expect(resolved.map((f) => [f.severity, f.location?.line])).toEqual([["warning", 4]]);
    expect(findRuntimeSupportProblems(withVariable, [varFile], { today: TODAY, resolve: () => undefined })).toEqual([]);
    expect(findRuntimeSupportProblems(withVariable, [varFile], { today: TODAY })).toEqual([]);
  });

  test("near miss (runtime_end_of_support): a bundle with no clusters, or only current ones, has no findings", () => {
    expect(findRuntimeSupportProblems({}, [], { today: TODAY })).toEqual([]);
    expect(findRuntimeSupportProblems({ clusters: { a: { spark_version: "17.3.x-scala2.13" } } }, [], { today: TODAY })).toEqual([]);
  });
});

describe("with no target picked, a cluster is judged as each target deploys it (issue #1407)", () => {
  const load = (yaml: string) => {
    const file = sourceFile("/b/databricks.yml", yaml);
    const doc: ParsedBundleConfig = parse(yaml);
    const resolve = (value: string, target: string | undefined) => {
      const name = /^\$\{var\.(.+)\}$/.exec(value)?.[1];
      return !target && name && defaultUnusedByTargets(doc, name) ? undefined : resolveExpressionForTarget(value, doc, target).value;
    };
    return findRuntimeSupportProblems((doc.resources ?? {}) as Record<string, unknown>, [file], {
      today: TODAY,
      targets: (doc.targets ?? {}) as Record<string, unknown>,
      resolve,
    }).map((f) => [f.subject, f.location?.line, f.title.replace(/ may be past.*/, "")]);
  };
  const base = (version: string) => `resources:
  jobs:
    j:
      job_clusters:
        - job_cluster_key: main
          new_cluster:
            spark_version: ${version}
`;
  const target = (name: string, version: string) => `  ${name}:
    resources:
      jobs:
        j:
          job_clusters:
            - job_cluster_key: main
              new_cluster:
                spark_version: ${version}
`;
  const OLD = "13.3.x-scala2.12";
  const NEW = "17.3.x-scala2.13";

  test("near miss (runtime_end_of_support): an old version that every target replaces is never deployed", () => {
    expect(load(`${base(OLD)}targets:\n${target("dev", NEW)}${target("prod", NEW)}`)).toEqual([]);
  });

  test("an old version that one target leaves as it is stays, at its own line and with its own words", () => {
    expect(load(`${base(OLD)}targets:\n${target("dev", NEW)}  prod: {}\n`)).toEqual([["job_cluster:main", 7, "Databricks Runtime 13.3 LTS"]]);
    // The same runtime with Photon in a target isn't a second problem.
    expect(load(`${base(OLD)}targets:\n${target("dev", "13.3.x-photon-scala2.12")}  prod: {}\n`)).toEqual([
      ["job_cluster:main", 7, "Databricks Runtime 13.3 LTS"],
    ]);
  });

  test("an old version only a target sets names the target, at the target's line", () => {
    expect(load(`${base(NEW)}targets:\n  dev: {}\n${target("prod", "12.2.x-scala2.12")}`)).toEqual([
      ["job_cluster:main", 17, 'Target "prod": Databricks Runtime 12.2 LTS'],
    ]);
  });

  test("two targets on two old versions are two findings, two on one version are one", () => {
    expect(load(`${base(NEW)}targets:\n${target("dev", "10.4.x-scala2.12")}${target("test", OLD)}${target("prod", OLD)}`)).toEqual([
      ["job_cluster:main", 16, 'Target "dev": Databricks Runtime 10.4'],
      ["job_cluster:main:13.3", 24, 'Targets "test" and "prod": Databricks Runtime 13.3 LTS'],
    ]);
  });

  test("a task that only targets give a cluster is read, unless the task uses a job cluster", () => {
    const task = (key: string) => `resources:
  jobs:
    j:
      tasks:
        - task_key: t${key}
targets:
  dev:
    resources: {jobs: {j: {tasks: [{task_key: t, new_cluster: {spark_version: ${OLD}}}]}}}
`;
    expect(load(task(""))).toEqual([["task:t", 8, 'Target "dev": Databricks Runtime 13.3 LTS']]);
    expect(load(task("\n          job_cluster_key: main"))).toEqual([]);
  });

  test("a variable's value in each target counts, not only its default", () => {
    const yaml = (dev: string, prod: string) => `${base("${var.runtime}")}variables: {runtime: {default: ${NEW}}}
targets:
  dev: {variables: {runtime: ${dev}}}
  prod: {variables: {runtime: ${prod}}}
`;
    expect(load(yaml(NEW, OLD))).toEqual([["job_cluster:main", 7, 'Target "prod": Databricks Runtime 13.3 LTS']]);
    expect(load(yaml(NEW, NEW))).toEqual([]);
  });

  test("a variable that holds the whole cluster is read, also when a target replaces it", () => {
    const yaml = (version: string, targets = "") => `variables:
  cluster: {type: complex, default: {spark_version: ${version}, num_workers: 1}}
resources:
  jobs:
    j:
      job_clusters:
        - job_cluster_key: main
          new_cluster: \${var.cluster}
${targets}`;
    const prod = (version: string) => `targets: {prod: {variables: {cluster: {spark_version: ${version}, num_workers: 1}}}}\n`;
    expect(load(yaml(OLD))).toEqual([["job_cluster:main", 8, "Databricks Runtime 13.3 LTS"]]);
    expect(load(yaml(NEW))).toEqual([]);
    expect(load(yaml(OLD, prod(NEW)))).toEqual([]);
    expect(load(yaml(NEW, prod(OLD)))).toEqual([["job_cluster:main", 8, 'Target "prod": Databricks Runtime 13.3 LTS']]);
  });

  test("near miss (runtime_end_of_support): a version nobody can tell offline is left alone", () => {
    expect(load(`${base("${var.runtime}")}variables: {runtime: {description: set at deploy}}\ntargets: {dev: {}}\n`)).toEqual([]);
    expect(load(`${base("${var.runtime}")}variables: {runtime: {lookup: {cluster_policy: p}}}\n`)).toEqual([]);
  });
});

describe("a job's serverless environment version (issue 1345)", () => {
  const yaml = `resources:
  jobs:
    nightly:
      tasks:
        - task_key: load
          environment_key: default
        - task_key: loop
          for_each_task:
            inputs: "[1]"
            task:
              task_key: inner
              environment_key: looped
        - task_key: from_variable
          environment_key: varied
        - task_key: fresh
          environment_key: fresh
      environments:
        - environment_key: default
          spec:
            environment_version: "1"
        - environment_key: looped
          spec:
            client: "2"
        - environment_key: varied
          spec:
            environment_version: \${var.old}
        - environment_key: fresh
          spec:
            environment_version: "6"
        - environment_key: not_used
          spec:
            environment_version: "1"
`;
  const file = sourceFile("/b/databricks.yml", yaml);
  const resources = (file.doc as { resources: Record<string, unknown> }).resources;
  const shown = (today: string, from = resources, files = [file]) =>
    findRuntimeSupportProblems(from, files, { today, resolve: (value) => (value === "${var.old}" ? "1" : undefined) }).map((f) => [
      f.resourceId,
      f.severity,
      f.location?.line,
      f.title,
    ]);
  const oneJob = (version: unknown, field = "environment_version") => ({
    jobs: { j: { tasks: [{ task_key: "t", environment_key: "e" }], environments: [{ environment_key: "e", spec: { [field]: version } }] } },
  });

  test("a note in the last month, at the line that sets the version, also from a variable", () => {
    const title = (key: string) => `Environment "${key}": serverless environment version 1 is supported until 2027-03-12.`;
    expect(shown("2027-02-10")).toEqual([
      ["resources.jobs.nightly", "info", 20, title("default")],
      ["resources.jobs.nightly", "info", 26, title("varied")],
    ]);
    expect(shown("2027-02-09")).toEqual([]);
  });

  test("a warning from the day itself, also for the older field name client and a for-each task's inner task", () => {
    expect(shown("2027-03-12").map(([, severity, line]) => [severity, line])).toEqual([["warning", 20], ["warning", 26]]);
    expect(shown("2027-11-21")[1]).toEqual([
      "resources.jobs.nightly",
      "warning",
      23,
      'Environment "looped": serverless environment version 2 may be past end of support. Databricks can remove it without notice.',
    ]);
  });

  test("the fix names the newest version, and what happens after the date", () => {
    const fix = (today: string) => findRuntimeSupportProblems(oneJob("1"), [], { today })[0]!.fixHint;
    expect(fix("2027-03-01")).toBe(
      "Move to a newer environment_version and test the job, as its Python and packages change. The newest is 6, supported until 2029-09-03. After 2027-03-12 Databricks no longer fixes this one and can remove it.",
    );
    expect(fix("2027-04-01")).toContain("Support ended on 2027-03-12. Jobs on it still run until Databricks removes it, and then fail.");
  });

  test("near miss (runtime_end_of_support): a version with time left, one not in the table, and an environment no task uses", () => {
    const day = "2027-04-01";
    expect(shown(day).map(([, , line]) => line)).not.toContain(32);
    for (const quiet of ["2", "3", "6", "7", "11", "1.5", "constructor", "", undefined]) expect(findRuntimeSupportProblems(oneJob(quiet), [], { today: day })).toEqual([]);
    expect(findRuntimeSupportProblems(oneJob("workspace-base-environments/databricks_ai_v4", "base_environment"), [], { today: day })).toEqual([]);
    expect(findRuntimeSupportProblems(oneJob("${var.unknown}"), [], { today: day, resolve: () => undefined })).toEqual([]);
    for (const old of ["1", 1, " 1 "]) expect(findRuntimeSupportProblems(oneJob(old), [], { today: day })).toHaveLength(1);
  });

  test("near miss (runtime_end_of_support): environment_version counts when both names are set", () => {
    const both = { jobs: { j: { tasks: [{ task_key: "t", environment_key: "e" }], environments: [{ environment_key: "e", spec: { environment_version: "6", client: "1" } }] } } };
    expect(findRuntimeSupportProblems(both, [], { today: "2027-04-01" })).toEqual([]);
  });

  test("near miss (runtime_end_of_support): a key the target writes again is not judged, as the CLI keeps both", () => {
    const [job] = Object.values(oneJob("1").jobs);
    const twice = { jobs: { j: { ...job, environments: [...job!.environments, { environment_key: "e", spec: { environment_version: "6" } }] } } };
    expect(findRuntimeSupportProblems(twice, [], { today: "2027-04-01" })).toEqual([]);
  });

  test("the table's dates are real dates", () => {
    for (const [version, date] of Object.entries(ENVIRONMENT_VERSIONS)) expect({ version, ok: !Number.isNaN(Date.parse(date)) }).toEqual({ version, ok: true });
  });
});

describe("the day the check uses (issue 485)", () => {
  const saved = process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY;
  afterAll(() => {
    if (saved === undefined) delete process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY;
    else process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY = saved;
  });

  test("the test runners' fixed day is used, so fixtures don't change as real dates pass", () => {
    process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY = "2030-01-02";
    expect(todayForChecks()).toBe("2030-01-02");
  });

  test("a value that isn't a date is ignored", () => {
    process.env.DATABRICKS_BUNDLE_INSPECTOR_TODAY = "tomorrow";
    expect(todayForChecks()).toBe(new Date().toISOString().slice(0, 10));
  });
});
