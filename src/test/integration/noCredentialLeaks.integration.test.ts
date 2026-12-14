import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { inspectBundleAnalysis } from "../../bundle/inspectBundle.js";
import { validateBundle } from "../../bundle/validateBundle.js";
import { readProfileSections } from "../../databricksCli/profiles.js";
import { planSignIn, signsInAs } from "../../databricksCli/signIn.js";

// SECURITY.md says the structural preview makes no network requests and that credentials
// never reach what the extension shows. This runs the real Databricks CLI with made-up
// credentials in the config file and the environment, with every request recorded, so a
// change that breaks either claim fails here.
const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
const CANARY = "CANARY-dbi-credential-7f3e9c";
const HOST = "https://adb-1234.example.invalid";
const AZURE_SP = [
  "azure_workspace_resource_id = /subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg/providers/Microsoft.Databricks/workspaces/ws",
  "azure_tenant_id = 11111111-1111-1111-1111-111111111111",
  "azure_client_id = 22222222-2222-2222-2222-222222222222",
  `azure_client_secret = ${CANARY}-azure`,
  "auth_type = azure-client-secret",
];

/** JSON of anything, Maps and Sets included, to search for the canary. */
const text = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (v instanceof Map ? [...v] : v instanceof Set ? [...v] : v));

describe("no credential leaves through the extension (#1060)", () => {
  let dir: string;
  let bundle: string;
  let config: string;
  let signInConfig: string;
  let proxy: Server;
  /** Each request as it arrived: through the proxy only its first line, plain HTTP whole. */
  const connections: string[] = [];
  const saved: Record<string, string | undefined> = {};
  const ENV_KEYS = ["HOME", "USERPROFILE", "DATABRICKS_CONFIG_FILE", "DATABRICKS_TOKEN", "DATABRICKS_CLIENT_SECRET", "DATABRICKS_HOST", "DATABRICKS_CONFIG_PROFILE", "HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "NO_PROXY", "no_proxy"];

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "dbi-canary-"));
    bundle = path.join(dir, "bundle");
    config = path.join(dir, "databrickscfg");
    await mkdir(path.join(bundle, "src"), { recursive: true });
    await writeFile(path.join(bundle, "src", "load.py"), "# Databricks notebook source\nprint(1)\n");
    await writeFile(
      path.join(bundle, "databricks.yml"),
      ["bundle:", "  name: canary", "workspace:", `  host: ${HOST}`, "resources:", "  jobs:", "    nightly:", "      name: nightly", "      tasks:", "        - task_key: load", "          notebook_task:", "            notebook_path: ./src/load.py", "targets:", "  dev:", "    default: true", ""].join("\n"),
    );
    await writeFile(
      config,
      [
        "[DEFAULT]", `host = ${HOST}`, `token = ${CANARY}-pat`,
        "[sp]", `host = ${HOST}`, "client_id = sp-id", `client_secret = ${CANARY}-sp`,
        "[hidden]", `token = ${CANARY}-hidden`, "",
      ].join("\n"),
    );
    // Records every request, as a proxy and as a plain HTTP workspace; answers 404.
    proxy = createServer((socket: Socket) => {
      socket.once("data", (data) => {
        connections.push(data.toString("latin1"));
        socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
      });
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    // The same profiles, at a plain HTTP address, so what a request carries can be read.
    signInConfig = path.join(dir, "signin.cfg");
    await writeFile(
      signInConfig,
      [
        "[DEFAULT]", `host = ${url}`, `token = ${CANARY}-pat`,
        "[sp]", `host = ${url}`, "client_id = sp-id", `client_secret = ${CANARY}-sp`,
        "[hidden]", `token = ${CANARY}-hidden`,
        // Azure service principals sign in at Microsoft as soon as a command resolves their
        // auth (auth describe did, #1060): listing profiles must not.
        "[azure-sp]", `host = ${url}`, ...AZURE_SP,
        "[azure-hidden]", ...AZURE_SP,
        "",
      ].join("\n"),
    );
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    // A fresh home folder: no cache from an earlier run hides a request (CLI 0.299.2 caches host metadata).
    const home = path.join(dir, "home");
    await mkdir(home);
    Object.assign(process.env, {
      HOME: home,
      USERPROFILE: home,
      DATABRICKS_CONFIG_FILE: config,
      DATABRICKS_TOKEN: `${CANARY}-env`,
      DATABRICKS_CLIENT_SECRET: `${CANARY}-env-secret`,
      DATABRICKS_HOST: HOST,
      HTTPS_PROXY: url,
      HTTP_PROXY: url,
      https_proxy: url,
      http_proxy: url,
    });
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
    delete process.env.DATABRICKS_CONFIG_PROFILE;
  });

  afterAll(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  test("the structural preview makes no network request and shows no credential", async () => {
    const result = await validateBundle(bundle, undefined, cli);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { graph, issues } = await inspectBundleAnalysis(result, bundle);
    expect(graph.nodes.length).toBeGreaterThan(0);
    expect(text({ result, graph, issues })).not.toContain(CANARY);
    expect(connections).toEqual([]);
    connections.length = 0;
  }, 60_000);

  // Older CLIs (seen on 0.299.2, not on 1.31.0) fetch each profile's public
  // /.well-known/databricks-config while listing profiles: no credential may go with it.
  test("the sign-in plan, from the CLI's profiles, holds no credential and sends none", async () => {
    const listed = await readProfileSections(cli, signInConfig);
    expect("sections" in listed).toBe(true);
    if (!("sections" in listed)) return;
    const sections = listed.sections;
    const host = (listed.sections.get("DEFAULT") ?? {}).host ?? HOST;
    const plans = ["DEFAULT", "sp", "hidden", undefined].map((profile) => planSignIn({ host, profile, sections }));
    const banners = plans.map((plan) => signsInAs(plan, { named: "setting", defaultOnly: false }));
    expect(text({ listed, plans, banners })).not.toContain(CANARY);
    // Only the public settings page older CLIs read; any other request, to a workspace or a
    // sign-in server such as login.microsoftonline.com, fails this.
    const firstLines = connections.map((request) => request.split("\r\n")[0] ?? "");
    expect(firstLines.filter((line) => !/^GET \S*\/\.well-known\/databricks-config HTTP\//.test(line))).toEqual([]);
    expect(connections.join("\n")).not.toContain(CANARY);
    expect(connections.join("\n")).not.toMatch(/^authorization:/im);
  }, 60_000);
});
