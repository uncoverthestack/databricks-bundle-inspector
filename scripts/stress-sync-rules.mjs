import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "dbi-sync-rules-"));
const notebook = "dbi_sync_probe.py";
const cases = [
  { name: "unignored" },
  { name: "pruned-directory-negation", source: "gitignore", file: "src/nb.py", patterns: "src/*\n!src/nb.py\n" },
  { name: "narrow-file-glob", source: "gitignore", file: "src/nb.py", patterns: "src/*.tmp\n!src/nb.py\n" },
  { name: "middle-slash", source: "gitignore", file: "jobs/config/local/nb.py", patterns: "config/local\n" },
  { name: "middle-slash-near-miss", source: "gitignore", file: "jobs/config/local/nb.py", patterns: "config/local-only\n" },
  { name: "leading-slash", source: "gitignore", file: "jobs/config/local/nb.py", patterns: "/config/local\n" },
  { name: "gitignore", source: "gitignore" },
  { name: "info-exclude", source: "info-exclude" },
  { name: "core-excludesfile", source: "core" },
  { name: "core-subsection", source: "subsection" },
  { name: "core-path-with-hash", source: "core", ignoreName: "ignore # notes" },
  { name: "include-exception", source: "gitignore", include: true },
  { name: "include-info-exclude", source: "info-exclude", include: true },
  { name: "include-core-excludesfile", source: "core", include: true },
  { name: "exclude-overrides-include", source: "gitignore", include: true, exclude: true },
  // The patterns of sync.include and sync.exclude are matched like this too, not as Git does (#1369).
  { name: "exclude-folder-files-at-any-depth", file: "src/tests/nb.py", exclude: ["tests/*"] },
  { name: "exclude-longer-folder-name", file: "src/unit_tests/nb.py", exclude: ["tests/*"] },
  { name: "exclude-middle-slash", file: "src/scripts/local/nb.py", exclude: ["scripts/local"] },
  { name: "exclude-double-star", file: "src/docs/a/nb.py", exclude: ["docs/**"] },
  { name: "exclude-leading-slash", file: "src/data/nb.py", exclude: ["/data/"] },
  { name: "exclude-letter-case", file: "src/data/nb.py", exclude: ["Data/"] },
  { name: "exclude-all-but-a-folder", file: "src/nb.py", exclude: ["/*", "!/src", "!databricks.yml"] },
  { name: "exclude-all-but-another-folder", file: "other/nb.py", exclude: ["*", "!src/**", "!databricks.yml"] },
  { name: "include-folder-files-at-any-depth", source: "gitignore", file: "src/generated/nb.py", patterns: "generated/\n", include: ["generated/*"] },
  { name: "include-another-folder", source: "gitignore", file: "src/generated/nb.py", patterns: "generated/\n", include: ["other/*"] },
  // sync.paths: an empty list uploads nothing, a blank one is as if it weren't there (#1405).
  { name: "paths-empty", paths: "[]" },
  { name: "paths-only-an-empty-entry", paths: "[null]" },
  { name: "paths-blank", paths: "" },
  { name: "paths-empty-text", paths: '[""]' },
  { name: "paths-empty-with-include", paths: "[]", include: [notebook, "databricks.yml"] },
];

function makeBundle({ name, source, include, exclude, paths, file = notebook, patterns, ignoreName = `${name}.ignore` }) {
  const notebook = file;
  const dir = path.join(scratch, name);
  mkdirSync(dir);
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  const ignore = path.join(scratch, ignoreName);
  const emptyIgnore = path.join(scratch, "empty.ignore");
  writeFileSync(emptyIgnore, "");
  writeFileSync(ignore, notebook + "\n");
  git("config", "core.excludesfile", source === "core" ? ignore : emptyIgnore);
  if (source === "subsection") git("config", "core.custom.excludesfile", ignore);
  if (source === "gitignore") writeFileSync(path.join(dir, ".gitignore"), patterns ?? notebook + "\n");
  if (source === "info-exclude") writeFileSync(path.join(dir, ".git", "info", "exclude"), notebook + "\n");
  // `true` is the notebook's own path.
  const list = (patterns) => JSON.stringify(patterns === true ? [notebook] : patterns);
  const sync = include || exclude || paths !== undefined
    ? `sync:\n${paths === undefined ? "" : `  paths: ${paths}\n`}${include ? `  include: ${list(include)}\n` : ""}${exclude ? `  exclude: ${list(exclude)}\n` : ""}`
    : "";
  writeFileSync(path.join(dir, "databricks.yml"), `bundle:
  name: dbi_sync_probe
targets:
  probe:
    mode: development
    default: true
resources:
  jobs:
    probe:
      name: dbi_sync_probe
      tasks:
        - task_key: check
          notebook_task:
            notebook_path: ./${notebook}
${sync}`);
  mkdirSync(path.dirname(path.join(dir, notebook)), { recursive: true });
  writeFileSync(path.join(dir, notebook), '# Databricks notebook source\nprint("sync probe")\n');
  return dir;
}

// The CLI needs a workspace to construct the sync plan. Serve only test metadata locally.
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  const body = url.pathname.endsWith("/Me")
    ? { id: "1", userName: "sync-probe@example.invalid", active: true }
    : url.pathname.endsWith("/workspace/get-status") ? { object_type: "DIRECTORY", path: "/fake" } : {};
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
});

try {
  execFileSync(process.execPath, ["scripts/build-cli.mjs"], { cwd: root, stdio: "inherit" });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = `http://127.0.0.1:${server.address().port}`;
  const config = path.join(scratch, "databrickscfg");
  writeFileSync(config, `[sync-probe]\nhost = ${host}\ntoken = synthetic\n`, { mode: 0o600 });
  const env = {
    ...process.env,
    DATABRICKS_CONFIG_FILE: config,
    DATABRICKS_HOST: host,
    DATABRICKS_TOKEN: "synthetic",
    DATABRICKS_AUTH_TYPE: "pat",
    DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION: "1",
  };
  const cli = path.join(root, "cli", "dist", "cli.cjs");

  for (const test of cases) {
    const dir = makeBundle(test);
    const options = { cwd: dir, env, timeout: 30_000 };
    const dryRun = await run("databricks", ["bundle", "sync", "--dry-run", "-t", "probe", "-p", "sync-probe"], options);
    const uploads = /\bAction: PUT:\s*(.*)/.exec(dryRun.stdout)?.[1];
    // With an empty sync.paths, no list at all is the answer.
    const nothing = test.paths !== undefined && uploads === undefined && /\bInitial Sync Complete\b/i.test(dryRun.stdout);
    if (!nothing && (uploads === undefined || !uploads.split(",").map((file) => file.trim()).includes("databricks.yml"))) {
      throw new Error(`${test.name}: the CLI dry run did not return the expected upload list`);
    }
    const uploaded = !nothing && uploads.split(",").map((file) => file.trim()).includes(test.file ?? notebook);
    const result = await run(process.execPath, [cli, "check", dir, "--format", "json", "--fail-on", "never"], options);
    const [bundle] = JSON.parse(result.stdout).bundles;
    if (!bundle?.validated) throw new Error(`${test.name}: inspector could not validate the bundle`);
    const warned = bundle.findings.some(({ code }) => code === "excluded_from_sync");
    const matches = warned === !uploaded;
    console.log(`${matches ? "PASS" : "FAIL"} ${test.name}: CLI ${uploaded ? "uploads" : "skips"} the notebook, inspector ${warned ? "warns" : "stays quiet"}`);
    if (!matches) process.exitCode = 1;
  }
} finally {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}
