import { describe, test, expect } from "@jest/globals";
import os from "node:os";
import path from "node:path";
import {
  describeHiddenProfile,
  listProfiles,
  parseAmbiguousProfiles,
  parseProfileList,
  profileListEnv,
  profilesForHost,
  readProfileSections,
  sectionFromDescribe,
  sectionsFromProfileList,
} from "../../../databricksCli/profiles.js";

// Messages as printed by `bundle validate -t <target>` when two profiles in the config
// file point at the target's host (checked on CLI 0.299.0 and 1.21.0).
const CLI_1_21 =
  "cannot resolve bundle auth configuration: resolve: https://example-ambig.cloud.databricks.com: multiple profiles matched: first-one, second one: please set DATABRICKS_CONFIG_PROFILE or provide --profile flag to specify one. Config: host=https://example-ambig.cloud.databricks.com, config_file=/tmp/ambig.cfg. Env: DATABRICKS_CONFIG_FILE";
const CLI_0_299 =
  "cannot resolve bundle auth configuration: resolve: https://example-ambig.cloud.databricks.com: multiple profiles matched: first-one, second one: please set DATABRICKS_CONFIG_PROFILE or provide --profile flag to specify one. Config: host=https://example-ambig.cloud.databricks.com, config_file=/tmp/ambig.cfg, databricks_cli_path=/opt/databricks. Env: DATABRICKS_CONFIG_FILE, DATABRICKS_CLI_PATH";

describe("parseAmbiguousProfiles", () => {
  test.each([["CLI 1.21.0", CLI_1_21], ["CLI 0.299.0", CLI_0_299]])("reads the workspace and the profiles (%s)", (_, message) => {
    expect(parseAmbiguousProfiles(message)).toEqual({
      host: "https://example-ambig.cloud.databricks.com",
      names: ["first-one", "second one"],
    });
  });

  test("ignores other errors, including other profile errors", () => {
    expect(parseAmbiguousProfiles("notebook src/x.py not found")).toBeUndefined();
    expect(
      parseAmbiguousProfiles(
        "cannot resolve bundle auth configuration: resolve: /home/u/.databrickscfg has no NOPE profile configured",
      ),
    ).toBeUndefined();
  });
});

describe("parseProfileList", () => {
  test("reads `databricks auth profiles --skip-validate -o json`", () => {
    const json = JSON.stringify({
      profiles: [
        { name: "DEFAULT", host: "https://a.cloud.databricks.com", auth_type: "pat", valid: false, default: true, account_id: "", cloud: "aws", workspace_id: "" },
        { name: "second one", host: "https://a.cloud.databricks.com/", auth_type: "databricks-cli" },
        { host: "https://no-name" },
      ],
    });
    expect(parseProfileList(json)).toEqual([
      { name: "DEFAULT", host: "https://a.cloud.databricks.com", authType: "pat" },
      { name: "second one", host: "https://a.cloud.databricks.com/", authType: "databricks-cli" },
    ]);
  });

  test("returns nothing for output it can't read", () => {
    expect(parseProfileList("not json")).toEqual([]);
    expect(parseProfileList("{}")).toEqual([]);
  });
});

describe("profilesForHost", () => {
  test("matches the workspace regardless of a trailing slash or letter case", () => {
    const profiles = [
      { name: "a", host: "https://A.cloud.databricks.com/" },
      { name: "b", host: "https://a.cloud.databricks.com" },
      { name: "other", host: "https://b.cloud.databricks.com" },
      { name: "no-host" },
    ];
    expect(profilesForHost(profiles, "https://a.cloud.databricks.com").map((p) => p.name)).toEqual(["a", "b"]);
  });
});

// Output of Databricks CLI v1.31.0 for a throwaway config file (#1060). Paths shortened.
const PROFILES_1_31 = JSON.stringify({
  profiles: [
    { name: "withhost", host: "https://adb-111.azuredatabricks.net", cloud: "azure", auth_type: "databricks-cli", valid: false },
    { name: "tokenprof", host: "https://adb-222.azuredatabricks.net", cloud: "azure", auth_type: "", valid: false },
    { name: "weird name", host: "https://adb-333.azuredatabricks.net", cloud: "azure", auth_type: "", valid: false },
  ],
});
const fileSource = { type: "config file", name: "/t/cfg" };
const describe131 = (configuration: Record<string, unknown>) =>
  JSON.stringify({
    status: "error",
    error: {},
    details: {
      auth_type: "",
      configuration: {
        config_file: { value: "/t/cfg", source: { type: "environment variable", name: "DATABRICKS_CONFIG_FILE" } },
        profile: { value: "x", source: { type: "flag", name: "--profile" } },
        ...configuration,
      },
    },
  });

describe("profiles from the Databricks CLI, never from the file (#1060)", () => {
  test("auth profiles: host and auth type of each profile, an empty auth type left out", () => {
    expect(sectionsFromProfileList(PROFILES_1_31)).toEqual(
      new Map([
        ["withhost", { host: "https://adb-111.azuredatabricks.net", auth_type: "databricks-cli" }],
        ["tokenprof", { host: "https://adb-222.azuredatabricks.net" }],
        ["weird name", { host: "https://adb-333.azuredatabricks.net" }],
      ]),
    );
    // An empty file, or one with only comments.
    expect(sectionsFromProfileList('{"profiles": null}')).toEqual(new Map());
    expect(sectionsFromProfileList("not json")).toBeUndefined();
    expect(sectionsFromProfileList("{}")).toBeUndefined();
  });

  test("auth describe: what the file sets for a hidden profile; other settings only as set, never their value", () => {
    expect(sectionFromDescribe(describe131({ auth_type: { value: "databricks-cli", source: fileSource } }))).toEqual({ auth_type: "databricks-cli" });
    const token = sectionFromDescribe(describe131({ token: { value: "********", source: fileSource } }));
    expect(token).toEqual({ token: "set" });
    // A name the file doesn't have, or an empty profile: nothing a sign-in would replace.
    expect(sectionFromDescribe(describe131({}))).toBeUndefined();
    // Values from anywhere but the file don't count.
    expect(sectionFromDescribe(describe131({ host: { value: "https://env.example.invalid", source: { type: "environment variable", name: "DATABRICKS_HOST" } } }))).toBeUndefined();
    expect(sectionFromDescribe("not json")).toBe("unreadable");
  });

  test("the CLI gets the file in full and no other DATABRICKS_ setting", () => {
    expect(profileListEnv("/t/cfg", { PATH: "/usr/bin", DATABRICKS_HOST: "h", DATABRICKS_TOKEN: "t", databricks_config_profile: "p" })).toEqual({
      PATH: "/usr/bin",
      DATABRICKS_CONFIG_FILE: "/t/cfg",
    });
  });

  test("no file yet is no profiles; any other failure is a reason, so nothing is offered", async () => {
    const fail = (stderr: string) => (async () => {
      throw Object.assign(new Error("exit 1"), { stderr });
    }) as unknown as Parameters<typeof readProfileSections>[2];
    const missing = fail("Error: cannot parse config file: no configuration file found at /t/cfg; please create one by running 'databricks auth login'");
    expect(await readProfileSections("databricks", "/t/cfg", missing)).toEqual({ sections: new Map() });
    expect(await describeHiddenProfile("databricks", "/t/cfg", "x", missing)).toBeUndefined();
    const broken = fail("Error: cannot parse config file: key-value delimiter not found: badline");
    expect(await readProfileSections("databricks", "/t/cfg", broken)).toEqual({ reason: expect.stringMatching(/can't read \/t\/cfg/) });
    expect(await describeHiddenProfile("databricks", "/t/cfg", "x", broken)).toBe("unreadable");
  });

  test("what the CLI prints is read; output that isn't the expected JSON is a reason, never a guess", async () => {
    const answer = (stdout: string) => (async () => ({ stdout, stderr: "" })) as unknown as Parameters<typeof readProfileSections>[2];
    const env: NodeJS.ProcessEnv[] = [];
    const recording = (async (_file: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      env.push(options.env);
      return { stdout: PROFILES_1_31, stderr: "" };
    }) as unknown as Parameters<typeof readProfileSections>[2];
    const read = await readProfileSections("databricks", "/t/cfg", recording);
    expect("sections" in read && [...read.sections.keys()]).toEqual(["withhost", "tokenprof", "weird name"]);
    expect(env[0]?.DATABRICKS_CONFIG_FILE).toBe("/t/cfg");
    expect(await readProfileSections("databricks", "/t/cfg", answer("Error: not json"))).toEqual({ reason: expect.stringMatching(/can't read/) });
    const noStderr = (async () => {
      throw new Error("spawn ENOENT");
    }) as unknown as Parameters<typeof readProfileSections>[2];
    expect(await readProfileSections("databricks", "/t/cfg", noStderr)).toEqual({ reason: expect.stringMatching(/can't read/) });
    expect(await describeHiddenProfile("databricks", "/t/cfg", "x", noStderr)).toBe("unreadable");
    expect(await describeHiddenProfile("databricks", "/t/cfg", "x", answer(describe131({ auth_type: { value: "databricks-cli", source: fileSource } })))).toEqual({
      auth_type: "databricks-cli",
    });
  });

  test("the profile picker's list: the CLI's profiles, or none when it fails", async () => {
    const ok = (async () => ({ stdout: PROFILES_1_31, stderr: "" })) as unknown as Parameters<typeof listProfiles>[1];
    const fails = (async () => {
      throw new Error("exit 1");
    }) as unknown as Parameters<typeof listProfiles>[1];
    expect((await listProfiles("databricks", ok)).map((p) => p.name)).toEqual(["withhost", "tokenprof", "weird name"]);
    expect(await listProfiles("databricks", fails)).toEqual([]);
  });

  test("a CLI that can't be started: no profiles, a reason, or unreadable", async () => {
    const missing = path.join(os.tmpdir(), "dbi-no-such-dir", "databricks");
    expect(await listProfiles(missing)).toEqual([]);
    expect(await readProfileSections(missing, "/t/cfg")).toEqual({ reason: expect.stringMatching(/can't read/) });
    expect(await describeHiddenProfile(missing, "/t/cfg", "x")).toBe("unreadable");
  });

  test("a listed profile with no host or sign-in type keeps just its name", () => {
    expect(parseProfileList(JSON.stringify({ profiles: [{ name: "bare" }, { host: "https://no-name.example.invalid" }] }))).toEqual([{ name: "bare" }]);
    expect(sectionsFromProfileList(JSON.stringify({ profiles: [{ name: "bare" }] }))).toEqual(new Map([["bare", {}]]));
  });

  test("auth describe output in an unexpected shape is unreadable or nothing, and only strings are kept as written", () => {
    expect(sectionFromDescribe(JSON.stringify({ details: {} }))).toBeUndefined();
    expect(sectionFromDescribe(JSON.stringify({ details: { configuration: [] } }))).toBe("unreadable");
    expect(sectionFromDescribe(JSON.stringify({ details: { configuration: null } }))).toBe("unreadable");
    expect(sectionFromDescribe(describe131({ odd: null, host: { value: 42, source: fileSource } }))).toEqual({ host: "set" });
  });

  test("the profile name goes to the CLI as one argument, so a name starting with - is not a flag", async () => {
    const calls: string[][] = [];
    const run = (async (_file: string, args: string[]) => {
      calls.push(args);
      return { stdout: describe131({}), stderr: "" };
    }) as unknown as Parameters<typeof describeHiddenProfile>[3];
    await describeHiddenProfile("databricks", "/t/cfg", "-dash", run);
    expect(calls).toEqual([["auth", "describe", "--profile=-dash", "--output", "json"]]);
  });
});
