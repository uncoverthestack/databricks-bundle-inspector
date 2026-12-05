import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({ options: { profile: { type: "string" } } });
const scratch = mkdtempSync(path.join(tmpdir(), "dbi-widget-order-"));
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
        - task_key: check
          notebook_task:
            notebook_path: ./main.py
`;
const create = 'dbutils.widgets.text("region", "eu")';
const read = 'print(dbutils.widgets.get("region"))';
const cell = "\n# COMMAND ----------\n";
const header = "# Databricks notebook source\n";
const pairs = [
  { name: "widget_create_order", setup: create, separator: "\n" },
  { name: "widget_run_order", setup: "# MAGIC %run ./setup", separator: cell, child: create },
  // The run notebook reads before it creates. It works only when the caller made the widget first.
  {
    name: "widget_child_order",
    child: `${read}\n${create}`,
    variants: { working: [create, "# MAGIC %run ./setup"], broken: ["# MAGIC %run ./setup"] },
    separator: cell,
  },
];

function runNode(args, options = {}) {
  return execFileSync(process.execPath, args, { cwd: root, encoding: "utf8", ...options });
}

function makePair(pair) {
  const dir = path.join(scratch, pair.name);
  for (const [variant, statements] of Object.entries(pair.variants ?? { working: [pair.setup, read], broken: [read, pair.setup] })) {
    const bundle = path.join(dir, variant);
    mkdirSync(bundle, { recursive: true });
    writeFileSync(path.join(bundle, "databricks.yml"), config);
    writeFileSync(path.join(bundle, "main.py"), header + statements.join(pair.separator) + "\n");
    if (pair.child) writeFileSync(path.join(bundle, "setup.py"), header + pair.child + "\n");
  }
  writeFileSync(path.join(dir, "rule.json"), JSON.stringify({
    check: "widget_not_set",
    issue: 807,
    note: "CLI v1.30.0, Free Edition, 2026-12-05. Both variants validate and deploy. Reading first fails twice, and reading after setup passes twice.",
    variants: {
      broken: { validate: "pass", deploy: "pass", run: "fail", failsWith: "InputWidgetNotDefined" },
      working: { validate: "pass", deploy: "pass", run: "pass" },
    },
  }));
}

try {
  for (const pair of pairs) makePair(pair);

  if (values.profile) {
    runNode(["scripts/build-live-rules.mjs"], { stdio: "inherit" });
    runNode(["out/live-rules/run.cjs", "--profile", values.profile, "--probes", scratch, "--runs", "2"], { stdio: "inherit" });
  }

  runNode(["scripts/build-cli.mjs"], { stdio: "inherit" });
  let failures = 0;
  for (const { name } of pairs) {
    for (const variant of ["working", "broken"]) {
      const bundleDir = path.join(scratch, name, variant);
      const output = runNode(["cli/dist/cli.cjs", "check", bundleDir, "--format", "json", "--fail-on", "never"]);
      const [bundle] = JSON.parse(output).bundles;
      const findings = bundle?.findings ?? [];
      const coverage = bundle?.notChecked ?? [];
      const matches = bundle?.validated && (variant === "working"
        ? findings.length === 0 && coverage.length === 0
        : findings.some(({ code }) => code === "widget_not_set"));
      if (!matches) failures++;
      const actual = bundle?.validated
        ? [...findings.map(({ code }) => code), ...coverage.map(({ reason }) => reason)].join(", ") || "quiet"
        : "validation did not complete";
      console.log(`${matches ? "PASS" : "FAIL"} ${name}/${variant}: expected ${variant === "working" ? "quiet" : "widget_not_set"}, got ${actual}`);
    }
  }
  if (failures) process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
