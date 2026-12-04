import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

// Each case has its own caller, so INTERNAL_ERROR cannot block another experiment.
// Children report widgets without asserting the result. The harness checks controls.
const { values } = parseArgs({ options: {
  profile: { type: "string" }, runs: { type: "string", default: "2" },
  output: { type: "string" }, record: { type: "boolean", default: false },
  "record-file": { type: "string" },
  case: { type: "string", multiple: true },
} });
if (!values.profile) throw new Error("--profile is required; this deploys and runs real jobs.");
const repeats = Number(values.runs);
if (!Number.isInteger(repeats) || repeats < 1 || (values.record && repeats < 2)) {
  throw new Error("--runs must be positive; --record requires at least two repeats.");
}
const caseFile = new URL("./probe-run-job-parameters.cases.json", import.meta.url);
const recordedFile = values["record-file"] ? path.resolve(values["record-file"]) : new URL("./probe-run-job-parameters.recorded.json", import.meta.url);
const allCases = JSON.parse(readFileSync(caseFile, "utf8"));
const cases = allCases.filter((item) => !values.case || values.case.includes(item.id));
if (!cases.length || values.case?.some((id) => !allCases.some((item) => item.id === id))) throw new Error("Unknown or empty case selection.");
if (values.record && values.case && !values["record-file"]) throw new Error("Use --record-file for a subset so the full baseline is preserved.");
const dir = mkdtempSync(path.join(tmpdir(), "dbi-run-job-parameters-"));
const name = `dbi-run-job-parameters-${Date.now()}`;
const report = { date: new Date().toISOString().slice(0, 10), cli: "", bundle: name, config: null, steps: [], runs: [], cleanup: {} };
let deployed = false;
let folder;
let jobIds = [];
let activeRun;
const missing = (result) => !result.ok && /does not exist|doesn't exist|RESOURCE_DOES_NOT_EXIST/i.test(result.output);
function save() {
  if (!values.output) return;
  const file = path.resolve(values.output);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
}
function cli(args, { allowFailure = false, json = false } = {}) {
  const result = spawnSync("databricks", args[0] === "--version" ? args : [...args, "--profile", values.profile], {
    cwd: dir, encoding: "utf8", timeout: 20 * 60 * 1000, maxBuffer: 32 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0 && !allowFailure) throw new Error(`${args.join(" ")}: ${output || result.error}`);
  return json ? JSON.parse(result.stdout) : { ok: result.status === 0, output };
}
async function waitForRun(id) {
  const deadline = Date.now() + 20 * 60 * 1000;
  while (Date.now() < deadline) {
    const run = cli(["jobs", "get-run", String(id), "-o", "json"], { json: true });
    if (["TERMINATED", "SKIPPED", "INTERNAL_ERROR"].includes(run.state?.life_cycle_state)) return run;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  throw new Error(`Timed out waiting for run ${id}.`);
}
function runTask(item) {
  const task = { task_key: "call", run_job_task: { job_id: `\${resources.jobs.${item.child ?? "child"}.id}` } };
  if (Object.hasOwn(item, "parameters")) task.run_job_task.job_parameters = item.parameters;
  return item.loop ? {
    task_key: "loop", for_each_task: { inputs: JSON.stringify(item.loop), concurrency: 1, task },
  } : task;
}
function inspectCall(task) {
  const output = cli(["jobs", "get-run-output", String(task.run_id), "-o", "json"], { json: true });
  const evidence = { task, output };
  const childId = output.run_job_output?.run_id;
  if (childId) {
    evidence.child = cli(["jobs", "get-run", String(childId), "-o", "json"], { json: true });
    evidence.outputs = (evidence.child.tasks ?? []).map((entry) => cli(["jobs", "get-run-output", String(entry.run_id), "-o", "json"], { json: true }));
  }
  return evidence;
}
function summarize(evidence) {
  return {
    state: evidence.task.state.result_state,
    message: evidence.task.state.state_message,
    ...(evidence.child ? {
      childState: evidence.child.state.result_state,
      widgets: evidence.outputs.map((item) => item.notebook_output?.result ? JSON.parse(item.notebook_output.result) : { error: item.error }),
    } : {}),
  };
}
try {
  report.cli = cli(["--version"]).output.trim();
  const user = cli(["current-user", "me", "-o", "json"], { json: true }).userName;
  folder = `/Workspace/Users/${user}/.bundle/${name}`;
  writeFileSync(path.join(dir, "child.py"), "# Databricks notebook source\nimport json\ndbutils.notebook.exit(json.dumps(dbutils.widgets.getAll(), sort_keys=True))\n");
  const common = { tags: { aidevkit_project: "ai-dev-kit" }, performance_target: "PERFORMANCE_OPTIMIZED", max_concurrent_runs: 1, queue: { enabled: true } };
  const jobs = {
    child: { ...common, name: `${name}-child`, parameters: [{ name: "env", default: "child-default" }, { name: "child_only", default: "child-only-default" }], tasks: [{ task_key: "inspect", notebook_task: { notebook_path: "./child.py" } }] },
    plain: { ...common, name: `${name}-plain`, tasks: [{ task_key: "inspect", notebook_task: { notebook_path: "./child.py", base_parameters: { local: "task-default" } } }] },
  };
  for (const item of cases) {
    const parameters = Object.hasOwn(item, "parentParameters") ? item.parentParameters : { source: "parent-sentinel", empty: "" };
    jobs[item.id] = { ...common, name: `${name}-${item.id}`, parameters: Object.entries(parameters).map(([key, value]) => ({ name: key, default: value })), tasks: [runTask(item)] };
  }
  report.config = { bundle: { name }, targets: { probe: { default: true, mode: "development" } }, resources: { jobs } };
  // JSON is valid YAML and avoids quoting dynamic reference strings by hand.
  writeFileSync(path.join(dir, "databricks.yml"), JSON.stringify(report.config, null, 2));
  for (const step of ["validate", "deploy"]) {
    if (step === "deploy") deployed = true;
    const result = cli(["bundle", step, "-t", "probe", ...(step === "deploy" ? ["--auto-approve"] : [])], { allowFailure: true });
    report.steps.push({ step, ...result }); save();
    console.log(`${step}: ${result.ok ? "pass" : "fail"}`);
    if (!result.ok) throw new Error(result.output);
  }
  const summary = cli(["bundle", "summary", "-t", "probe", "-o", "json"], { json: true });
  jobIds = Object.values(summary.resources.jobs).map((job) => job.id);
  for (let iteration = 1; iteration <= repeats; iteration++) {
    for (const item of cases) {
      console.log(`${iteration}/${repeats} ${item.id}: starting`);
      const request = { job_id: Number(summary.resources.jobs[item.id].id), ...(item.runParameters ? { job_parameters: item.runParameters } : {}) };
      const { run_id } = cli(["jobs", "run-now", "--json", JSON.stringify(request), "--no-wait", "-o", "json"], { json: true });
      activeRun = run_id;
      const parent = await waitForRun(run_id);
      activeRun = undefined;
      const evidence = { iteration, case: item.id, parent, calls: [] };
      report.runs.push(evidence); save();
      const task = parent.tasks[0];
      if (item.loop) {
        evidence.loop = cli(["jobs", "get-run", String(task.run_id), "-o", "json"], { json: true });
        if (evidence.loop.next_page_token) throw new Error("Unexpected pagination; iteration evidence is incomplete.");
        evidence.calls = (evidence.loop.iterations ?? []).map(inspectCall);
      } else evidence.calls = [inspectCall(task)];
      evidence.result = { parentState: parent.state.result_state, calls: evidence.calls.map(summarize) };
      save();
      console.log(`${iteration}/${repeats} ${item.id}: ${JSON.stringify(evidence.result)}`);
      if (item.known) {
        const result = evidence.result.calls[0];
        if (result?.state !== item.known.state || (item.known.errorContains && !result.message.includes(item.known.errorContains)) || Object.entries(item.known.widgets ?? {}).some(([key, value]) => result.widgets?.[0]?.[key] !== value)) {
          throw new Error(`${item.id}: confirmed baseline differs; inspect evidence.`);
        }
      }
      if (item.loop && evidence.calls.length !== item.loop.length) throw new Error(`${item.id}: missing loop iterations.`);
    }
  }
} finally {
  if (activeRun) {
    cli(["jobs", "cancel-run", String(activeRun)], { allowFailure: true });
    await waitForRun(activeRun);
  }
  if (deployed) report.cleanup.destroy = cli(["bundle", "destroy", "-t", "probe", "--auto-approve"], { allowFailure: true });
  report.cleanup.jobsAbsent = jobIds.map((id) => ({ id, absent: missing(cli(["jobs", "get", String(id)], { allowFailure: true })) }));
  if (folder) {
    report.cleanup.deleteFolder = cli(["workspace", "delete", folder, "--recursive"], { allowFailure: true });
    report.cleanup.folderAbsent = missing(cli(["workspace", "get-status", folder], { allowFailure: true }));
  }
  save();
  if ((deployed && !report.cleanup.destroy?.ok) || (folder && !report.cleanup.folderAbsent) || report.cleanup.jobsAbsent.some((job) => !job.absent)) {
    console.error(`Local deployment state retained for cleanup: ${dir}`);
    throw new Error(`Cleanup could not be confirmed: ${JSON.stringify(report.cleanup)}`);
  }
  rmSync(dir, { recursive: true, force: true });
  console.log("Cleanup confirmed.");
}
const compact = {
  date: report.date, cli: report.cli, workspace: "Databricks Free Edition (AWS)",
  performanceTarget: "PERFORMANCE_OPTIMIZED", repeats,
  deployment: Object.fromEntries(report.steps.map((step) => [step.step, step.ok ? "pass" : "fail"])),
  cases: cases.map((item) => {
    const results = report.runs.filter((run) => run.case === item.id).map((run) => run.result);
    if (results.length !== repeats || results.some((result) => JSON.stringify(result) !== JSON.stringify(results[0]))) throw new Error(`${item.id}: repeats disagree.`);
    return { ...item, observed: results[0] };
  }),
  cleanup: { destroy: report.cleanup.destroy.ok, jobsAbsent: report.cleanup.jobsAbsent.every((job) => job.absent), folderAbsent: report.cleanup.folderAbsent },
};
if (values.record) writeFileSync(recordedFile, JSON.stringify(compact, null, 2) + "\n");
else {
  const recorded = JSON.parse(readFileSync(recordedFile, "utf8"));
  for (const item of compact.cases) {
    const previous = recorded.cases?.find((entry) => entry.id === item.id);
    if (JSON.stringify(previous?.observed) !== JSON.stringify(item.observed)) throw new Error(`${item.id}: differs from recorded evidence (or is unrecorded).`);
  }
}
console.log(`${cases.length} cases × ${repeats} repeats agree. ${values.record ? "Recorded results." : "Match recorded results."}`);
