import { describe, expect, jest, test } from "@jest/globals";
import type { CliLookupEnvironment } from "../../../databricksCli/cliCandidates.js";
import type { resolveDatabricksCli } from "../../../databricksCli/validateDatabricksCli.js";
import { CliInUse } from "../../../extension/cliInUse.js";

type Resolved = Awaited<ReturnType<typeof resolveDatabricksCli>>;
const found = (candidate: string): Resolved => ({ ok: true, candidate, versionOutput: "Databricks CLI v1.33.0" });
const missing: Resolved = { ok: false, problem: "not_installed" };

const MAC: CliLookupEnvironment = {
  platform: "darwin",
  pathValue: "/opt/homebrew/bin:/usr/bin",
  env: {},
  isFile: (file) => ["/opt/homebrew/bin/databricks", "/ext/bin/databricks"].includes(file),
  canRun: () => true,
  readRegistryPath: async () => undefined,
  extraCandidates: () => ["/ext/bin/databricks", "/gone/databricks"],
};

/** Lookups that end when the test says so, in the order the test picks. */
function heldLookups() {
  const waiting: Array<(result: Resolved) => void> = [];
  const failing: Array<(error: Error) => void> = [];
  const resolve = () => new Promise<Resolved>((done, fail) => {
    waiting.push(done);
    failing.push(fail);
  });
  return { resolve, waiting, failing };
}

function cliInUse(resolve: () => Promise<Resolved>, { setting, environment = MAC }: { setting?: string; environment?: CliLookupEnvironment } = {}) {
  const changed = jest.fn();
  return { cli: new CliInUse({ configuredPath: () => setting, changed, resolve, environment: () => environment }), changed };
}

describe("which CLI the sidebar shows (#652)", () => {
  test("a lookup that a newer one overtook is dropped, whichever ends first", async () => {
    const { resolve, waiting } = heldLookups();
    const { cli, changed } = cliInUse(resolve);
    const older = cli.lookUp();
    const newer = cli.lookUp();
    waiting[1]!(found("/opt/homebrew/bin/databricks"));
    await newer;
    waiting[0]!(missing);
    await older;
    expect(cli.current).toMatchObject({ ok: true, path: "/opt/homebrew/bin/databricks" });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("a check that says why the CLI can't be used beats a lookup already under way", async () => {
    const { resolve, waiting } = heldLookups();
    const { cli, changed } = cliInUse(resolve);
    const lookup = cli.lookUp();
    cli.cannotRun({ problem: "not_databricks_cli", versionOutput: "Version 0.18.0" });
    waiting[0]!(found("/opt/homebrew/bin/databricks"));
    await lookup;
    expect(cli.current).toEqual({ ok: false, issue: { problem: "not_databricks_cli", versionOutput: "Version 0.18.0" } });
    expect(changed).not.toHaveBeenCalled();
  });

  test("a lookup that throws leaves the CLI unknown, and the next one still works", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const { resolve, waiting, failing } = heldLookups();
    const { cli } = cliInUse(resolve);
    const failed = cli.lookUp();
    failing[0]!(new Error("no permission"));
    await failed;
    expect(cli.current).toBeUndefined();
    const next = cli.lookUp();
    waiting[1]!(missing);
    await next;
    expect(cli.current).toEqual({ ok: false, issue: { problem: "not_installed" } });
    warn.mockRestore();
  });

  test.each([
    ["found on PATH", "/opt/homebrew/bin/databricks", undefined, "/opt/homebrew/bin/databricks", "path"],
    ["run by name, so its file is looked up", "databricks", undefined, "/opt/homebrew/bin/databricks", "path"],
    ["shipped by the Databricks extension", "/ext/bin/databricks", undefined, "/ext/bin/databricks", "databricksExtension"],
    ["named by the cliPath setting", "/ext/bin/databricks", "/ext/bin/databricks", "/ext/bin/databricks", "setting"],
    ["a cliPath setting of just the name", "databricks", "databricks", "/opt/homebrew/bin/databricks", "setting"],
  ])("says where the CLI is from: %s", async (_name, candidate, setting, path, source) => {
    const { cli } = cliInUse(async () => found(candidate), setting === undefined ? {} : { setting });
    await cli.lookUp();
    expect(cli.current).toEqual({ ok: true, path, version: "Databricks CLI v1.33.0", source });
  });

  test("Windows compares paths without letter case, and calls a file from nowhere else its stored Path", async () => {
    const windows: CliLookupEnvironment = {
      ...MAC,
      platform: "win32",
      pathValue: "",
      isFile: (file) => file.toLowerCase() === "c:\\ext\\databricks.exe",
      extraCandidates: () => ["C:\\Ext\\databricks.exe"],
    };
    const shipped = cliInUse(async () => found("c:\\ext\\databricks.exe"), { environment: windows }).cli;
    await shipped.lookUp();
    expect(shipped.current).toMatchObject({ source: "databricksExtension" });
    const stored = cliInUse(async () => found("C:\\Tools\\databricks.exe"), { environment: windows }).cli;
    await stored.lookUp();
    expect(stored.current).toMatchObject({ source: "windowsPath" });
  });

  test("lists every place a CLI could come from, and only files that exist", async () => {
    const { cli } = cliInUse(async () => missing, { setting: "/my/databricks" });
    expect(await cli.candidates(true)).toEqual([
      { path: "/my/databricks", source: "setting" },
      { path: "/opt/homebrew/bin/databricks", source: "path" },
      { path: "/ext/bin/databricks", source: "databricksExtension" },
    ]);
  });
});
