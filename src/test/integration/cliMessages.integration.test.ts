import { afterAll, afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { SIGN_IN_CODES, targetFallback, type FallbackCode } from "../../bundle/fallbackReason.js";
import { validateBundle } from "../../bundle/validateBundle.js";
import { runCli, type CliIo } from "../../cli/main.js";
import { startFakeWorkspace } from "./fakeWorkspace.js";

/**
 * Messages the inspector reads to say something clearer or to offer a sign-in. When a new
 * Databricks CLI words one differently, users see a plainer message and nothing breaks, so
 * these tests are what says so. No sign-in and no real workspace: the servers are on this
 * computer, and the home folder and profiles are made up.
 */
const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
const savedEnv = { ...process.env };
const created: string[] = [];
const servers: (() => Promise<void>)[] = [];
let home: string;

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cli-messages-"));
  created.push(dir);
  return dir;
}

beforeEach(async () => {
  home = await tempDir();
  for (const name of Object.keys(process.env)) if (/^(?:DATABRICKS|BUNDLE)_/.test(name)) delete process.env[name];
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    DATABRICKS_CONFIG_FILE: path.join(home, "profiles.cfg"),
    // Never this computer's keychain.
    DATABRICKS_AUTH_STORAGE: "plaintext",
  });
  await writeFile(path.join(home, "profiles.cfg"), "");
});

afterEach(async () => {
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  await Promise.all(servers.splice(0).map((close) => close()));
});

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A workspace whose sign-in server refuses to renew a sign-in, or hangs up without an answer. */
async function signInServer(renewal: "refused" | "no answer"): Promise<string> {
  const server: Server = createServer((request, response) => {
    const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.url?.includes("/.well-known/oauth-authorization-server")) {
      send(200, { authorization_endpoint: `${host}/oidc/v1/authorize`, token_endpoint: `${host}/oidc/v1/token` });
    } else if (request.url?.endsWith("/oidc/v1/token")) {
      if (renewal === "no answer") request.socket.destroy();
      else send(400, { error: "invalid_grant", error_description: "Refresh token is invalid" });
    } else send(404, { error_code: "RESOURCE_DOES_NOT_EXIST", message: "not here" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** What `databricks auth login` leaves on disk, long expired. */
async function expiredSignIn(host: string): Promise<void> {
  const token = { access_token: "made-up", token_type: "Bearer", refresh_token: "made-up", expiry: "2020-01-01T00:00:00Z" };
  await mkdir(path.join(home, ".databricks"));
  await writeFile(path.join(home, ".databricks", "token-cache.json"), JSON.stringify({ version: 1, tokens: { made: token, [host]: token } }), { mode: 0o600 });
}

const profiles = (text: string) => writeFile(path.join(home, "profiles.cfg"), text);
const browserProfile = (host: string) => profiles(`[made]\nhost = ${host}\nauth_type = databricks-cli\n`);
const tokenProfile = (name: string, host: string) => `[${name}]\nhost = ${host}\ntoken = made-up\n`;

async function bundleAt(workspace: string, rest: string[] = [], name = "{name: cli_messages}"): Promise<string> {
  const dir = await tempDir();
  await writeFile(path.join(dir, "databricks.yml"), [`bundle: ${name}`, "targets:", "  dev:", `    workspace: ${workspace}`, ...rest, ""].join("\n"));
  return dir;
}

/** Fails with what to update, and the CLI's own words. */
function expectRead(what: string, where: string, got: unknown, wanted: unknown, said: string): void {
  if (JSON.stringify(got) === JSON.stringify(wanted)) return;
  throw new Error([
    `The Databricks CLI may have reworded a message the inspector reads: ${what}.`,
    `Update ${where}.`,
    `Expected: ${JSON.stringify(wanted)}`,
    `Received: ${JSON.stringify(got)}`,
    `The CLI said: ${said}`,
  ].join("\n"));
}

describe(`the Databricks CLI's messages (${cli})`, () => {
  test.each<{ what: string; code: FallbackCode; offered: boolean; setUp: () => Promise<string> }>([
    {
      what: "no saved sign-in", code: "not_logged_in", offered: true,
      setUp: async () => {
        const host = await signInServer("refused");
        await browserProfile(host);
        return bundleAt(`{host: "${host}"}`);
      },
    },
    {
      what: "an expired sign-in", code: "login_expired", offered: true,
      setUp: async () => {
        const host = await signInServer("refused");
        await browserProfile(host);
        await expiredSignIn(host);
        return bundleAt(`{host: "${host}"}`);
      },
    },
    {
      what: "a renewal that got no answer", code: "login_unreachable", offered: false,
      setUp: async () => {
        const host = await signInServer("no answer");
        await browserProfile(host);
        await expiredSignIn(host);
        return bundleAt(`{host: "${host}"}`);
      },
    },
    {
      what: "a host that isn't a web address", code: "invalid_host", offered: false,
      setUp: async () => {
        process.env.DATABRICKS_TOKEN = "made-up";
        return bundleAt('{host: "not a url"}');
      },
    },
    {
      what: "a host that isn't a web address, with a profile", code: "invalid_host", offered: false,
      setUp: async () => {
        await profiles(tokenProfile("made", "https://one.example.invalid"));
        return bundleAt('{host: "not a url", profile: made}');
      },
    },
    {
      what: "a profile for another workspace", code: "other_workspace", offered: false,
      setUp: async () => {
        await profiles(tokenProfile("made", "https://one.example.invalid"));
        return bundleAt('{host: "https://two.example.invalid", profile: made}');
      },
    },
    {
      what: "a profile that doesn't exist", code: "no_profile", offered: true,
      setUp: async () => {
        await profiles(tokenProfile("made", "https://one.example.invalid"));
        return bundleAt('{host: "https://one.example.invalid", profile: missing}');
      },
    },
    {
      what: "several profiles for the workspace", code: "several_profiles", offered: false,
      setUp: async () => {
        await profiles(tokenProfile("a", "https://one.example.invalid") + tokenProfile("b", "https://one.example.invalid"));
        return bundleAt('{host: "https://one.example.invalid"}');
      },
    },
  ])("$what", async ({ what, code, offered, setUp }) => {
    const result = await validateBundle(await setUp(), "dev", cli);
    if (result.ok) throw new Error("the target was expected to fail");
    const fallback = targetFallback(result.error);
    expectRead(what, "src/bundle/fallbackReason.ts", fallback.code, code, fallback.message);
    expect(SIGN_IN_CODES.has(fallback.code)).toBe(offered);
  });

  /** The findings of `check --target dev`, against a pretend workspace that accepts the sign-in. */
  async function findingsAt(rest: string[], name?: string): Promise<{ code: string; message: string }[]> {
    const workspace = await startFakeWorkspace();
    servers.push(workspace.close);
    process.env.DATABRICKS_TOKEN = "made-up";
    const dir = await bundleAt(`{host: "${workspace.host}"${name ? ', root_path: "/Workspace/Users/tester@example.com/${bundle.name}/x"' : ""}}`, rest, name);
    let stdout = "";
    let stderr = "";
    const io: CliIo = { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text), cwd: dir, env: {}, isTty: false };
    await runCli(["check", dir, "--target", "dev", "--format", "json", "--databricks-cli", cli], io);
    if (!stdout.trim()) throw new Error(`check printed nothing: ${stderr}`);
    return JSON.parse(stdout).bundles[0].findings;
  }

  test("a value outside a setting's allowed list", async () => {
    const findings = await findingsAt([
      "resources:", "  jobs:", "    nightly:", "      name: nightly",
      '      schedule: {pause_status: PAUSE, quartz_cron_expression: "0 0 0 * * ?", timezone_id: UTC}',
    ]);
    const said = JSON.stringify(findings);
    expectRead(
      "a value outside a setting's allowed list", "ENUM_WARNING_RE in src/bundle/issues.ts",
      findings.filter((finding) => finding.message.includes("PAUSE")).map((finding) => finding.message),
      ['"PAUSE" isn\'t a value Databricks accepts here. Databricks may use UNPAUSED, so the schedule may run.'], said,
    );
  });

  test("a bundle with no name is reported once", async () => {
    const findings = await findingsAt([], "{}");
    expectRead(
      "a bundle with no name", 'the `required field "name" is not set` comparison in src/bundle/issues.ts',
      findings.map((finding) => finding.code), ["empty_bundle_name_in_root_path"], JSON.stringify(findings),
    );
  });
});
