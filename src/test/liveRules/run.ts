/**
 * Deploys and runs each live rule probe on a real workspace and compares what happens with what
 * the rule says (#650). Local only: it needs a sign-in, so it never runs in GitHub Actions.
 *
 *   npm run live-rules -- --profile <profile> [--cli <databricks>] [--runs 2] [--probe <id>]... [--variant <name>]... [--show-output]
 *
 * Each variant runs `--runs` times, under a new bundle name each time. Everything a run makes
 * is removed after it: `bundle destroy`, then its `.bundle/<name>` folder, then checked gone.
 * A run that got no compute says nothing about the rule: it is tried again, up to 3 times.
 * Exits 1 when a confirmed step differs, a result isn't known or something couldn't be removed.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { forEachIterationProblems, jobSettingsProblems, taskResultProblems, judge, loadProbes, probeProblems, STEPS, writeVariant, type ForEachIteration, type StepResult, type VariantExpectation } from "./probes.js";
import { runErrors } from "./runErrors.js";

const { values } = parseArgs({
  options: {
    profile: { type: "string" },
    record: { type: "string" },
    cli: { type: "string", default: "databricks" },
    runs: { type: "string", default: "2" },
    probe: { type: "string", multiple: true },
    /** Print the last lines of every failing step, not only of differing ones: to read why, in discover mode. */
    "show-output": { type: "boolean", default: false },
    /** Only these variants, e.g. `broken`. */
    variant: { type: "string", multiple: true },
    probes: { type: "string", default: path.resolve(__dirname, "../../src/test/liveRules/probes") },
  },
});
if (!values.profile) throw new Error("--profile is required: the probes deploy to that workspace.");
const profile = values.profile;
const runs = Number(values.runs);

/** A step's whole run can take a while: a serverless job starts in a few minutes. */
const STEP_TIMEOUT_MS = 30 * 60 * 1000;

function cli(args: string[], cwd?: string): { ok: boolean; output: string; stdout: string } {
  const result = spawnSync(values.cli!, [...args, "-p", profile], { cwd, encoding: "utf8", timeout: STEP_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, stdout: result.stdout ?? "", output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? String(result.error) : ""}` };
}

const STEP_ARGS: Record<(typeof STEPS)[number], string[]> = {
  validate: ["bundle", "validate", "-t", "probe"],
  deploy: ["bundle", "deploy", "-t", "probe", "--auto-approve"],
  run: ["bundle", "run", "probe", "-t", "probe"],
};

function checkForEachFailure(expected: NonNullable<VariantExpectation["forEachFailure"]>, output: string): string[] {
  const runId = /\/runs?\/(\d+)/.exec(output)?.[1];
  if (!runId) return ["Could not find the job run ID to read its iterations."];
  try {
    const run = JSON.parse(cli(["jobs", "get-run", runId, "-o", "json"]).stdout) as {
      tasks?: Array<{ task_key: string; run_id?: number }>;
    };
    const loopId = run.tasks?.find((task) => task.task_key === expected.task)?.run_id;
    if (loopId === undefined) return [`Could not find the run ID of loop ${expected.task}.`];
    const loop = JSON.parse(cli(["jobs", "get-run", String(loopId), "-o", "json"]).stdout) as {
      iterations?: ForEachIteration[];
    };
    return forEachIterationProblems(expected, loop.iterations ?? [], (id) => {
      const result = cli(["jobs", "get-run-output", String(id), "-o", "json"]);
      if (!result.ok) return undefined;
      return (JSON.parse(result.stdout) as { error?: string }).error;
    });
  } catch {
    return [`Could not read iteration results for loop ${expected.task}.`];
  }
}

const me = cli(["current-user", "me", "-o", "json"]);
if (!me.ok) throw new Error(`Can't sign in with profile ${profile}:\n${me.output}`);
const user = (JSON.parse(me.output.slice(me.output.indexOf("{"))) as { userName: string }).userName;
// Read from the profile each time, so no workspace's ID is ever written in a probe.
const workspaceId = (JSON.parse(cli(["auth", "profiles", "--skip-validate", "-o", "json"]).stdout) as {
  profiles?: Array<{ name: string; workspace_id?: string }>;
}).profiles?.find(({ name }) => name === profile)?.workspace_id;
const cliVersion = spawnSync(values.cli!, ["--version"], { encoding: "utf8" }).stdout.trim();

const probes = loadProbes(values.probes!).filter((probe) => !values.probe || values.probe.includes(probe.id));
const problems = probes.flatMap(probeProblems);
if (problems.length > 0) throw new Error(`Probe files are wrong:\n${problems.join("\n")}`);

/** How often a run is tried when the workspace has no compute for it, and how long to wait in between. */
const ATTEMPTS = 3;
const WAIT_MS = 60 * 1000;

const readJson = (args: string[]): unknown => {
  const result = cli([...args, "-o", "json"]);
  try { return result.ok ? JSON.parse(result.stdout) : undefined; } catch { return undefined; }
};

let differs = 0;
let notKnown = 0;
const leftovers: string[] = [];
console.log(`${cliVersion}, profile ${profile}, ${probes.length} probes, ${runs} runs each\n`);
for (const probe of probes) {
  for (const [variant, expected] of Object.entries(probe.variants)) {
    if (values.variant && !values.variant.includes(variant)) continue;
    for (let run = 1, attempt = 1; run <= runs; attempt++) {
      const id = Math.random().toString(36).slice(2, 8);
      const name = `dbi-probe-${probe.id}-${variant}-${run}-${id}`.replace(/_/g, "-").toLowerCase();
      const dir = mkdtempSync(path.join(tmpdir(), "dbi-probe-"));
      writeVariant(probe, variant, dir, { name, id, ...(workspaceId ? { workspaceId } : {}) });
      const results: StepResult[] = [];
      const readbackProblems: string[] = [];
      const evidence: Record<string, unknown> = { name, profile, cliVersion, probe: probe.id, variant, run, results };
      try {
        for (const step of STEPS) {
          if (expected[step] === undefined) break;
          const { ok, output } = cli(STEP_ARGS[step], dir);
          const runId = step === "run" && !ok ? /\/runs?\/(\d+)/.exec(output)?.[1] : undefined;
          results.push({ step, outcome: ok ? "pass" : "fail", output, ...(runId ? { errors: runErrors(runId, readJson) } : {}) });
          if ((values.record || expected.jobSettingsPresent || expected.jobSettingsAbsent) && step === "deploy" && ok) {
            const summary = cli(["bundle", "summary", "-t", "probe", "-o", "json"], dir);
            try {
              const parsed = JSON.parse(summary.stdout) as { resources?: { jobs?: { probe?: { id?: string } } } };
              if (parsed.resources?.jobs?.probe?.id) evidence.job = cli(["jobs", "get", parsed.resources.jobs.probe.id, "-o", "json"]).stdout;
            } catch { evidence.summary = summary.output; }
            if (expected.jobSettingsPresent || expected.jobSettingsAbsent) {
              let job: unknown;
              try { job = JSON.parse(String(evidence.job)); } catch { /* Report unavailable evidence below. */ }
              readbackProblems.push(...jobSettingsProblems(expected, job));
            }
          }
          if ((expected.tasksSkipped || expected.tasksRan) && step === "run") {
            const id = /\/runs\/(\d+)/.exec(output)?.[1];
            const codes = new Map<string, string>();
            try {
              const tasks = (JSON.parse(cli(["jobs", "get-run", id ?? "", "-o", "json"]).stdout) as {
                tasks?: Array<{ task_key: string; status?: { termination_details?: { code?: string } } }>;
              }).tasks ?? [];
              for (const task of tasks) codes.set(task.task_key, task.status?.termination_details?.code ?? "");
            } catch { /* Every named task is then reported missing. */ }
            readbackProblems.push(...taskResultProblems(expected, codes));
          }
          if (expected.forEachFailure && step === "run" && !ok) {
            readbackProblems.push(...checkForEachFailure(expected.forEachFailure, output));
          }
          if (values.record && step === "run") {
            const id = /\/runs\/(\d+)/.exec(output)?.[1];
            if (id) {
              const details = cli(["jobs", "get-run", id, "-o", "json"]);
              evidence.runDetails = details.stdout;
              try {
                const tasks = (JSON.parse(details.stdout) as { tasks?: Array<{ task_key: string; run_id: number }> }).tasks ?? [];
                evidence.taskOutputs = tasks.map((task) => ({ task: task.task_key, runId: task.run_id, output: cli(["jobs", "get-run-output", String(task.run_id), "-o", "json"]).stdout }));
              } catch { /* The step output remains available when details are unavailable. */ }
            }
          }
          if (!ok) break;
        }
      } finally {
        // Destroy even after a failed deploy, which can leave part of it behind.
        if (results.some((result) => result.step === "deploy")) cli(["bundle", "destroy", "-t", "probe", "--auto-approve"], dir);
        // A validate with a sign-in makes the target's empty files folder too.
        const folder = `/Workspace/Users/${user}/.bundle/${name}`;
        cli(["workspace", "delete", folder, "--recursive"]);
        if (cli(["workspace", "get-status", folder]).ok) leftovers.push(folder);
        for (const table of probe.tables ?? []) {
          const fullName = table.replaceAll("__NAME__", name).replaceAll("__ID__", id);
          cli(["tables", "delete", fullName]);
          if (cli(["tables", "get", fullName]).ok) leftovers.push(fullName);
        }
        evidence.folderRemoved = !leftovers.includes(folder);
        if (values.record) {
          mkdirSync(values.record, { recursive: true });
          writeFileSync(path.join(values.record, `${probe.id}-${variant}-${run}.json`), JSON.stringify(evidence, null, 2));
        }
        rmSync(dir, { recursive: true, force: true });
      }
      const verdict = judge(expected, results);
      if (verdict.notKnown && attempt < ATTEMPTS) {
        console.log(`again   ${probe.id} ${variant} run ${run}: ${verdict.notKnown}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
        continue;
      }
      const matches = verdict.matches && readbackProblems.length === 0;
      if (verdict.notKnown) notKnown++;
      else if (!matches) differs++;
      console.log(verdict.notKnown
        ? `UNKNOWN ${probe.id} ${variant} run ${run}: ${verdict.notKnown}, ${ATTEMPTS} times. Run it again later.`
        : `${matches ? "ok     " : "DIFFERS"} ${probe.id} ${variant} run ${run}: first failure ${verdict.firstFailure}`);
      run++;
      attempt = 0;
      for (const line of verdict.lines) console.log(`          ${line}`);
      for (const line of readbackProblems) console.log(`          ${line}`);
      if (!matches || values["show-output"]) {
        const failed = results.find((result) => result.outcome === "fail") ?? results.at(-1);
        if (failed) console.log(`          ${failed.step} said: ${failed.output.trim().split("\n").filter((line) => line.trim()).slice(-4).join(" / ").slice(0, 600)}`);
        for (const error of new Set(failed?.errors)) console.log(`          error: ${error.replace(/\s+/g, " ").slice(0, 400)}`);
      }
    }
  }
}
console.log(`\n${differs} differing, ${notKnown} not known, ${leftovers.length} not removed${leftovers.length ? `: ${leftovers.join(", ")}` : ""}`);
if (differs > 0 || notKnown > 0 || leftovers.length > 0) process.exitCode = 1;
