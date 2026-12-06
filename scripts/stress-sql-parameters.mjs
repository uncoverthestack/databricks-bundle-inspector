// Stress test for {{name}} parameters in SQL file tasks. Each case in
// stress-sql-parameters.cases.json is a valid literal query (the control), the same query with
// {{name}} (the variant) and, where the inspector suggests one, the fix.
//
//   npm run test:sql-parameters                       compare the inspector with recorded runs
//   npm run test:sql-parameters -- --profile <p>      run every case on a SQL warehouse first
//   npm run test:sql-parameters -- --profile <p> --record   save the outcomes when all runs agree
//
// Live: one job with three SQL file tasks per case, run `--runs` times (default 2) under a new
// bundle name each time, then destroyed. The run output gives each task's exact error, the query
// after substitution and its rows. A variant "breaks" when it fails, or when it runs but returns
// other rows than its control. A fix must run and return the control's rows.
//
// Then the inspector checks the three files of each case on their own. Expected: the control and
// the fix are quiet; the variant warns when it breaks, is quiet when it works, and is "Not
// checked" when the case says the inspector can't tell. A case with `knownGap` is listed and
// counted as a known miss. Exits 1 on any unexpected disagreement.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values } = parseArgs({
  options: {
    profile: { type: "string" },
    cli: { type: "string", default: "databricks" },
    runs: { type: "string", default: "2" },
    warehouse: { type: "string", default: "Serverless Starter Warehouse" },
    record: { type: "boolean", default: false },
    case: { type: "string", multiple: true },
    // Another cases file, such as the variations `npm run test:variations` generates (#802).
    "cases-file": { type: "string" },
  },
});
const casesFile = path.resolve(values["cases-file"] ?? path.join(root, "scripts", "stress-sql-parameters.cases.json"));
if (values.record && !values.profile) throw new Error("--record needs --profile: it saves what live runs did.");

const spec = JSON.parse(readFileSync(casesFile, "utf8"));
const allCases = spec.cases.filter((c) => !values.case || values.case.includes(c.name));
const cases = allCases;
const ROLES = ["control", "variant", "fix"];
const SQL_CODES = /^sql_parameter_/;
const scratch = mkdtempSync(path.join(tmpdir(), "dbi-sql-parameters-"));

function run(command, args, options = {}) {
  // `deployEnv` in the cases file: variables set by environment when deploying (BUNDLE_VAR_<name>).
  const env = { ...process.env, ...spec.deployEnv };
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60 * 1000, env, ...options });
  return { ok: result.status === 0, stdout: result.stdout ?? "", output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}` };
}
const json = (text) => JSON.parse(text.slice(text.search(/[[{]/)));
const taskKey = (c, role) => `${c.name}__${role}`.slice(0, 100);
const parametersFor = (c, role) => (role === "fix" && c.fixParameters) || (role === "control" && c.controlParameters) || c.parameters;

/** `${var.x}` filled in, following variables built from other variables; `--var` over `BUNDLE_VAR_x` over the YAML (Databricks docs; checked live by the target_variable_* cases). */
function resolveVariables(text, variables) {
  const fromEnv = Object.fromEntries(Object.entries(spec.deployEnv ?? {}).filter(([k]) => k.startsWith("BUNDLE_VAR_")).map(([k, v]) => [k.slice(11), v]));
  const all = { ...variables, ...fromEnv, ...spec.deployVars };
  for (let i = 0; i < 10 && /\$\{var\./.test(text); i++) text = text.replace(/\$\{var\.([^}]+)\}/g, (whole, name) => all[name] ?? whole);
  return text;
}

/** The SQL a role runs: a target can point the variant at another file (`targetFile`). */
const sqlFor = (c, role) => (role === "variant" && c.targetFile) || c[role === "targetCopy" ? "variant" : role];
const fileFor = (c, role) => `./${c.name}.${role}${role === "variant" && c.targetFile ? ".target" : ""}.sql`;

/**
 * The probe target's own changes, merged by the CLI: task parameters (`targetParameters`),
 * another file (`targetFile`), a task only the target has (`targetOnly`), job parameter
 * defaults (`targetJobParameters`) and variables (`targetVariables`) shared by the cases file.
 */
function targetYaml(tasks, warehouse) {
  const changed = tasks.filter(({ c, role }) => role === "variant" && (c.targetParameters || c.targetFile || c.targetOnly));
  const jobParams = Object.entries(spec.targetJobParameters ?? {});
  const usesJob = jobParams.length && tasks.some(({ c }) => c.usesJobParameters);
  const vars = Object.entries(spec.targetVariables ?? {});
  const usesVars = vars.length && tasks.some(({ c }) => JSON.stringify(c.parameters ?? {}).includes("${var."));
  if (!changed.length && !usesJob && !usesVars) return "";
  let yaml = "";
  if (usesVars) yaml += `    variables:\n${vars.map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`).join("\n")}\n`;
  if (changed.length || usesJob) {
    yaml += "    resources:\n      jobs:\n        probe:\n";
    if (usesJob) yaml += `          parameters:\n${jobParams.map(([k, v]) => `            - name: ${k}\n              default: ${JSON.stringify(v)}`).join("\n")}\n`;
    if (changed.length) {
      yaml += "          tasks:\n";
      for (const { c, role } of changed) {
        const params = Object.entries(c.targetOnly ? c.parameters : c.targetParameters ?? {});
        const key = c.targetTaskKey ?? taskKey(c, role);
        const sql = (pad) => `${pad}sql_task:
${pad}  warehouse_id: ${warehouse}
${pad}  file:
${pad}    path: ${fileFor(c, role)}
${params.length ? `${pad}  parameters:\n${params.map(([k, v]) => `${pad}    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join("\n")}\n` : ""}`;
        yaml += c.forEach
          ? `            - task_key: ${key}
              for_each_task:
${c.targetForEach ? `                inputs: ${JSON.stringify(c.targetForEach)}\n` : ""}                task:
                  task_key: ${key}_item
${sql("                  ")}`
          : `            - task_key: ${key}
${sql("              ")}`;
      }
    }
  }
  return yaml;
}

function taskYaml(c, role, warehouse) {
  if (role === "variant" && c.targetOnly) return "";
  const params = Object.entries(parametersFor(c, role));
  const sqlTask = (pad) => `${pad}sql_task:
${pad}  warehouse_id: ${warehouse}
${pad}  file:
${pad}    path: ./${c.name}.${role}.sql
${params.length ? `${pad}  parameters:\n${params.map(([k, v]) => `${pad}    ${JSON.stringify(k)}: ${typeof v === "string" ? JSON.stringify(v) : v}`).join("\n")}\n` : ""}`;
  const variant = role === "variant";
  const dependsOn = variant && c.dependsOn ? `          depends_on:\n${c.dependsOn.map((key) => `            - task_key: ${key}\n`).join("")}` : "";
  if (variant && c.forEach) {
    return `        - task_key: ${taskKey(c, role)}
${dependsOn}          for_each_task:
            inputs: ${JSON.stringify(c.forEach)}
            task:
              task_key: ${taskKey(c, role)}_item
${sqlTask("              ")}`;
  }
  return `        - task_key: ${taskKey(c, role)}
${dependsOn}${sqlTask("          ")}`;
}

/** Tasks other cases read from (`setup` in the cases file): a notebook that sets task values, a SQL task whose output is read. */
function setupYaml(tasks, warehouse) {
  return tasks.some(({ c }) => c.dependsOn) ? spec.setup.tasks.replaceAll("__WAREHOUSE__", warehouse) : "";
}

/** Job parameters every case shares (`jobParameters` in the cases file), only in bundles with a case that uses them. */
function jobParameters(tasks) {
  const entries = Object.entries({ ...spec.jobParameters, ...Object.fromEntries(Object.keys(spec.targetJobParameters ?? {}).map((k) => [k, spec.jobParameters?.[k] ?? "unset"])) });
  if (!entries.length || !tasks.some(({ c }) => c.usesJobParameters)) return "";
  return `      parameters:\n${entries.map(([k, v]) => `        - name: ${k}\n          default: ${JSON.stringify(v)}`).join("\n")}\n`;
}

/**
 * What the inspector's preview would show, following what live runs showed (CLI v1.30.0,
 * 2026-12-04): each `{{name}}` with a passed value becomes that value in single quotes, with
 * `\\` and `'` escaped by a backslash. Spaces may pad the name, tabs may not; names may hold
 * `-` and `.`. A job parameter beats a task parameter of the same name. Comments and strings
 * are filled too. Anything else stays as written.
 */
function preview(c, role, filled = {}) {
  // A `null` from the target keeps the value set outside it. With `targetTaskKey`, the target's
  // values go to its own task (role "targetCopy"), not to the one outside the target.
  const targetValues = Object.fromEntries(Object.entries(c.targetParameters ?? {}).filter(([, v]) => v !== null));
  const inTarget = (role === "variant" && !c.targetTaskKey) || role === "targetCopy" ? targetValues : {};
  const jobValues = c.usesJobParameters ? { ...spec.jobParameters, ...spec.targetJobParameters } : {};
  const variables = { ...spec.variables, ...spec.targetVariables };
  const values = Object.fromEntries(Object.entries({ ...parametersFor(c, role), ...inTarget, ...jobValues, ...filled })
    .map(([k, v]) => [k, resolveVariables(String(v), variables)]));
  const quote = (value) => `'${String(value).replace(/[\\']/g, (ch) => `\\${ch}`)}'`;
  return (sqlFor(c, role) + "\n").replace(/\{\{ *([^{}\s]+) *\}\}/g, (whole, name) => (name in values ? quote(values[name]) : whole));
}

function writeBundle(dir, name, warehouse, tasks) {
  mkdirSync(dir, { recursive: true });
  const lookup = warehouse.startsWith("${") ? `  warehouse_id:\n    lookup:\n      warehouse: ${values.warehouse}\n` : "";
  const shared = Object.entries(spec.variables ?? {}).map(([k, v]) => `  ${k}:\n    default: ${JSON.stringify(v)}\n`).join("");
  const variablesYaml = lookup || shared ? `variables:\n${lookup}${shared}` : "";
  writeFileSync(path.join(dir, "databricks.yml"), `bundle:
  name: ${name}
targets:
  probe:
    mode: development
    default: true
${targetYaml(tasks, warehouse)}${variablesYaml}resources:
  jobs:
    probe:
      name: ${name}
${jobParameters(tasks)}      tasks:
${setupYaml(tasks, warehouse)}${tasks.map(({ c, role }) => taskYaml(c, role, warehouse)).join("")}`);
  for (const { c, role } of tasks) {
    writeFileSync(path.join(dir, `${c.name}.${role}.sql`), c[role] + "\n");
    if (role === "variant" && c.targetFile) writeFileSync(path.join(dir, `${c.name}.variant.target.sql`), c.targetFile + "\n");
  }
  if (setupYaml(tasks, warehouse)) for (const [file, text] of Object.entries(spec.setup.files)) writeFileSync(path.join(dir, file), text);
}

/** One task's outcome: `fail` with the error's first line, or `pass` with its rows. */
function taskOutcome(output) {
  const queryText = output.sql_output?.file_output?.query_text;
  if (output.error) return { outcome: "fail", queryText, error: output.error.trim().split("\n")[0].trim() };
  const result = output.sql_output?.file_output?.query_result;
  return { outcome: "pass", queryText, rows: (result?.rows ?? []).map((row) => row.values.map((v) => Object.values(v)[0] ?? null)) };
}

/** What happened to one case in one run, judged against its control. */
function judgeCase(c, byRole) {
  const control = byRole.control;
  if (control.outcome !== "pass") return { invalid: `control failed: ${control.error}` };
  const same = (o) => o.outcome === "pass" && JSON.stringify(o.rows) === JSON.stringify(control.rows);
  if (byRole.variant.forEach) {
    // Each item's query must match the preview filled with that item's values (`filledWith`).
    const ran = byRole.variant.forEach.map((o) => o.queryText).sort();
    const expected = c.filledWith.map((filled) => preview(c, "variant", filled)).sort();
    const failed = byRole.variant.forEach.find((o) => o.outcome === "fail");
    return { variant: { result: failed ? "breaks" : "ran", ...(failed ? { error: failed.error } : {}), items: ran.length,
      preview: JSON.stringify(ran) === JSON.stringify(expected) ? "matches" : { ours: expected, databricks: ran } } };
  }
  const v = byRole.variant;
  // Preview-only cases have a placeholder control: say whether the query ran, not whether it matched.
  const variant = v.outcome === "fail" ? { result: c.previewOnly ? "fails" : "breaks", error: v.error }
    : c.previewOnly ? { result: "ran" }
    : same(v) ? { result: "works" } : { result: "breaks", wrongRows: { control: control.rows, variant: v.rows } };
  const ran = v.queryText;
  const expected = preview(c, "variant", c.filledWith?.[0]);
  // `runtime` cases pass a dynamic value reference through a parameter: the preview can only say
  // "filled in when the job runs", so any quoted value without `{{` in its place counts as a match.
  const pattern = c.runtime && new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'\\\{\\\{[^']*?\\\}\\\}'/g, "'[^'{]*'")}$`);
  const matches = ran === expected || (pattern && pattern.test(ran));
  variant.preview = ran === undefined ? "no query text" : matches ? "matches" : { ours: expected, databricks: ran };
  // Run-time values differ each run (a run ID): keep only whether the preview's shape matched.
  if (c.runtime) { delete variant.wrongRows; variant.result = "filled at run time"; }
  const judged = { variant };
  if (c.targetTaskKey) {
    // The target's task key differs only in letter case: Databricks keeps both tasks and runs both.
    const copy = byRole.targetCopy;
    const expectedCopy = preview(c, "targetCopy");
    judged.targetCopy = !copy ? "missing" : copy.queryText === expectedCopy ? "matches" : { ours: expectedCopy, databricks: copy.queryText };
  }
  if (c.fix) {
    const f = byRole.fix;
    judged.fix = same(f) ? { result: "works" } : { result: "breaks", ...(f.outcome === "fail" ? { error: f.error } : { wrongRows: { control: control.rows, fix: f.rows } }) };
  }
  return judged;
}

function live() {
  // `skipLive`: deploy rejects the case, so it would stop every other case in the shared job.
  const cases = allCases.filter((c) => !c.skipLive);
  // `deployVars` in the cases file: variables set with --var on every bundle command.
  const varFlags = Object.entries(spec.deployVars ?? {}).map(([k, v]) => `--var=${k}=${v}`);
  const cli = (args, cwd) => run(values.cli, [...args, ...(args[0] === "bundle" ? varFlags : []), "-p", values.profile], { cwd });
  const me = cli(["current-user", "me", "-o", "json"]);
  if (!me.ok) throw new Error(`Can't sign in with profile ${values.profile}:\n${me.output}`);
  const user = json(me.stdout).userName;
  const cliVersion = run(values.cli, ["--version"]).stdout.trim();
  const runs = Number(values.runs);
  const perRun = [];
  let leftovers = 0;
  for (let n = 1; n <= runs; n++) {
    const name = `dbi-sql-params-${n}-${Math.random().toString(36).slice(2, 8)}`;
    const dir = path.join(scratch, name);
    writeBundle(dir, name, "${var.warehouse_id}", cases.flatMap((c) => ROLES.filter((role) => c[role]).map((role) => ({ c, role }))));
    try {
      const deploy = cli(["bundle", "deploy", "-t", "probe", "--auto-approve"], dir);
      if (!deploy.ok) throw new Error(`deploy failed:\n${deploy.output}`);
      cli(["bundle", "run", "probe", "-t", "probe"], dir); // Fails whenever any variant fails: read each task instead.
      const jobId = json(cli(["bundle", "summary", "-t", "probe", "-o", "json"], dir).stdout).resources.jobs.probe.id;
      const listed = json(cli(["jobs", "list-runs", "--job-id", String(jobId), "-o", "json"]).stdout);
      const runId = (Array.isArray(listed) ? listed : listed.runs)[0].run_id;
      const tasks = json(cli(["jobs", "get-run", String(runId), "-o", "json"]).stdout).tasks;
      const output = (runId) => taskOutcome(json(cli(["jobs", "get-run-output", String(runId), "-o", "json"]).stdout));
      // A for-each task's own output is empty: read each item's run, in input order.
      const outcomes = new Map(tasks.map((t) => [t.task_key, t.for_each_task
        ? { forEach: (json(cli(["jobs", "get-run", String(t.run_id), "-o", "json"]).stdout).iterations ?? []).map((item) => output(item.run_id)) }
        : output(t.run_id)]));
      perRun.push(new Map(cases.map((c) => [c.name, judgeCase(c, {
        ...Object.fromEntries(ROLES.filter((r) => c[r]).map((r) => [r, outcomes.get(taskKey(c, r))])),
        ...(c.targetTaskKey ? { targetCopy: outcomes.get(c.targetTaskKey) } : {}),
      })])));
    } finally {
      cli(["bundle", "destroy", "-t", "probe", "--auto-approve"], dir);
      const folder = `/Workspace/Users/${user}/.bundle/${name}`;
      cli(["workspace", "delete", folder, "--recursive"]);
      if (cli(["workspace", "get-status", folder]).ok) { console.log(`NOT REMOVED ${folder}`); leftovers++; }
    }
  }

  let problems = leftovers;
  console.log(`\n${cliVersion}, profile ${values.profile}, ${runs} runs\n`);
  for (const c of cases) {
    const results = perRun.map((r) => r.get(c.name));
    const shown = JSON.stringify(results[0]);
    const agree = results.every((r) => JSON.stringify(r) === shown);
    const bad = results.find((r) => r.invalid) ?? (results[0].fix?.result === "breaks" ? { invalid: "fix broke" } : undefined);
    const previewOk = results[0].variant?.preview === "matches";
    if (results[0].variant && !previewOk) problems++;
    console.log(`${!agree ? "DISAGREE" : bad ? "INVALID " : previewOk ? "live    " : "PREVIEW "} ${c.name}: ${shown}`);
    if (!agree || bad) { problems++; continue; }
    if (values.record) {
      c.recorded = { ...results[0], cli: cliVersion.replace(/^Databricks CLI /, ""), date: new Date().toISOString().slice(0, 10), runs, warehouse: values.warehouse };
    }
  }
  if (values.record) {
    const updated = { ...spec, cases: spec.cases.map((c) => cases.find((x) => x.name === c.name) ?? c) };
    writeFileSync(casesFile, JSON.stringify(updated, null, 2) + "\n");
    console.log(`\nRecorded agreeing cases in ${path.relative(root, casesFile)}`);
  }
  return problems;
}

function inspect() {
  const built = run(process.execPath, ["scripts/build-cli.mjs"], { cwd: root, stdio: "inherit" });
  if (!built.ok) throw new Error("building the inspector CLI failed");
  let failures = 0;
  // Queries that fail on Databricks and the check doesn't claim to read (`knownGap`): not a pass.
  let knownMisses = 0;
  console.log("");
  for (const c of cases.filter((c) => !c.previewOnly)) {
    const expected = {
      control: "quiet",
      fix: "quiet",
      variant: c.inspector ?? (c.recorded ? (c.recorded.variant.result === "breaks" ? "warns" : "quiet") : undefined),
    };
    for (const role of ROLES.filter((r) => c[r])) {
      const dir = path.join(scratch, "inspect", c.name, role);
      writeBundle(dir, `dbi_sql_${role}`, "abcdef1234567890", [{ c, role }]);
      const result = run(process.execPath, [path.join(root, "cli/dist/cli.cjs"), "check", dir, "--format", "json", "--fail-on", "never"], { cwd: root });
      const [bundle] = json(result.stdout).bundles;
      const codes = (bundle?.findings ?? []).map(({ code }) => code);
      const sqlCodes = codes.filter((code) => SQL_CODES.test(code));
      const notChecked = bundle?.notChecked ?? [];
      const got = !bundle?.validated ? "not validated" : sqlCodes.length ? "warns" : notChecked.length ? "notChecked" : codes.length ? "other findings" : "quiet";
      const detail = [...codes, ...notChecked.map(({ reason }) => reason)].join(", ") || "nothing";
      if (expected[role] === undefined) {
        console.log(`UNRECORDED ${c.name}/${role}: no live result yet, inspector ${got} (${detail}). Run with --profile <p> --record.`);
        failures++;
        continue;
      }
      const pass = got === expected[role];
      const gap = role === "variant" && c.knownGap;
      if (!pass) failures++;
      else if (gap) knownMisses++;
      const why = role === "variant" && c.recorded ? ` [live: ${c.recorded.variant.error ?? (c.recorded.variant.wrongRows ? "ran with other rows" : "ran, same rows")}]` : "";
      const label = !pass ? "FAIL" : gap ? "KNOWN MISS" : "PASS";
      const stale = !pass && gap ? " A known gap is no longer missed: remove its `inspector` and `knownGap`." : "";
      console.log(`${label} ${c.name}/${role}: expected ${expected[role]}, got ${got} (${detail})${why}${stale}`);
    }
  }
  return { failures, knownMisses };
}

try {
  const liveProblems = values.profile ? live() : 0;
  const { failures, knownMisses } = inspect();
  console.log(`\n${failures} unexpected inspector disagreements, ${knownMisses} known misses${values.profile ? `, ${liveProblems} live problems` : ""}`);
  if (failures || liveProblems) process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
