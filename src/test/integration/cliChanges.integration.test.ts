import { afterAll, beforeAll, describe, expect, jest, test } from "@jest/globals";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { runCli, type CliIo } from "../../cli/main.js";
import { GitRepository, useEmptyGitSettings, type Files } from "../gitRepository.js";
import { databricksCli } from "./bundleSchemaSettings.js";
import { cliIsAtLeast } from "./cliVersion.js";

/**
 * `changes` (#104) as a pull request meets it: real git, the real CLI, and checkouts made the way
 * `actions/checkout` makes them. Every case makes its own repositories, so they run together.
 */

const hasDiff = cliIsAtLeast(1, 26, 0);
const environmentBefore = { ...process.env };
let folder: string;
let made = 0;

beforeAll(async () => {
  // Each run mutes these for itself, but here several runs overlap.
  for (const name of ["log", "info", "debug", "warn"] as const) jest.spyOn(console, name).mockImplementation(() => {});
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-cli-changes-")));
  const empty = path.join(folder, "empty");
  await writeFile(empty, "");
  useEmptyGitSettings(empty);
  process.env.DATABRICKS_CONFIG_FILE = empty;
  for (const name of Object.keys(process.env)) if (/^(DATABRICKS_(HOST|TOKEN|CONFIG_PROFILE)|BUNDLE_VAR_)/.test(name)) delete process.env[name];
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}
async function changes(cwd: string, argv: string[] = [], env: NodeJS.ProcessEnv = {}): Promise<Ran> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text), cwd, env, isTty: false };
  const code = await runCli(["changes", "--databricks-cli", databricksCli, ...argv], io);
  return { code, stdout, stderr };
}

/** A bundle with one job for each name, such as `{ load: "one" }`. */
const bundle = (names: Record<string, string>, extra = ""): string =>
  `bundle:\n  name: t\n${extra}resources:\n  jobs:\n${Object.entries(names).map(([key, name]) => `    ${key}:\n      name: ${name}\n`).join("")}`;
const START = { load: "one", mate: "two" };

const server = (files: Files): Promise<GitRepository> => GitRepository.create(path.join(folder, String(made++), "origin"), files);

/**
 * A pull request that renames job `load`, and its base, on which someone renamed job `mate` since.
 * GitHub makes the merge commit; a run gets it as `refs/pull/1/merge`.
 */
async function pullRequest(base = "main"): Promise<{ origin: GitRepository; env: NodeJS.ProcessEnv; head: string }> {
  const origin = await server({ "databricks.yml": bundle(START) });
  if (base !== "main") {
    await origin.git("checkout", "-qb", base);
    await origin.commit({ "databricks.yml": bundle({ ...START, release: "only here" }) });
  }
  const start = base === "main" ? START : { ...START, release: "only here" };
  await origin.git("checkout", "-qb", "feat");
  await origin.commit({ "databricks.yml": bundle({ ...start, load: "renamed" }) });
  const head = await origin.git("rev-parse", "HEAD");
  await origin.git("checkout", "-q", base);
  await origin.commit({ "resources/later.yml": "resources: {}\n", "databricks.yml": bundle(start, "# someone else\ninclude: [resources/*.yml]\n") });
  await origin.git("checkout", "-q", "--detach");
  await origin.git("merge", "-q", "--no-ff", "-m", "Merge feat", "-X", "ours", "feat");
  const merge = await origin.git("rev-parse", "HEAD");
  await origin.git("update-ref", "refs/pull/1/merge", merge);
  await origin.git("checkout", "-q", "main");
  return { origin, head, env: { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: base, GITHUB_HEAD_REF: "feat", GITHUB_REF: "refs/pull/1/merge", GITHUB_SHA: merge } };
}

/** What `actions/checkout` does with this `fetch-depth`; 0 is the whole history and every branch. With `sparse-checkout` or `filter` it gets only the files it writes. */
async function checkout(origin: GitRepository, sha: string, depth: number, onlyWritten = false): Promise<GitRepository> {
  const root = path.join(path.dirname(origin.root), `checkout-${depth}`);
  await mkdir(root);
  const run = new GitRepository(root);
  await origin.git("config", "uploadpack.allowAnySHA1InWant", "true");
  await origin.git("config", "uploadpack.allowFilter", "true");
  await run.git("init", "-q");
  await run.git("remote", "add", "origin", origin.url);
  if (depth === 0) await run.git("fetch", "-q", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*", `+${sha}:refs/remotes/pull/1/merge`);
  else await run.git("fetch", "-q", "--no-tags", ...(onlyWritten ? ["--filter=blob:none"] : []), `--depth=${depth}`, "origin", `+${sha}:refs/remotes/pull/1/merge`);
  await run.git("checkout", "-q", "--force", "refs/remotes/pull/1/merge");
  return run;
}

/** The report of the pull request above: its own change, and not the one made on the base since. */
const ITS_CHANGE = /\*\*1 change\*\* in 1 resource\.[\s\S]*\n\| job load \| name changed: ~~one~~ → renamed \(`databricks\.yml:\d+`\) \|\n/;

(hasDiff ? describe : describe.skip)(`the report on a pull request (${databricksCli})`, () => {
  test.concurrent.each([["main"], ["release"]])("two commits are enough, also when it is for branch %s", async (base) => {
    const { origin, env } = await pullRequest(base);
    const run = await checkout(origin, env.GITHUB_SHA!, 2);
    const { code, stdout, stderr } = await changes(run.root, [], env);
    expect(stderr).toBe("");
    expect(stdout).toMatch(ITS_CHANGE);
    expect(stdout).toContain(`Compared with \`${base}\``);
    expect(code).toBe(0);
  });

  test.concurrent.each([["main"], ["release"]])("the whole history gives the same report for branch %s", async (base) => {
    const { origin, env } = await pullRequest(base);
    const [two, whole] = await Promise.all([2, 0].map(async (depth) => changes((await checkout(origin, env.GITHUB_SHA!, depth)).root, [], env)));
    expect(whole).toEqual(two);
  });

  test.concurrent("one commit isn't enough: it says what to set", async () => {
    const { origin, env } = await pullRequest();
    const run = await checkout(origin, env.GITHUB_SHA!, 1);
    expect(await changes(run.root, [], env)).toEqual({
      code: 3,
      stdout: "",
      stderr: "The commit of main this pull request is compared with isn't in this checkout. Set fetch-depth: 2 in actions/checkout.\n",
    });
  });

  test.concurrent("a workflow that checks out the pull request's own last commit", async () => {
    const { origin, env, head } = await pullRequest();
    const run = await checkout(origin, env.GITHUB_SHA!, 0);
    await run.git("checkout", "-q", head);
    const { code, stdout } = await changes(run.root, [], env);
    expect(stdout).toMatch(ITS_CHANGE);
    expect(code).toBe(0);

    const short = await checkout(origin, head, 1);
    expect(await changes(short.root, [], env)).toMatchObject({ code: 3, stdout: "", stderr: "Branch main, which this pull request is for, isn't in this checkout. Set fetch-depth: 0 in actions/checkout.\n" });
  });

  test.concurrent("--format github: the report on the summary page after what is there, and one line in the log", async () => {
    const { origin, env } = await pullRequest();
    const run = await checkout(origin, env.GITHUB_SHA!, 2);
    const summary = path.join(path.dirname(origin.root), "summary.md");
    await writeFile(summary, "An earlier step\n");
    const { code, stdout } = await changes(run.root, ["--format", "github"], { ...env, GITHUB_STEP_SUMMARY: summary });
    expect(stdout).toBe("Databricks Bundle Inspector: the report on 1 bundle is on the run's summary page.\n");
    expect(await readFile(summary, "utf-8")).toMatch(new RegExp(`^An earlier step\n[\\s\\S]*${ITS_CHANGE.source}`));
    expect(code).toBe(0);
  });
});

(hasDiff ? describe : describe.skip)(`the report on a branch (${databricksCli})`, () => {
  /** A clone on a new branch, with what is saved but not committed. */
  async function branch(before: Files, after: Files): Promise<GitRepository> {
    const me = await (await server(before)).clone("me");
    await me.git("checkout", "-qb", "feat");
    await me.write(after);
    return me;
  }

  test.concurrent("saved changes, compared with where the branch was made from", async () => {
    const me = await branch({ "databricks.yml": bundle(START) }, { "databricks.yml": bundle({ ...START, load: "renamed" }) });
    const { code, stdout } = await changes(me.root);
    expect(stdout).toMatch(ITS_CHANGE);
    expect(stdout).toContain("Compared with `main`");
    expect(code).toBe(0);
  });

  test.concurrent("--base names a branch, a tag or a commit, and one that isn't there is a setup problem", async () => {
    const me = await branch({ "databricks.yml": bundle(START) }, {});
    const first = await me.git("rev-parse", "HEAD");
    await me.git("tag", "v1");
    await me.commit({ "databricks.yml": bundle({ ...START, load: "renamed" }) });
    for (const base of ["main", "origin/main", "refs/heads/main", "v1", first]) expect((await changes(me.root, ["--base", base])).stdout).toMatch(ITS_CHANGE);
    // A branch of one's own is meant before the server's of that name.
    await me.git("branch", "mine", "HEAD");
    await me.git("update-ref", "refs/remotes/origin/mine", first);
    expect((await changes(me.root, ["--base", "mine"])).stdout).toContain("No settings changed");
    expect(await changes(me.root, ["--base", "gone"])).toMatchObject({ code: 3, stdout: "", stderr: expect.stringContaining('"gone" was not found in this repository.') });
  });

  test.concurrent("a push of a branch: with only that branch checked out it says so, never that nothing changed", async () => {
    const origin = await server({ "databricks.yml": bundle(START) });
    await origin.git("checkout", "-qb", "feat");
    await origin.commit({ "databricks.yml": bundle({ ...START, load: "renamed" }) });
    const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/feat", GITHUB_REF_NAME: "feat", GITHUB_SHA: await origin.git("rev-parse", "HEAD") };
    /** What `actions/checkout` does for a push: 0 is the whole history and every branch. */
    const pushed = async (depth: number, ...argv: string[]) => {
      const root = path.join(path.dirname(origin.root), ["push", depth, ...argv].join("-").replaceAll("/", "-"));
      await mkdir(root);
      const run = new GitRepository(root);
      await run.git("init", "-q");
      await run.git("remote", "add", "origin", origin.url);
      await run.git("fetch", "-q", "--no-tags", ...(depth === 0 ? ["origin", "+refs/heads/*:refs/remotes/origin/*"] : [`--depth=${depth}`, "origin", "+refs/heads/feat:refs/remotes/origin/feat"]));
      await run.git("checkout", "-q", "--force", "-B", "feat", "refs/remotes/origin/feat");
      return changes(root, argv, env);
    };
    const [one, more, whole] = await Promise.all([1, 50, 0].map((depth) => pushed(depth)));
    for (const result of [one, more]) expect(result).toMatchObject({ code: 3, stdout: "", stderr: expect.stringMatching(/^Git has no record of the branch this one was made from\. .* fetch-depth: 0 in actions\/checkout\.\n$/) });
    expect(whole).toMatchObject({ code: 0, stdout: expect.stringMatching(ITS_CHANGE) });
    // `main` is only there as `origin/main` (#1473).
    const [named, fullName, missing] = await Promise.all([pushed(0, "--base", "main"), pushed(0, "--base", "refs/heads/main"), pushed(1, "--base", "main")]);
    // Azure Pipelines and a merge queue on GitHub have the full name in their variables.
    expect([named, fullName]).toEqual([whole, whole]);
    expect(missing).toMatchObject({ code: 3, stdout: "", stderr: expect.stringMatching(/^"main" was not found in this repository\. .* fetch-depth: 0 in actions\/checkout\.\n$/) });
  });

  test.concurrent("one bundle in a repository without commits: the others are still in the report", async () => {
    const me = await branch({ "a/databricks.yml": bundle(START) }, { "a/databricks.yml": bundle({ ...START, load: "renamed" }), "b/databricks.yml": bundle(START) });
    const own = new GitRepository(path.join(me.root, "b"));
    await own.git("init", "-q");
    const { code, stdout, stderr } = await changes(me.root);
    expect(stdout).toMatch(ITS_CHANGE);
    expect(stdout).toContain("This repository has no commits yet.");
    expect(stderr).toBe("Not compared:\nb: This repository has no commits yet. Commit the bundle once. Later changes are compared with that.\n");
    expect(code).toBe(3);
    // Alone, it is the setup problem it always was.
    expect(await changes(path.join(me.root, "b"))).toMatchObject({ code: 3, stdout: "", stderr: expect.stringMatching(/^This repository has no commits yet\./) });
  });

  test.concurrent("several bundles: changed, new, broken now, broken before and the same", async () => {
    const same = bundle(START);
    const broken = "bundle:\n  name: t\nresources: [\n";
    const me = await branch(
      { "a/databricks.yml": same, "c/databricks.yml": same, "d/databricks.yml": broken, "e/databricks.yml": same },
      { "a/databricks.yml": bundle({ ...START, load: "renamed" }), "b/databricks.yml": same, "c/databricks.yml": broken, "d/databricks.yml": same },
    );
    const { code, stdout } = await changes(me.root);
    const parts = Object.fromEntries(stdout.split(/^## Bundle changes: /m).slice(1).map((part) => [part[1], part]));
    expect(parts.a).toMatch(ITS_CHANGE);
    expect(parts.b).toContain("This bundle is new: everything in it is added.");
    expect(Object.keys(parts)).toEqual(["a", "b", "c", "d"]);
    expect(parts.c).toContain("This bundle can't be loaded.");
    expect(parts.d).toContain("The old version can't be loaded.");
    expect(parts.d).toMatch(/\nNo settings changed in `e`, compared with `main` \(\w{7}\)\.\n/);
    // No path of the machine it ran on, also not in what the Databricks CLI says.
    for (const place of [folder, os.tmpdir(), os.homedir()]) expect(stdout).not.toContain(place);
    // Nor for a file beside the bundle's folder, in either version.
    for (const [before, after] of [["resources: [\n", "resources: {}\n"], ["resources: {}\n", "resources: [\n"]] as const) {
      const shares = await branch({ "etl/databricks.yml": bundle(START, "include: [../shared/jobs.yml]\n"), "shared/jobs.yml": before }, { "shared/jobs.yml": after });
      expect((await changes(shares.root)).stdout).toMatch(/\nfailed to load (?:\.\.[\\/]+)shared[\\/]+jobs\.yml: /);
    }
    // One that doesn't load now has no report, so the run fails. One that didn't load before is no reason to.
    expect(code).toBe(1);
    await me.write({ "c/databricks.yml": same });
    expect((await changes(me.root)).code).toBe(0);
  });

  test.concurrent("a bundle that doesn't load fails the run, also when it is new, moved or was broken before (#1472)", async () => {
    const good = bundle(START);
    const broken = "bundle:\n  name: t\nresources: [\n";
    for (const [before, after, moved] of [
      [{ "README.md": "x" }, { "databricks.yml": broken }, false],
      [{ "databricks.yml": broken }, { "databricks.yml": `# edited\n${broken}` }, false],
      [{ "old/databricks.yml": good }, { "old/databricks.yml": null, "databricks.yml": broken }, true],
    ] as [Files, Files, boolean][]) {
      const me = await branch(before, after);
      const { code, stdout } = await changes(me.root);
      expect(stdout).toMatch(/\nThis bundle can't be loaded\.\n\n.*databricks\.yml.*\n/);
      expect(stdout).not.toMatch(/is new|old version/);
      expect(stdout.includes("This bundle may have moved from old/databricks.yml.")).toBe(moved);
      expect(code).toBe(1);
      await me.write({ "databricks.yml": good });
      expect((await changes(me.root)).code).toBe(0);
    }
  });

  test.concurrent("and in a checkout that doesn't have the old version of its files", async () => {
    const good = bundle(START);
    const broken = "resources: [\n";
    const own = { "databricks.yml": bundle(START, "include: [jobs.yml]\n"), "jobs.yml": "resources: {}\n" };
    for (const [before, after, code] of [
      [{ "databricks.yml": good }, { "databricks.yml": `# edited\n${good}` }, 0],
      [{ "databricks.yml": broken }, { "databricks.yml": `# edited\n${broken}` }, 1],
      // Without this file, which can't be compared, the bundle would load.
      [own, { "jobs.yml": broken }, 1],
    ] as [Files, Files, number][]) {
      const origin = await server(before);
      await origin.git("checkout", "-qb", "feat");
      await origin.commit(after);
      await origin.git("checkout", "-q", "main");
      await origin.git("merge", "-q", "--no-ff", "-m", "Merge feat", "feat");
      const sha = await origin.git("rev-parse", "HEAD");
      const run = await checkout(origin, sha, 2, true);
      const ran = await changes(run.root, [], { GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "main", GITHUB_SHA: sha });
      expect(ran).toMatchObject({ code, stdout: expect.stringContaining(code === 1 ? "\nThis bundle can't be loaded.\n" : "one of its versions isn't in this clone") });
    }
  });

  test.concurrent("a new bundle that only lacks a file a sparse checkout leaves out isn't called broken", async () => {
    const me = await branch({ "shared/b.yml": "resources: {}\n", "etl/README.md": "x" }, {});
    const include = (file: string) => me.write({ "etl/databricks.yml": bundle(START, `include: [../shared/${file}]\n`) });
    await me.git("sparse-checkout", "set", "etl");
    await include("b.yml");
    expect(await changes(path.join(me.root, "etl"))).toMatchObject({ code: 0, stdout: expect.stringContaining("This bundle is new: everything in it is added.") });
    await include("nowhere.yml");
    expect(await changes(path.join(me.root, "etl"))).toMatchObject({ code: 1, stdout: expect.stringContaining("This bundle can't be loaded.") });
  });

  test.concurrent("a bundle that moved isn't called new, one with another name is (#1261)", async () => {
    const as = (name: string) => bundle(START).replace("name: t", `name: ${name}`);
    const me = await branch({ "etl_v1/databricks.yml": as("shop") }, { "etl_v1/databricks.yml": null, "teams/etl/databricks.yml": as("shop"), "teams/ml/databricks.yml": as("models") });
    const { code, stdout } = await changes(me.root);
    const [, etl, ml] = stdout.split(/^## Bundle changes: /m);
    expect(etl).toContain("`teams/etl`\n\nThis bundle may have moved from etl_v1/databricks.yml. What changed in it isn't shown. Check for removed resources: the next deploy may delete them.\n");
    expect(ml).toContain("This bundle is new: everything in it is added.");
    expect(code).toBe(0);
  });

  test.concurrent("a repository with nothing to compare with", async () => {
    const alone = await GitRepository.create(path.join(folder, String(made++), "alone"), { "databricks.yml": bundle(START) });
    await alone.git("checkout", "-q", "--detach");
    await alone.git("branch", "-D", "main");
    expect(await changes(alone.root)).toMatchObject({ code: 3, stdout: "", stderr: expect.stringContaining("Name it with --base") });

    const plain = path.join(folder, String(made++));
    await mkdir(plain);
    await writeFile(path.join(plain, "databricks.yml"), bundle(START));
    expect(await changes(plain)).toMatchObject({ code: 3, stdout: "" });
  });

  test.concurrent("runs nothing from the bundle and leaves the repository as it was", async () => {
    const scripts = (when: string) => `experimental:\n  scripts:\n    ${when}: "echo ran > RAN.txt"\nartifacts:\n  wheel:\n    type: whl\n    build: "echo ran > BUILT.txt"\n`;
    const [after, before] = await Promise.all(["postinit", "preinit"].map((when) => branch({ "databricks.yml": bundle(START, scripts(when)) }, { "databricks.yml": bundle({ ...START, load: "renamed" }, scripts(when)) })));
    const state = (me: GitRepository) => Promise.all([readdir(me.root), me.git("status", "--porcelain", "--ignored"), me.git("for-each-ref"), me.git("reflog")]);
    const saved = await Promise.all([after!, before!].map(state));
    expect((await changes(after!.root)).stdout).toMatch(ITS_CHANGE);
    // This one can change the files before the Databricks CLI reads them.
    expect((await changes(before!.root)).stdout).toContain("preinit script");
    expect(await Promise.all([after!, before!].map(state))).toEqual(saved);
  });
});

(hasDiff ? describe : describe.skip)(`the report and the network (${databricksCli})`, () => {
  test("contacts no workspace and nothing else, also when there is a sign-in", async () => {
    const workspace = "targets:\n  dev:\n    default: true\n    workspace: { host: https://dbi-test.cloud.databricks.com }\n";
    const origin = await server({ "databricks.yml": bundle(START, workspace) });
    await origin.write({ "databricks.yml": bundle({ ...START, load: "renamed" }, workspace) });
    // Everything the Databricks CLI sends to another machine goes through this proxy, which refuses it.
    const asked: string[] = [];
    const proxy = http.createServer((request, response) => {
      asked.push(String(request.url));
      response.writeHead(403).end();
    });
    proxy.on("connect", (request, socket) => {
      asked.push(String(request.url));
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const saved = { ...process.env };
    const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    Object.assign(process.env, { HTTPS_PROXY: address, HTTP_PROXY: address, NO_PROXY: "", DATABRICKS_HOST: "https://dbi-test.cloud.databricks.com", DATABRICKS_TOKEN: "not-a-token" });
    try {
      const { code, stdout } = await changes(origin.root, ["--base", "main"]);
      expect(stdout).toMatch(ITS_CHANGE);
      expect(code).toBe(0);
      expect(asked).toEqual([]);
      // The proof that the proxy would have seen it: the same bundle, validated with the sign-in.
      await new Promise((resolve) => execFile(databricksCli, ["bundle", "validate", "-t", "dev"], { cwd: origin.root, env: process.env, timeout: 20_000 }, resolve));
      expect(asked).toContain("dbi-test.cloud.databricks.com:443");
    } finally {
      process.env = saved;
      proxy.close();
    }
  });
});

test("no Databricks CLI at the path given: a setup problem", async () => {
  const origin = await server({ "databricks.yml": bundle(START) });
  const missing = path.join(folder, "no-databricks");
  expect(await changes(origin.root, ["--databricks-cli", missing])).toMatchObject({ code: 3, stdout: "", stderr: expect.stringContaining("is not a working Databricks CLI") });
});

test.each([[["--base", "main"], {}], [[], { GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "main", GITHUB_SHA: "x" }]])("no programs on PATH is a setup problem, not a fault of ours: %j %j", async (argv, env) => {
  const origin = await server({ "databricks.yml": bundle(START) });
  const saved = process.env.PATH;
  process.env.PATH = folder;
  try {
    expect(await changes(origin.root, argv, env)).toMatchObject({ code: 3, stdout: "" });
  } finally {
    process.env.PATH = saved;
  }
});

(hasDiff ? describe.skip : describe)(`the report on an older CLI (${databricksCli})`, () => {
  test("says which release it needs", async () => {
    const origin = await server({ "databricks.yml": bundle(START) });
    const { code, stderr } = await changes(origin.root, ["--base", "main"]);
    expect(stderr).toContain("v1.26.0");
    expect(code).toBe(3);
  });
});
