/**
 * Live rule probes (#650): small bundles, a broken one and a working one per rule, with what
 * each step should do when deployed and run on a real workspace. Rules the inspector relies on
 * were each confirmed on one Databricks CLI version; re-running the probes on a new release
 * shows when Databricks changed the behaviour a check depends on.
 *
 * A probe folder holds `rule.json` and one folder per variant (`broken`, `working`), each a
 * bundle whose `databricks.yml` writes its name as `__NAME__` and has a target `probe` and a
 * job, pipeline or script `probe`, which is what is run. The runner gives each run a unique name, so runs never share a workspace folder.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { noCapacity } from "./runErrors.js";

export const STEPS = ["validate", "deploy", "run"] as const;
export type Step = (typeof STEPS)[number];

/** `unknown`: not confirmed yet; the run reports what happens without failing (discover mode). */
export type Expected = "pass" | "fail" | "unknown";
export type Outcome = "pass" | "fail" | "skipped";

export interface VariantExpectation {
  validate: Expected;
  deploy?: Expected;
  run?: Expected;
  /** Text the failing step's output must contain, so a failure for another reason isn't a match. */
  failsWith?: string;
  /** Text `bundle validate` must print. For a mistake the CLI only warns about, which stops nothing. */
  validateSays?: string;
  /** Values for the bundle's variables, as someone deploying it passes them: not in the bundle's files. */
  variables?: Record<string, string>;
  /** Read back the deployed job: needed for silent drops that a manual run cannot expose. */
  jobSettingsPresent?: string[];
  jobSettingsAbsent?: string[];
  /**
   * Tasks the run must skip, or must run. For silent rules where the run succeeds but a task
   * is skipped (#918); the runner reads each task's result from the run.
   */
  tasksSkipped?: string[];
  tasksRan?: string[];
  /** Check the nested runs when the job summary only says some iterations failed. */
  forEachFailure?: { task: string; message: string; succeeded: number };
}

export interface ForEachIteration {
  run_id?: number;
  status?: { termination_details?: { code?: string; message?: string } };
  state?: { result_state?: string; state_message?: string };
}

/** Require one failure with the expected message and the specified number of successful iterations. */
export function forEachIterationProblems(
  expected: NonNullable<VariantExpectation["forEachFailure"]>,
  iterations: readonly ForEachIteration[],
  readError: (runId: number) => string | undefined,
): string[] {
  const problems: string[] = [];
  let succeeded = 0;
  let expectedFailures = 0;
  for (const iteration of iterations) {
    const termination = iteration.status?.termination_details;
    if (termination?.code === "SUCCESS" || iteration.state?.result_state === "SUCCESS") {
      succeeded++;
      continue;
    }
    const messages = [termination?.message, iteration.state?.state_message];
    if (!messages.some((message) => message?.includes(expected.message)) && iteration.run_id !== undefined) {
      messages.push(readError(iteration.run_id));
    }
    if (messages.some((message) => message?.includes(expected.message))) expectedFailures++;
    else problems.push(`Iteration ${iteration.run_id ?? "with no run ID"} did not report "${expected.message}".`);
  }
  if (expectedFailures !== 1) problems.push(`Expected one iteration of ${expected.task} to fail with "${expected.message}", got ${expectedFailures}.`);
  if (succeeded !== expected.succeeded) problems.push(`Expected ${expected.succeeded} successful iterations of ${expected.task}, got ${succeeded}.`);
  return problems;
}

/** What went wrong with the tasks a variant names, given each task's result code from the run. */
export function taskResultProblems(expected: VariantExpectation, codes: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const task of expected.tasksSkipped ?? []) {
    const code = codes.get(task);
    if (code !== "SKIPPED") problems.push(`Task ${task} should be skipped, but was ${code ?? "missing"}.`);
  }
  for (const task of expected.tasksRan ?? []) {
    const code = codes.get(task);
    if (code !== "SUCCESS") problems.push(`Task ${task} should run, but was ${code ?? "missing"}.`);
  }
  return problems;
}

export function jobSettingsProblems(expected: VariantExpectation, job: unknown): string[] {
  const settings = (job as { settings?: unknown } | undefined)?.settings;
  const valueAt = (path: string) => path.split(".").reduce<unknown>((value, key) =>
    typeof value === "object" && value !== null && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key] : undefined, settings);
  if (!settings) return ["Could not read back the deployed job settings."];
  return [
    ...(expected.jobSettingsPresent ?? []).filter(path => valueAt(path) === undefined).map(path => `Deployed job is missing ${path}.`),
    ...(expected.jobSettingsAbsent ?? []).filter(path => valueAt(path) !== undefined).map(path => `Deployed job unexpectedly retains ${path}.`),
  ];
}

export interface Probe {
  id: string;
  /** The finding code the rule backs, as in docs/checks.md. */
  check: string;
  issue: number;
  /** The mistake in the `broken` bundle, and what comes of it, for docs/tested-rules.md. */
  mistake: string;
  happens: string;
  /** Where the rule is written down, and what its test needs or leaves out. */
  note: string;
  /** The last time every variant ran and did what `variants` says, and how often each ran. */
  tested: { cli: string; date: string; runs: number };
  variants: Record<string, VariantExpectation>;
  /**
   * Tables a run makes, as catalog.schema.table with `__NAME__` or `__ID__` for the run's own part.
   * Deleting a pipeline doesn't drop its tables, so the runner drops these and checks they are gone.
   */
  tables?: string[];
  folder: string;
}

export function loadProbes(root: string): Probe[] {
  return readdirSync(root)
    .filter((name) => statSync(path.join(root, name)).isDirectory())
    .sort()
    .map((id) => {
      const folder = path.join(root, id);
      const rule = JSON.parse(readFileSync(path.join(folder, "rule.json"), "utf8")) as Omit<Probe, "id" | "folder">;
      return { ...rule, id, folder };
    });
}

function textFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? textFiles(file) : /\.(ya?ml|py|sql|toml|json)$/.test(name) ? [file] : [];
  });
}

/**
 * Puts a variant's bundle in `dir`, under this name. `id` is the short part, for names with a length
 * limit. Without `workspaceId`, a made-up one: enough for every reader that doesn't deploy.
 */
export function writeVariant(probe: Probe, variant: string, dir: string, { name, id, workspaceId = "1234567890" }: { name: string; id: string; workspaceId?: string }): void {
  cpSync(path.join(probe.folder, variant), dir, { recursive: true });
  for (const file of textFiles(dir)) writeFileSync(file, readFileSync(file, "utf8").replaceAll("__NAME__", name).replaceAll("__ID__", id).replaceAll("__WORKSPACE_ID__", workspaceId));
  const { variables } = probe.variants[variant]!;
  if (variables) {
    const values = path.join(dir, ".databricks/bundle/probe");
    mkdirSync(values, { recursive: true });
    writeFileSync(path.join(values, "variable-overrides.json"), JSON.stringify(variables));
  }
}

/** Problems with a probe's files, before anything is deployed. */
export function probeProblems(probe: Probe): string[] {
  const problems: string[] = [];
  for (const [variant, expected] of Object.entries(probe.variants)) {
    const bundle = path.join(probe.folder, variant, "databricks.yml");
    if (!existsSync(bundle)) {
      problems.push(`${probe.id}/${variant}: no databricks.yml`);
      continue;
    }
    const text = readFileSync(bundle, "utf8");
    if (!text.includes("__NAME__")) problems.push(`${probe.id}/${variant}: the bundle name isn't __NAME__`);
    // The runner passes `-t probe`. Read from the YAML: a job named probe is not a target.
    const targets = (parse(text) as { targets?: Record<string, unknown> } | null)?.targets;
    if (!Object.hasOwn(targets ?? {}, "probe")) problems.push(`${probe.id}/${variant}: no target named probe`);
    // Steps run in order and stop at the first failure, so nothing may follow a "fail".
    const listed = STEPS.filter((step) => expected[step] !== undefined);
    if (listed.join() !== STEPS.slice(0, listed.length).join()) problems.push(`${probe.id}/${variant}: steps must start at validate with none missing`);
    const failAt = listed.findIndex((step) => expected[step] === "fail");
    if (failAt !== -1 && failAt < listed.length - 1) problems.push(`${probe.id}/${variant}: a step follows a failing one`);
    if (expected.forEachFailure && expected.run !== "fail") problems.push(`${probe.id}/${variant}: forEachFailure requires a failing run`);
    if (Object.values(expected).includes("fail") && !expected.failsWith && !expected.forEachFailure) problems.push(`${probe.id}/${variant}: say which error it fails with, in failsWith`);
  }
  if (!probe.variants.broken || !probe.variants.working) problems.push(`${probe.id}: needs a broken and a working variant`);
  return problems;
}

export interface StepResult {
  step: Step;
  outcome: Outcome;
  output: string;
  /** The errors behind a failed run, which `output` may leave out. */
  errors?: string[];
}

export interface Verdict {
  /** Every listed step matched (unknown steps always do). */
  matches: boolean;
  /** Why this run says nothing about the rule, neither for nor against it: it never got compute. */
  notKnown?: string;
  /** The first step that failed, or "none". */
  firstFailure: Step | "none";
  lines: string[];
}

/** Compares a variant's results with what it should do. */
export function judge(expected: VariantExpectation, results: readonly StepResult[]): Verdict {
  const lines: string[] = [];
  let matches = true;
  for (const step of STEPS) {
    const want = expected[step];
    if (want === undefined) continue;
    const got = results.find((result) => result.step === step)?.outcome ?? "skipped";
    const ok = want === "unknown" || want === got;
    if (!ok) matches = false;
    lines.push(`${step}: expected ${want}, got ${got}${ok ? "" : "  <-- differs"}`);
  }
  const failed = results.find((result) => result.outcome === "fail");
  const said = failed ? [failed.output, ...(failed.errors ?? [])].join("\n") : "";
  const asExpected = failed && expected[failed.step] === "fail" && expected.failsWith && said.includes(expected.failsWith);
  // A pipeline can run out of compute, try again and then fail for the reason we wait for.
  const notKnown = failed && !asExpected ? noCapacity(said) : undefined;
  if (failed && expected.failsWith && expected[failed.step] === "fail" && !asExpected) {
    matches = false;
    lines.push(`${failed.step} failed, but without "${expected.failsWith}"  <-- differs`);
  }
  const validated = results.find((result) => result.step === "validate");
  if (validated && expected.validateSays && !validated.output.includes(expected.validateSays)) {
    matches = false;
    lines.push(`validate didn't say "${expected.validateSays}"  <-- differs`);
  }
  return { matches: matches && !notKnown, ...(notKnown ? { notKnown } : {}), firstFailure: failed?.step ?? "none", lines };
}
