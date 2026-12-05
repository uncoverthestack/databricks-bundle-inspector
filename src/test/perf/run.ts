/**
 * Measures how long checking a large bundle takes and how much memory it needs (#823).
 *
 *   npm run perf [-- --runs 5] [--jobs 20] [--tasks 30] [--bundle <folder>]
 *                [--cli <databricks>] [--out <file>] [--compare <file>]
 *
 * Each run is a new process that checks the bundle twice: the first check and a repeat, as
 * the extension does after a save. The Databricks CLI's time is kept apart from the
 * inspector's. Only `bundle validate` runs, with no target: no sign-in, no bundle code.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { inspectorFindings } from "../../bundle/inspectBundle.js";
import { validateBundle } from "../../bundle/validateBundle.js";
import { DEFAULT_SIZE, expectedCounts, generateBundle } from "./generateBundle.js";
import { median, report, type Measurement, type Sample } from "./summary.js";

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "5" },
    jobs: { type: "string", default: String(DEFAULT_SIZE.jobs) },
    tasks: { type: "string", default: String(DEFAULT_SIZE.tasksPerJob) },
    bundle: { type: "string" },
    cli: { type: "string" },
    out: { type: "string" },
    compare: { type: "string" },
    child: { type: "string" },
  },
});

interface Run {
  sample: Sample;
  cliVersion: string;
  tasks: number;
  findings: number;
  unpassedWidgets: number;
}

async function check(folder: string) {
  const started = performance.now();
  const result = await validateBundle(folder, undefined, values.cli);
  if (!result.ok) throw new Error(`bundle validate failed: ${result.error.error}`);
  const validated = performance.now();
  const { graph, issues } = await inspectorFindings(result, folder);
  return { cliMs: validated - started, inspectorMs: performance.now() - validated, result, graph, issues };
}

async function child(folder: string): Promise<void> {
  const first = await check(folder);
  const repeat = await check(folder);
  if (repeat.issues.length !== first.issues.length) throw new Error(`The repeat check found ${repeat.issues.length} findings, the first ${first.issues.length}.`);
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
    unpassedWidgets: first.issues.filter((issue) => issue.kind === "widget_not_set").length,
  };
  // The last line: the checks log to the console as they go.
  process.stdout.write(`\n${JSON.stringify(run)}`);
}

function main(): void {
  const size = { jobs: Number(values.jobs), tasksPerJob: Number(values.tasks) };
  const count = Number(values.runs);
  if (![size.jobs, size.tasksPerJob, count].every((n) => Number.isInteger(n) && n > 0)) throw new Error("--runs, --jobs and --tasks take whole numbers above 0.");
  const generated = values.bundle ? undefined : mkdtempSync(path.join(tmpdir(), "dbi-perf-"));
  try {
    if (generated) generateBundle(generated, size);
    const folder = path.resolve(values.bundle ?? generated!);
    const runs = Array.from({ length: count }, () =>
      JSON.parse(execFileSync(process.execPath, [process.argv[1]!, "--child", folder, ...(values.cli ? ["--cli", values.cli] : [])], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").at(-1)!) as Run);
    const [first] = runs;
    if (generated) {
      // A fast run that skipped the files would look like a speed-up.
      const expected = expectedCounts(size);
      if (first!.tasks !== expected.tasks || first!.unpassedWidgets !== expected.unpassedWidgets) {
        throw new Error(`Expected ${expected.tasks} tasks and ${expected.unpassedWidgets} unpassed widgets, got ${first!.tasks} and ${first!.unpassedWidgets}.`);
      }
    }
    const measurement: Measurement = {
      bundle: values.bundle ? folder : `generated ${size.jobs} jobs x ${size.tasksPerJob} tasks`,
      cliVersion: first!.cliVersion,
      machine: `${process.platform} ${process.arch}, ${cpus()[0]?.model ?? "unknown CPU"}, Node ${process.versions.node}`,
      runs: count,
      tasks: first!.tasks,
      findings: first!.findings,
      median: median(runs.map((run) => run.sample)),
    };
    const before = values.compare ? (JSON.parse(readFileSync(values.compare, "utf8")) as Measurement) : undefined;
    process.stdout.write(report(measurement, before));
    if (values.out) writeFileSync(values.out, `${JSON.stringify(measurement, null, 2)}\n`);
  } finally {
    if (generated) rmSync(generated, { recursive: true, force: true });
  }
}

if (values.child) {
  child(values.child).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
} else {
  main();
}
