/**
 * Validates every live rule probe with two Databricks CLI versions and reports what differs (#744).
 * Needs no sign-in: both talk to a pretend workspace on this computer, and nothing is deployed.
 *
 *   npm run live-rules:cli-changes -- --before <databricks> --after <databricks> [--report <file.md>] [--probe <id>]...
 *
 * Exits 0 whether or not something changed; the report file is written only when something did.
 */
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { startFakeWorkspace } from "../integration/fakeWorkspace.js";
import { changesReport, cliChanges, messagesOf, type CliChange, type Validated } from "./cliChanges.js";
import { loadProbes, probeProblems } from "./probes.js";

const { values } = parseArgs({
  options: {
    before: { type: "string" },
    after: { type: "string" },
    report: { type: "string" },
    probe: { type: "string", multiple: true },
    probes: { type: "string", default: path.resolve(__dirname, "../../src/test/liveRules/probes") },
  },
});

function textFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? textFiles(file) : /\.(ya?ml|py|sql|toml|json)$/.test(name) ? [file] : [];
  });
}

async function main(): Promise<void> {
  const { before, after } = values;
  if (!before || !after) throw new Error("--before and --after are required: the two databricks programs to compare.");
  const versionOf = (cli: string) => /\d+\.\d+\.\d+/.exec(execFileSync(cli, ["--version"], { encoding: "utf8" }))?.[0] ?? "unknown";
  const versions = { before: versionOf(before), after: versionOf(after) };

  const probes = loadProbes(values.probes!).filter((probe) => !values.probe || values.probe.includes(probe.id));
  const problems = probes.flatMap(probeProblems);
  if (problems.length > 0) throw new Error(`Probe files are wrong:\n${problems.join("\n")}`);

  // The warehouse the SQL probes look up by name, as every trial workspace has.
  const workspace = await startFakeWorkspace(["Serverless Starter Warehouse"]);
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "dbi-cli-changes-")));
  // Nothing of this computer's own sign-ins or settings: only what the CLI needs to start.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    USERPROFILE: root,
    TMPDIR: process.env.TMPDIR,
    DATABRICKS_HOST: workspace.host,
    DATABRICKS_TOKEN: "not-a-real-token",
    DATABRICKS_CONFIG_FILE: path.join(root, "no-config"),
  };
  writeFileSync(path.join(root, "no-config"), "");

  const validate = (cli: string, from: string, copy: string, name: string): Promise<Validated> => {
    const dir = path.join(root, copy);
    cpSync(from, dir, { recursive: true });
    for (const file of textFiles(dir)) writeFileSync(file, readFileSync(file, "utf8").replaceAll("__NAME__", name).replaceAll("__ID__", "abc123"));
    return new Promise((resolve, reject) => {
      execFile(cli, ["bundle", "validate", "-t", "probe"], { cwd: dir, env, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        // A number is the CLI's own exit code; anything else means it never finished.
        if (error && typeof error.code !== "number") return reject(new Error(`${copy}: ${error.message}`));
        resolve({ stops: error !== null, messages: messagesOf(`${stdout}\n${stderr}`, [dir.replaceAll("\\", "/")]) });
      });
    });
  };

  try {
    const bundles = probes.flatMap((probe) => Object.entries(probe.variants).map(([variant, expected]) => ({ probe, variant, expected })));
    const results: CliChange[] = [];
    const unexpected: string[] = [];
    const next = bundles.values();
    await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, async () => {
      for (const { probe, variant, expected } of next) {
        const from = path.join(probe.folder, variant);
        const name = `dbi-probe-${probe.id}-${variant}`.replace(/_/g, "-").toLowerCase();
        const id = `${probe.id}/${variant}`;
        const old = await validate(before, from, `before/${id}`, name);
        const now = await validate(after, from, `after/${id}`, name);
        results.push({ check: probe.check, bundle: id, before: old, after: now });
        const recorded = expected.validate === "fail";
        if (expected.validate !== "unknown" && old.stops !== recorded && now.stops !== recorded) unexpected.push(`${id}: ${old.messages[0] ?? "passes"}`);
      }
    }));
    // One of the two must give the answer recorded from a real workspace, or the pretend one
    // is missing something and the comparison says nothing.
    if (unexpected.length > 0) throw new Error(`Neither version does what rule.json says for validate:\n${unexpected.sort().join("\n")}`);

    const changes = cliChanges(results);
    console.log(`Databricks CLI v${versions.before} and v${versions.after}: ${bundles.length} bundles, ${changes.length} answered differently.`);
    const report = changesReport(changes, versions);
    if (report) console.log(`\n${report}`);
    if (report && values.report) writeFileSync(values.report, report);
  } finally {
    await workspace.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
