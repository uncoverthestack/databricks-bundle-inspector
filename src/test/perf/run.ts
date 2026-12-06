/**
 * Measures how long checking a large bundle takes and how much memory it needs (#823).
 *
 *   npm run perf [-- --runs 5] [--jobs 20] [--tasks 30] [--bundle <folder>]
 *                [--cli <databricks>] [--out <file>] [--compare <file>] [--record <version>]
 *
 * Each run is a new process that checks the bundle twice: the first check and a repeat, as
 * the extension does after a save. --record adds a row to docs/performance.md. The Databricks CLI's time is kept apart from the
 * inspector's. Only `bundle validate` runs, with no target: no sign-in, no bundle code.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { inspectorFindings } from "../../bundle/inspectBundle.js";
import { validateBundle } from "../../bundle/validateBundle.js";
import { privateBundleTempDir } from "../../databricksCli/restrictedExecution.js";
import { verifyCliPath } from "../../databricksCli/validateDatabricksCli.js";
import { DEFAULT_SIZE, expectedCounts, generateBundle } from "./generateBundle.js";
import { median, recordRow, report, type Measurement, type Sample } from "./summary.js";

const RECORD_FILE = "docs/performance.md";

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "5" },
    jobs: { type: "string", default: String(DEFAULT_SIZE.jobs) },
    tasks: { type: "string", default: String(DEFAULT_SIZE.tasksPerJob) },
    bundle: { type: "string" },
    cli: { type: "string" },
    out: { type: "string" },
    compare: { type: "string" },
    record: { type: "string" },
    child: { type: "string" },
  },
});

interface Run {
  sample: Sample;
  cliVersion: string;
  tasks: number;
  findings: number;
  /** Findings per check, as one comparable line. */
  byCode: string;
  datasets: number;
  pythonSecrets: number;
}

const listed = (counts: Record<string, number>) => Object.entries(counts).sort().map(([code, n]) => `${code} ${n}`).join(", ");
const countsOf = (issues: Array<{ kind: string }>) =>
  listed(issues.reduce<Record<string, number>>((counts, issue) => ({ ...counts, [issue.kind]: (counts[issue.kind] ?? 0) + 1 }), {}));

async function check(folder: string) {
  const started = performance.now();
  const result = await validateBundle(folder, undefined, values.cli);
  if (!result.ok) throw new Error(`bundle validate failed: ${result.error.error}`);
  const validated = performance.now();
  const { graph, issues } = await inspectorFindings(result, folder);
  return { cliMs: validated - started, inspectorMs: performance.now() - validated, result, graph, issues };
}

async function child(folder: string): Promise<void> {
  // The checks log as they go.
  console.warn = () => {};
  const first = await check(folder);
  const repeat = await check(folder);
  if (countsOf(repeat.issues) !== countsOf(first.issues)) throw new Error(`The repeat check found: ${countsOf(repeat.issues)}.\nThe first: ${countsOf(first.issues)}.`);
  const run: Run = {
    sample: {
      firstCliMs: first.cliMs,
      firstInspectorMs: first.inspectorMs,
      repeatCliMs: repeat.cliMs,
      repeatInspectorMs: repeat.inspectorMs,
      peakMemoryMb: process.resourceUsage().maxRSS / 1024,
    },
    cliVersion: first.result.cliVersion?.replace(/^Databricks CLI /, "").trim() ?? "unknown",
    tasks: first.graph.nodes.filter((node) => node.nodeType === "task").length,
    findings: first.issues.length,
    pythonSecrets: first.graph.edges.filter((edge) => edge.source.startsWith("resources.pipelines.") && String(edge.data?.file).endsWith(".py")).length,
    byCode: countsOf(first.issues),
    datasets: first.graph.nodes.reduce((sum, node) => sum + (node.pipelineDataFlow?.nodes.filter((n) => n.kind !== "outside" && n.kind !== "files").length ?? 0), 0),
  };
  // The last line: the checks log to the console as they go.
  process.stdout.write(`\n${JSON.stringify(run)}`);
}

/** The CLI named with --cli, checked: a check would otherwise fall back to another one. */
async function requestedCli(): Promise<string | undefined> {
  if (!values.cli) return undefined;
  // Resolved here: the CLI is run from the bundle's folder.
  const candidate = /[\\/]/.test(values.cli) ? path.resolve(values.cli) : values.cli;
  // Its own log of why is a stack trace; the message below says what to do.
  const { log, warn, error } = console;
  console.log = console.warn = console.error = () => {};
  const verified = await verifyCliPath(candidate).finally(() => Object.assign(console, { log, warn, error }));
  if (!verified.ok) throw new Error(`--cli ${values.cli} is not a usable Databricks CLI.`);
  return candidate;
}

async function main(): Promise<void> {
  const size = { jobs: Number(values.jobs), tasksPerJob: Number(values.tasks) };
  const count = Number(values.runs);
  // Everything that can be wrong with the arguments, before any time is spent measuring.
  if (![size.jobs, size.tasksPerJob, count].every((n) => Number.isInteger(n) && n > 0)) throw new Error("--runs, --jobs and --tasks take whole numbers above 0.");
  if (values.record && values.bundle) throw new Error("--record is for the generated bundle: your own bundle's name and numbers stay local.");
  if (values.bundle && !["databricks.yml", "databricks.yaml"].some((name) => existsSync(path.join(values.bundle!, name)))) {
    throw new Error(`--bundle ${values.bundle} has no databricks.yml.`);
  }
  if (values.compare && !existsSync(values.compare)) throw new Error(`--compare ${values.compare} doesn't exist.`);
  const before = values.compare ? (JSON.parse(readFileSync(values.compare, "utf8")) as Measurement) : undefined;
  if (values.out && existsSync(values.out) && statSync(values.out).isDirectory()) throw new Error(`--out ${values.out} is a folder: give a file.`);
  if (values.out) mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  const cli = await requestedCli();
  const generated = values.bundle ? undefined : mkdtempSync(path.join(tmpdir(), "dbi-perf-"));
  try {
    if (generated) generateBundle(generated, size);
    const folder = path.resolve(values.bundle ?? generated!);
    const runs = Array.from({ length: count }, () =>
      JSON.parse(execFileSync(process.execPath, [process.argv[1]!, "--child", folder, ...(cli ? ["--cli", cli] : [])], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").at(-1)!) as Run);
    const [first] = runs;
    if (generated) {
      // A fast run that skipped the files would look like a speed-up.
      const expected = expectedCounts(size);
      const wanted = `${expected.tasks} tasks, ${expected.datasets} pipeline tables, ${expected.pythonSecrets} secret reads in pipeline Python and: ${listed(expected.findings)}`;
      for (const run of runs) {
        const got = `${run.tasks} tasks, ${run.datasets} pipeline tables, ${run.pythonSecrets} secret reads in pipeline Python and: ${run.byCode}`;
        if (got !== wanted) throw new Error(`Expected ${wanted}.\nGot ${got}.`);
      }
    }
    const measurement: Measurement = {
      bundle: values.bundle ? folder : `generated ${size.jobs} jobs x ${size.tasksPerJob} tasks`,
      cliVersion: first!.cliVersion,
      machine: `${process.platform} ${process.arch}, ${cpus()[0]?.model ?? "unknown CPU"}, Node ${process.versions.node}`,
      platform: `${process.platform} ${process.arch}`,
      runs: count,
      tasks: first!.tasks,
      findings: first!.findings,
      median: median(runs.map((run) => run.sample)),
    };
    process.stdout.write(report(measurement, before));
    if (values.record) {
      // In the file's own line endings, which a Windows checkout may have changed.
      const eol = readFileSync(RECORD_FILE, "utf8").includes("\r\n") ? "\r\n" : "\n";
      appendFileSync(RECORD_FILE, `${recordRow(measurement, new Date().toISOString().slice(0, 10), values.record)}${eol}`);
    }
    if (values.out) writeFileSync(values.out, `${JSON.stringify(measurement, null, 2)}\n`);
  } finally {
    if (generated) {
      // The CLI's private working folder for this bundle, which has a new path every time.
      for (const folder of [privateBundleTempDir(generated), generated]) rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

function fail(error: unknown): void {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

if (values.child) child(values.child).catch(fail);
else main().catch(fail);
