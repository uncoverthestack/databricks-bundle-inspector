import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describeHiddenProfile, readProfileSections } from "../../databricksCli/profiles.js";

// The sign-in reads profiles through the Databricks CLI, never from the file (#1060). This
// runs the real CLI on a throwaway config file: no workspace is contacted, nothing signs in.
const cli = process.env.SEMANTIC_CLI_COMMAND?.trim() || "databricks";
const SECRET = "dapi-fake-test-only-1060";

describe("sign-in profiles from the Databricks CLI (#1060)", () => {
  let dir: string;
  let config: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "dbi-profiles-"));
    config = path.join(dir, "databrickscfg");
    await writeFile(
      config,
      [
        "[withhost]",
        "host = https://adb-111.example.invalid",
        "auth_type = databricks-cli",
        "[tokenprof]",
        "host = https://adb-222.example.invalid",
        `token = ${SECRET}`,
        "[nohost]",
        "auth_type = databricks-cli",
        "[hosttok]",
        `token = ${SECRET}`,
        "[empty]",
        "",
      ].join("\n"),
    );
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("auth profiles lists profiles with a host, and never a secret", async () => {
    const result = await readProfileSections(cli, config);
    expect(result).toEqual({
      sections: new Map([
        ["withhost", { host: "https://adb-111.example.invalid", auth_type: "databricks-cli" }],
        ["tokenprof", { host: "https://adb-222.example.invalid" }],
      ]),
    });
    expect(JSON.stringify([...("sections" in result ? result.sections : [])])).not.toContain(SECRET);
  });

  test("auth describe tells a hidden profile from a name the file doesn't have, and never shows a secret", async () => {
    expect(await describeHiddenProfile(cli, config, "nohost")).toEqual({ auth_type: "databricks-cli" });
    const hosttok = await describeHiddenProfile(cli, config, "hosttok");
    expect(hosttok).toEqual({ token: "set" });
    expect(JSON.stringify(hosttok)).not.toContain(SECRET);
    expect(await describeHiddenProfile(cli, config, "empty")).toBeUndefined();
    expect(await describeHiddenProfile(cli, config, "not-there")).toBeUndefined();
  });

  test("no file yet, or an empty one, is no profiles; a file the CLI refuses is a reason", async () => {
    expect(await readProfileSections(cli, path.join(dir, "missing"))).toEqual({ sections: new Map() });
    const empty = path.join(dir, "empty-file");
    await writeFile(empty, "");
    expect(await readProfileSections(cli, empty)).toEqual({ sections: new Map() });
    const broken = path.join(dir, "broken");
    await writeFile(broken, "[a]\nnot a key value line\n");
    expect(await readProfileSections(cli, broken)).toEqual({ reason: expect.stringContaining("can't read") });
  });
});
