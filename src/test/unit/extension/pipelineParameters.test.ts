import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { pipelineParameterReads } from "../../../bundle/pipelineParameters.js";
import type { ValidationIssue } from "../../../bundle/validateBundle.js";

// `:name` parameters pipeline SQL reads that nothing gives a value (#1341): live, serverless, CLI
// v1.33.0. The fixture's JSON is what the CLI prints for the structural preview.
const bundleRoot = path.resolve(__dirname, "../../fixtures/pipeline-parameters");

type Settings = Record<string, unknown>;
type Edit = (pipelines: Record<string, Settings>, jobs: Record<string, Settings>, bundle: ParsedBundleConfig) => void;

async function inspect(edit: Edit = () => undefined, target?: string, validation: ValidationIssue[] = []) {
  const bundle = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  edit(bundle.resources!.pipelines as Record<string, Settings>, bundle.resources!.jobs as Record<string, Settings>, bundle);
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, bundleRoot));
  const issues = buildInspectorIssues(graph, bundle, validation, bundleRoot, target);
  return {
    warnings: issues.filter((issue) => issue.kind === "sql_parameter_not_set"),
    notes: issues.filter((issue) => issue.kind === "parameters_not_checked"),
  };
}

const key = (issue: { resourceId?: string }) => issue.resourceId!.replace("resources.pipelines.", "");
const keysOf = (issues: Array<{ resourceId?: string }>) => [...new Set(issues.map(key))].sort();
/** The task of a job that runs this pipeline. */
const taskOf = (job: Settings, taskKey: string) => (job.tasks as Array<{ task_key: string; pipeline_task: Settings }>).find((task) => task.task_key === taskKey)!;

describe("a :name parameter in a pipeline's SQL with no value", () => {
  test("is one warning per pipeline and name, on the line that reads it", async () => {
    const { warnings } = await inspect();
    expect(warnings.map((issue) => `${key(issue)} ${path.basename(issue.file!)}:${issue.line} ${issue.title}`).sort()).toEqual([
      'in_configuration region.sql:2 ":region" may have no value. Job "nightly" runs pipeline "in_configuration" without it, so the run may fail.',
      'letter_case region.sql:2 ":region" may have no value. Pipeline "letter_case" has "Region" under parameters, and letter case counts, so the run may fail.',
      'notebook notebook.sql:6 ":region" may have no value. Job "nightly" runs pipeline "notebook" without it, so the run may fail.',
      'one_job_passes region.sql:2 ":region" may have no value. Job "nightly" runs pipeline "one_job_passes" without it, so the run may fail.',
      'orders orders.sql:2 ":catalog" may have no value. Job "nightly" runs pipeline "orders" without it, so the run may fail.',
      'orders orders.sql:3 ":region" may have no value. Job "nightly" runs pipeline "orders" without it, so the run may fail.',
    ]);
    expect(new Set(warnings.map((issue) => issue.severity))).toEqual(new Set(["warning"]));
  });

  test("names the other places that read it, and shows what to write", async () => {
    const { warnings } = await inspect();
    const find = (pipeline: string, name = "region") => warnings.find((issue) => issue.id === `pipeline-parameter:resources.pipelines.${pipeline}:${name}`)!;
    expect(find("orders").detail).toBe("Also read at src/region.sql:2");
    expect(find("orders", "catalog").detail).toBeUndefined();
    expect(find("orders").fixHint).toBe('Add region under parameters in pipeline "orders" or in job "nightly".');
    expect(find("in_configuration").fixHint).toBe('Add region under parameters in pipeline "in_configuration" or in job "nightly". The one under configuration only fills ${region}.');
    expect(find("letter_case").fixHint).toBe('Write the name the same way in both places: ":region" here, "Region" in pipeline "letter_case".');
  });

  test("a name one mistake away is offered in the fix, unless the SQL reads that one too", async () => {
    const hint = async (parameters: Settings) => (await inspect((pipelines) => { pipelines.orders!.parameters = parameters; }))
      .warnings.find((issue) => issue.id.endsWith("orders:region"))!.fixHint;
    expect(await hint({ regoin: "eu" })).toContain('There is a "regoin": if you meant that one, use the same name here.');
    expect(await hint({ start_date: "x", catalog: "main" })).not.toContain("There is");
  });

  test("two jobs are named, more are counted", async () => {
    const more = (names: string[]): Edit => (_, jobs) => {
      for (const name of names) jobs[name] = { tasks: [{ task_key: "a", pipeline_task: { pipeline_id: "${resources.pipelines.notebook.id}" } }] };
    };
    const title = async (names: string[]) => (await inspect(more(names))).warnings.find((issue) => key(issue) === "notebook")!.title;
    expect(await title(["hourly"])).toContain('Jobs "nightly" and "hourly" run pipeline "notebook" without it');
    expect(await title(["hourly", "monthly"])).toContain('3 jobs run pipeline "notebook" without it');
  });

  test("near miss (sql_parameter_not_set): a value from the pipeline, the task or the job, and colons that are no parameter, get no warning", async () => {
    const { warnings, notes } = await inspect();
    for (const quiet of ["all_given", "given_by_the_task", "given_by_the_job", "near_misses"]) {
      expect(keysOf([...warnings, ...notes])).not.toContain(quiet);
    }
  });

  test("near miss: with no target picked, a value that any target gives counts; with one, only its own", async () => {
    expect(keysOf((await inspect()).warnings)).not.toEqual(expect.arrayContaining(["given_by_a_target"]));
    expect(keysOf((await inspect()).warnings)).not.toEqual(expect.arrayContaining(["job_given_by_a_target"]));
    const dev = await inspect((_, __, bundle) => { delete bundle.targets; }, "dev");
    expect(keysOf(dev.warnings)).toEqual(expect.arrayContaining(["given_by_a_target", "job_given_by_a_target"]));
  });

  test("near miss: names the files don't settle leave the pipeline unjudged", async () => {
    const edits: Edit[] = [
      (pipelines) => { pipelines.notebook!.parameters = "${var.parameters}"; },
      (pipelines) => { pipelines.notebook!.parameters = { "${var.name}": "x" }; },
      (_, jobs) => { jobs.nightly!.parameters = "${var.parameters}"; },
      (_, jobs) => { jobs.nightly!.parameters = [{ name: "${var.name}", default: "x" }]; },
      (_, __, bundle) => { bundle.targets = { prod: { resources: { pipelines: { notebook: "${var.pipeline}" } } } } as unknown as NonNullable<ParsedBundleConfig["targets"]>; },
      (_, __, bundle) => { bundle.targets = { prod: { resources: { jobs: { nightly: { parameters: "${var.parameters}" } } } } } as unknown as NonNullable<ParsedBundleConfig["targets"]>; },
    ];
    for (const edit of edits) expect(keysOf((await inspect(edit)).warnings)).not.toContain("notebook");
    const task: Edit = (_, jobs) => { taskOf(jobs.nightly!, "in_configuration").pipeline_task.parameters = "${var.parameters}"; };
    expect(keysOf((await inspect(task)).warnings)).not.toContain("in_configuration");
  });

  test("near miss: a job's name in another letter case wasn't tested, so it isn't judged", async () => {
    const { warnings } = await inspect((_, jobs) => { taskOf(jobs.nightly!, "in_configuration").pipeline_task.parameters = { REGION: "eu" }; });
    expect(keysOf(warnings)).not.toContain("in_configuration");
  });

  test("empty parameters are the same as none", async () => {
    const { warnings } = await inspect((pipelines, jobs) => { pipelines.notebook!.parameters = null; jobs.nightly!.parameters = null; });
    expect(keysOf(warnings)).toContain("notebook");
  });

  test("a pipeline no job of the bundle runs gets one note, as whoever starts it may pass a value", async () => {
    const { notes, warnings } = await inspect((pipelines) => { pipelines.no_job!.libraries = pipelines.orders!.libraries; });
    expect(keysOf(warnings)).not.toContain("no_job");
    expect(notes.map((issue) => [issue.severity, issue.title, issue.fixHint])).toEqual([[
      "info",
      'Not checked whether ":catalog", ":start_date", ":region" get a value: the bundle doesn\'t show what starts pipeline "no_job".',
      'Add catalog, start_date, region under parameters in pipeline "no_job" to give each a value on every run.',
    ]]);
    expect((await inspect()).notes.map((issue) => issue.title)).toEqual([
      'Not checked whether ":region" gets a value: the bundle doesn\'t show what starts pipeline "no_job".',
    ]);
  });

  test("near miss: no note when a job that only a target has runs the pipeline", async () => {
    const { notes } = await inspect((_, __, bundle) => {
      bundle.targets = { prod: { resources: { jobs: { only_prod: { tasks: [{ task_key: "a", pipeline_task: { pipeline_id: "${resources.pipelines.no_job.id}" } }] } } } } } as unknown as NonNullable<ParsedBundleConfig["targets"]>;
    });
    expect(notes).toEqual([]);
  });

  test("a CLI that doesn't know the field drops it and says so, so nothing more is said", async () => {
    const dropped = (yamlPath: string): ValidationIssue[] => [{ severity: "warning", message: "unknown field: parameters", diagnostics: [{ severity: "warning", message: "unknown field: parameters", yamlPath }] } as unknown as ValidationIssue];
    for (const yamlPath of ["resources.pipelines.orders", "resources.jobs.nightly.tasks[0].pipeline_task"]) {
      expect((await inspect(undefined, undefined, dropped(yamlPath))).warnings).toEqual([]);
    }
    expect((await inspect(undefined, undefined, dropped("resources.jobs.nightly.tasks[0]"))).warnings).not.toEqual([]);
  });

  test("a file that can't be read is named, and only .sql files are read", async () => {
    const failed: string[] = [];
    const file = (name: string) => path.join(bundleRoot, "src", name);
    expect(await pipelineParameterReads([file("region.sql"), file("gone.sql"), file("gone.py"), file("gone.ipynb")], (at) => failed.push(at)))
      .toEqual([{ name: "region", file: file("region.sql"), line: 2 }]);
    expect(failed).toEqual([file("gone.sql")]);
  });
});
