import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({ options: { profile: { type: "string" } } });
const scratch = mkdtempSync(path.join(tmpdir(), "dbi-task-values-"));
const probe = path.join(scratch, "task_value_conditional_set");
const config = `bundle:
  name: __NAME__
targets:
  probe:
    mode: development
    default: true
resources:
  jobs:
    probe:
      name: __NAME__
      tasks:
        - task_key: produce
          notebook_task:
            notebook_path: ./produce.py
        - task_key: consume
          depends_on:
            - task_key: produce
          notebook_task:
            notebook_path: ./consume.py
`;
const header = "# Databricks notebook source\n";
const set = 'dbutils.jobs.taskValues.set(key="region", value="eu")';
const read = 'assert dbutils.jobs.taskValues.get(taskKey="produce", key="region") == "eu"\n';

function runNode(args, options = {}) {
  return execFileSync(process.execPath, args, { cwd: root, encoding: "utf8", ...options });
}

try {
  for (const [variant, producer] of Object.entries({ working: set, broken: `if False:\n    ${set}` })) {
    const dir = path.join(probe, variant);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "databricks.yml"), config);
    writeFileSync(path.join(dir, "produce.py"), header + producer + "\n");
    writeFileSync(path.join(dir, "consume.py"), header + read);
  }
  writeFileSync(path.join(probe, "rule.json"), JSON.stringify({
    check: "task_value_key_not_set",
    issue: 601,
    note: "Only the execution of the setter changes. The consumer and the task dependency stay the same.",
    variants: {
      broken: { validate: "pass", deploy: "pass", run: "fail", failsWith: "No task values with key" },
      working: { validate: "pass", deploy: "pass", run: "pass" },
    },
  }));

  if (values.profile) {
    runNode(["scripts/build-live-rules.mjs"], { stdio: "inherit" });
    runNode(["out/live-rules/run.cjs", "--profile", values.profile, "--probes", scratch, "--runs", "2"], { stdio: "inherit" });
  }

  runNode(["scripts/build-cli.mjs"], { stdio: "inherit" });
  for (const variant of ["working", "broken"]) {
    const output = runNode(["cli/dist/cli.cjs", "check", path.join(probe, variant), "--format", "json", "--fail-on", "never"]);
    const [bundle] = JSON.parse(output).bundles;
    const expected = variant === "working" ? "quiet" : "task_value_key_not_set";
    const findings = bundle?.findings.map(({ code }) => code) ?? [];
    const coverage = bundle?.notChecked?.map(({ reason }) => reason) ?? [];
    const matches = bundle?.validated && (variant === "working"
      ? findings.length === 0 && coverage.length === 0
      : findings.includes(expected));
    const actual = bundle?.validated ? [...findings, ...coverage].join(", ") || "quiet" : "validation did not complete";
    console.log(`${matches ? "PASS" : "FAIL"} ${variant}: expected ${expected}, got ${actual}`);
    if (!matches) process.exitCode = 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
