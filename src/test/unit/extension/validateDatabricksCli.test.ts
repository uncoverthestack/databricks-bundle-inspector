import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockRunVersionCommand = jest.fn<
  (
    candidate: string,
  ) => Promise<{
    stdout: string;
    stderr: string;
  }>
>();

jest.mock("../../../databricksCli/processRunner.js", () => ({
  runVersionCommand: mockRunVersionCommand,
}));

import {
  databricksCliInstallUrl,
  databricksCliUpdateUrl,
  invalidateDatabricksCliCache,
  resolveCurrentDatabricksCli,
  resolveDatabricksCli,
} from "../../../databricksCli/validateDatabricksCli.js";
import type { CliLookupEnvironment } from "../../../databricksCli/cliCandidates.js";

/** A machine with the given files and stored Windows `Path` values, and nothing else. */
function machine(overrides: Partial<CliLookupEnvironment> & { files?: string[] } = {}): CliLookupEnvironment {
  const files = new Set(overrides.files ?? []);
  return {
    platform: "darwin",
    pathValue: "",
    env: {},
    isFile: (file) => files.has(file),
    canRun: (file) => files.has(file),
    readRegistryPath: async () => undefined,
    extraCandidates: () => [],
    ...overrides,
  };
}

const NEW_CLI = { stdout: "Databricks CLI v0.299.0", stderr: "" };
/** A machine whose PATH has one `databricks`, in /usr/local/bin. */
const ON_PATH = { pathValue: "/usr/local/bin", files: ["/usr/local/bin/databricks"] };
const PIP_CLI = { stdout: "Version 0.18.0", stderr: "" };

describe("resolveDatabricksCli", () => {
  beforeEach(() => {
    invalidateDatabricksCliCache();
    mockRunVersionCommand.mockReset();
  });

  test("caches successful resolution per configured path", async () => {
    mockRunVersionCommand.mockResolvedValue({
      stdout: "Databricks CLI v0.295.0",
      stderr: "",
    });

    await resolveDatabricksCli("/opt/databricks-a", machine());
    await resolveDatabricksCli("/opt/databricks-a", machine());

    expect(mockRunVersionCommand).toHaveBeenCalledTimes(1);
    expect(mockRunVersionCommand).toHaveBeenCalledWith("/opt/databricks-a");
  });

  test("uses a separate cache entry for each configured path", async () => {
    mockRunVersionCommand.mockResolvedValue({
      stdout: "Databricks CLI v0.295.0",
      stderr: "",
    });

    await resolveDatabricksCli("/opt/databricks-a", machine());
    await resolveDatabricksCli("/opt/databricks-b", machine());

    expect(mockRunVersionCommand).toHaveBeenCalledTimes(2);
    expect(mockRunVersionCommand).toHaveBeenNthCalledWith(1, "/opt/databricks-a");
    expect(mockRunVersionCommand).toHaveBeenNthCalledWith(2, "/opt/databricks-b");
  });

  test("does not permanently cache failed auto-detection", async () => {
    mockRunVersionCommand
      .mockRejectedValueOnce(new Error("not installed"))
      .mockResolvedValueOnce({
        stdout: "Databricks CLI v0.295.0",
        stderr: "",
      });

    await expect(resolveDatabricksCli(undefined, machine(ON_PATH))).resolves.toEqual({ ok: false, problem: "not_installed" });
    await expect(resolveDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({
      ok: true,
      candidate: "/usr/local/bin/databricks",
    });

    expect(mockRunVersionCommand).toHaveBeenCalledTimes(2);
  });

  test("reports a bad cliPath setting before the PATH", async () => {
    mockRunVersionCommand.mockRejectedValue(new Error("spawn ENOENT"));

    await expect(resolveDatabricksCli("/opt/wrong/databricks", machine())).resolves.toEqual({
      ok: false,
      problem: "configured_path_invalid",
      configuredPath: "/opt/wrong/databricks",
    });
  });

  test("still uses the PATH when the cliPath setting is bad", async () => {
    mockRunVersionCommand
      .mockRejectedValueOnce(new Error("spawn ENOENT"))
      .mockResolvedValueOnce({ stdout: "Databricks CLI v0.295.0", stderr: "" });

    await expect(resolveDatabricksCli("/opt/wrong/databricks", machine(ON_PATH))).resolves.toMatchObject({
      ok: true,
      candidate: "/usr/local/bin/databricks",
    });
  });

  test("reports a databricks command that is not the Databricks CLI", async () => {
    mockRunVersionCommand.mockResolvedValue({ stdout: "Version 0.18.0", stderr: "" });

    await expect(resolveDatabricksCli(undefined, machine(ON_PATH))).resolves.toEqual({
      ok: false,
      problem: "not_databricks_cli",
      versionOutput: "Version 0.18.0",
    });
  });
});

describe("resolveDatabricksCli, when databricks on the PATH does not work", () => {
  beforeEach(() => {
    invalidateDatabricksCliCache();
    mockRunVersionCommand.mockReset();
  });

  /** Answers `--version` per candidate; anything not listed is not found. */
  function versions(byCandidate: Record<string, { stdout: string; stderr: string }>) {
    mockRunVersionCommand.mockImplementation(async (candidate) => {
      const answer = byCandidate[candidate];
      if (!answer) throw new Error(`spawn ${candidate} ENOENT`);
      return answer;
    });
  }

  test("uses a later databricks on the PATH when the first is the legacy pip CLI", async () => {
    versions({ "/usr/local/bin/databricks": PIP_CLI, "/opt/homebrew/bin/databricks": NEW_CLI });
    const lookup = machine({
      pathValue: "/usr/local/bin:/opt/homebrew/bin",
      files: ["/usr/local/bin/databricks", "/opt/homebrew/bin/databricks"],
    });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({
      ok: true,
      candidate: "/opt/homebrew/bin/databricks",
    });
  });

  test("still reports the pip CLI when no other databricks works", async () => {
    versions({ "/usr/local/bin/databricks": PIP_CLI });
    const lookup = machine({ pathValue: "/usr/local/bin", files: ["/usr/local/bin/databricks"] });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toEqual({
      ok: false,
      problem: "not_databricks_cli",
      versionOutput: "Version 0.18.0",
    });
  });

  test("finds a WinGet install on the Path Windows stored, without a restart", async () => {
    const winget =
      "C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Databricks.DatabricksCLI_Microsoft.Winget.Source_8wekyb3d8bbwe";
    versions({ [`${winget}\\databricks.exe`]: NEW_CLI });
    const lookup = machine({
      platform: "win32",
      pathValue: "C:\\Windows\\System32",
      env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" },
      files: [`${winget}\\databricks.exe`],
      readRegistryPath: async (key) =>
        key === "HKCU\\Environment"
          ? `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    %LOCALAPPDATA%\\Microsoft\\WindowsApps;${winget.replace("C:\\Users\\me\\AppData\\Local", "%LocalAppData%")}\r\n\r\n`
          : undefined,
    });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({
      ok: true,
      candidate: `${winget}\\databricks.exe`,
    });
  });

  test("does not read the Windows registry on other systems", async () => {
    versions({});
    const readRegistryPath = jest.fn(async () => undefined);
    await resolveDatabricksCli(undefined, machine({ platform: "linux", readRegistryPath }));
    expect(readRegistryPath).not.toHaveBeenCalled();
  });

  test("goes on when the registry cannot be read", async () => {
    versions({ "/ext/bin/databricks.exe": NEW_CLI });
    const lookup = machine({
      platform: "win32",
      files: ["/ext/bin/databricks.exe"],
      readRegistryPath: async () => undefined,
      extraCandidates: () => ["/ext/bin/databricks.exe"],
    });
    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({ ok: true });
  });

  test("uses the CLI the Databricks extension ships", async () => {
    const shipped = "/Users/me/.vscode/extensions/databricks.databricks-2.10.0-darwin-arm64/bin/databricks";
    versions({ [shipped]: NEW_CLI });
    const lookup = machine({ files: [shipped], extraCandidates: () => [shipped] });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({
      ok: true,
      candidate: shipped,
    });
  });

  test("skips a shipped CLI whose file is not there", async () => {
    versions({});
    const lookup = machine({ extraCandidates: () => ["/gone/bin/databricks"] });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toEqual({ ok: false, problem: "not_installed" });
    expect(mockRunVersionCommand).not.toHaveBeenCalled();
  });

  test("skips an old shipped CLI that does not answer like the Databricks CLI", async () => {
    versions({ "/ext/bin/databricks": { stdout: "something else", stderr: "" } });
    const lookup = machine({ files: ["/ext/bin/databricks"], extraCandidates: () => ["/ext/bin/databricks"] });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({ ok: false });
  });

  test("still reports a bad cliPath setting first when nothing is found", async () => {
    versions({});
    await expect(
      resolveDatabricksCli("/opt/wrong/databricks", machine({ pathValue: "/a:/b", files: [] })),
    ).resolves.toEqual({ ok: false, problem: "configured_path_invalid", configuredPath: "/opt/wrong/databricks" });
  });

  test("does nothing extra when databricks on the PATH works", async () => {
    versions({ "C:\\tools\\databricks.exe": NEW_CLI });
    const readRegistryPath = jest.fn(async () => undefined);
    const extraCandidates = jest.fn(() => []);
    await resolveDatabricksCli(
      undefined,
      machine({ platform: "win32", pathValue: "C:\\tools", files: ["C:\\tools\\databricks.exe"], readRegistryPath, extraCandidates }),
    );

    expect(mockRunVersionCommand).toHaveBeenCalledTimes(1);
    expect(readRegistryPath).not.toHaveBeenCalled();
    expect(extraCandidates).not.toHaveBeenCalled();
  });

  test("a 200-entry PATH only runs the files that exist", async () => {
    versions({ "/dir150/databricks": NEW_CLI });
    const entries = Array.from({ length: 200 }, (_, i) => `/dir${i}`);
    const lookup = machine({ pathValue: entries.join(":"), files: ["/dir150/databricks"] });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({
      ok: true,
      candidate: "/dir150/databricks",
    });
    expect(mockRunVersionCommand).toHaveBeenCalledTimes(1);
  });
});

describe("resolveDatabricksCli runs the CLI by its full path, never by name (#459)", () => {
  beforeEach(() => {
    invalidateDatabricksCliCache();
    mockRunVersionCommand.mockReset();
    mockRunVersionCommand.mockResolvedValue(NEW_CLI);
  });

  const ranOnlyFullPaths = () =>
    expect(mockRunVersionCommand.mock.calls.map(([file]) => file).filter((file) => !file.startsWith("/"))).toEqual([]);

  test.each([
    ["an empty entry first", ":/usr/local/bin"],
    ["a . entry first", ".:/usr/local/bin"],
    ["a relative entry first", "bin:/usr/local/bin"],
    ["a ~ entry first, which only a shell expands", "~/bin:/usr/local/bin"],
  ])("with %s, the PATH folder's CLI", async (_label, pathValue) => {
    const lookup = machine({ pathValue, files: ["databricks", "bin/databricks", "~/bin/databricks", "/usr/local/bin/databricks"] });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({ ok: true, candidate: "/usr/local/bin/databricks" });
    ranOnlyFullPaths();
  });

  test("leaves out a PATH folder inside an open workspace folder, which came with the repo", async () => {
    const lookup = machine({
      pathValue: "/work/repo/.venv/bin:/usr/local/bin",
      files: ["/work/repo/.venv/bin/databricks", "/usr/local/bin/databricks"],
      workspaceFolders: () => ["/work/repo"],
    });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({ ok: true, candidate: "/usr/local/bin/databricks" });
    expect(mockRunVersionCommand).not.toHaveBeenCalledWith("/work/repo/.venv/bin/databricks");
  });

  test("is not installed when only the bundle folder or the repo has one", async () => {
    const lookup = machine({
      pathValue: ".:/work/repo/bin",
      files: ["databricks", "/work/repo/bin/databricks"],
      workspaceFolders: () => ["/work/repo"],
    });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toEqual({ ok: false, problem: "not_installed" });
    expect(mockRunVersionCommand).not.toHaveBeenCalled();
  });

  test("skips a file the OS would not run, as running it by name does", async () => {
    const lookup = machine({
      pathValue: "/a:/b",
      files: ["/a/databricks", "/b/databricks"],
      canRun: (file) => file === "/b/databricks",
    });

    await expect(resolveDatabricksCli(undefined, lookup)).resolves.toMatchObject({ ok: true, candidate: "/b/databricks" });
  });
});

describe("databricksCliInstallUrl", () => {
  test.each([
    ["darwin", "#homebrew-installation-for-macos"],
    ["win32", "#winget-installation-for-windows"],
    ["linux", "#curl-installation-for-linux-macos-and-windows"],
  ] as const)("opens the %s section", (platform, anchor) => {
    expect(databricksCliInstallUrl(platform)).toBe(
      `https://docs.databricks.com/aws/en/dev-tools/cli/install${anchor}`,
    );
  });

  test("falls back to the top of the page", () => {
    expect(databricksCliInstallUrl("freebsd")).toBe(
      "https://docs.databricks.com/aws/en/dev-tools/cli/install",
    );
  });
});

describe("databricksCliUpdateUrl", () => {
  test.each([
    ["darwin", "#homebrew-update-for-linux-or-macos"],
    ["win32", "#winget-update-for-windows"],
    ["linux", "#curl-update-for-linux-macos-and-windows"],
    ["freebsd", ""],
  ] as const)("opens the %s section", (platform, anchor) => {
    expect(databricksCliUpdateUrl(platform)).toBe(
      `https://docs.databricks.com/aws/en/dev-tools/cli/install${anchor}`,
    );
  });
});

describe("resolveCurrentDatabricksCli asks the cached CLI for its version at each check (#855)", () => {
  const version = (v: string) => ({ stdout: `Databricks CLI v${v}`, stderr: "" });
  beforeEach(() => {
    invalidateDatabricksCliCache();
    mockRunVersionCommand.mockReset();
  });

  test("an update in a terminal, same path, is seen at the next check and kept", async () => {
    mockRunVersionCommand.mockResolvedValueOnce(version("1.23.0")).mockResolvedValueOnce(version("1.30.0"));
    await expect(resolveCurrentDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({ versionOutput: "v1.23.0" });
    await expect(resolveCurrentDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({
      ok: true,
      candidate: "/usr/local/bin/databricks",
      versionOutput: "v1.30.0",
    });
    // Callers that read the cache, such as the "CLI is old" notice, see the new version too.
    await expect(resolveDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({ versionOutput: "v1.30.0" });
    expect(mockRunVersionCommand).toHaveBeenCalledTimes(2);
  });

  test("a downgrade is seen as well", async () => {
    mockRunVersionCommand.mockResolvedValueOnce(version("1.30.0")).mockResolvedValueOnce(version("1.23.0"));
    await resolveCurrentDatabricksCli("/opt/databricks", machine());
    await expect(resolveCurrentDatabricksCli("/opt/databricks", machine())).resolves.toMatchObject({ versionOutput: "v1.23.0" });
  });

  test("the same version: one --version call per check, same answer", async () => {
    mockRunVersionCommand.mockResolvedValue(version("1.30.0"));
    const first = await resolveCurrentDatabricksCli(undefined, machine(ON_PATH));
    const second = await resolveCurrentDatabricksCli(undefined, machine(ON_PATH));
    expect(second).toEqual(first);
    expect(mockRunVersionCommand).toHaveBeenCalledTimes(2);
  });

  test("the first lookup isn't asked twice", async () => {
    mockRunVersionCommand.mockResolvedValue(version("1.30.0"));
    await resolveCurrentDatabricksCli(undefined, machine(ON_PATH));
    expect(mockRunVersionCommand).toHaveBeenCalledTimes(1);
  });

  test("a lookup still running that fails gives that failure", async () => {
    mockRunVersionCommand.mockRejectedValueOnce(new Error("ENOENT"));
    const running = resolveDatabricksCli("/opt/missing/databricks", machine());
    await expect(resolveCurrentDatabricksCli("/opt/missing/databricks", machine())).resolves.toMatchObject({ ok: false });
    await running;
    expect(mockRunVersionCommand).toHaveBeenCalledTimes(1);
  });

  test("a cache cleared while the version is asked (a settings change) is looked up again", async () => {
    mockRunVersionCommand.mockResolvedValueOnce(version("1.29.0"));
    await resolveCurrentDatabricksCli(undefined, machine(ON_PATH));
    mockRunVersionCommand.mockImplementationOnce(async () => {
      invalidateDatabricksCliCache();
      return version("1.29.0");
    });
    mockRunVersionCommand.mockResolvedValueOnce(version("1.30.0"));
    await expect(resolveCurrentDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({ versionOutput: "v1.30.0" });
    expect(mockRunVersionCommand).toHaveBeenCalledTimes(3);
  });

  test("a CLI that no longer answers is looked up again", async () => {
    mockRunVersionCommand
      .mockResolvedValueOnce(version("1.30.0"))
      .mockRejectedValueOnce(new Error("ENOENT"))
      .mockRejectedValueOnce(new Error("ENOENT"));
    await resolveCurrentDatabricksCli(undefined, machine(ON_PATH));
    await expect(resolveCurrentDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({ ok: false });
  });

  test("a CLI that no longer answers, with another one now found, uses the other one", async () => {
    mockRunVersionCommand
      .mockResolvedValueOnce(version("1.29.0"))
      .mockRejectedValueOnce(new Error("ENOENT"))
      .mockResolvedValueOnce(version("1.30.0"));
    await resolveCurrentDatabricksCli(undefined, machine(ON_PATH));
    const moved = machine({ pathValue: "/opt/homebrew/bin", files: ["/opt/homebrew/bin/databricks"] });
    await expect(resolveCurrentDatabricksCli(undefined, moved)).resolves.toMatchObject({
      ok: true,
      candidate: "/opt/homebrew/bin/databricks",
      versionOutput: "v1.30.0",
    });
  });
});

describe("a CLI that is there but slow is not called missing (#1075)", () => {
  /** What `execFile` rejects with when its timeout stops the program. */
  const stopped = () => Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM", code: null });
  const TWO = { pathValue: "/a:/b", files: ["/a/databricks", "/b/databricks"] };
  beforeEach(() => {
    invalidateDatabricksCliCache();
    mockRunVersionCommand.mockReset();
  });

  function answers(byFile: Record<string, "slow" | { stdout: string; stderr: string }>) {
    mockRunVersionCommand.mockImplementation(async (file) => {
      const answer = byFile[file];
      if (answer === "slow") throw stopped();
      if (!answer) throw new Error(`spawn ${file} ENOENT`);
      return answer;
    });
  }

  test("the only one on the PATH", async () => {
    answers({ "/usr/local/bin/databricks": "slow" });
    await expect(resolveDatabricksCli(undefined, machine(ON_PATH))).resolves.toEqual({
      ok: false,
      problem: "no_answer",
      slowPath: "/usr/local/bin/databricks",
    });
  });

  test("the one the cliPath setting names", async () => {
    answers({ "/opt/databricks": "slow" });
    await expect(resolveDatabricksCli("/opt/databricks", machine())).resolves.toEqual({
      ok: false,
      problem: "no_answer",
      slowPath: "/opt/databricks",
    });
  });

  test("a later one, after the legacy pip CLI", async () => {
    answers({ "/a/databricks": PIP_CLI, "/b/databricks": "slow" });
    await expect(resolveDatabricksCli(undefined, machine(TWO))).resolves.toMatchObject({ problem: "no_answer", slowPath: "/b/databricks" });
  });

  test("another one that works is still used", async () => {
    answers({ "/a/databricks": "slow", "/b/databricks": NEW_CLI });
    await expect(resolveDatabricksCli(undefined, machine(TWO))).resolves.toMatchObject({ ok: true, candidate: "/b/databricks" });
  });

  test("the next check asks again, so a slow start doesn't stick", async () => {
    answers({ "/usr/local/bin/databricks": "slow" });
    await resolveDatabricksCli(undefined, machine(ON_PATH));
    answers({ "/usr/local/bin/databricks": NEW_CLI });
    await expect(resolveDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({ ok: true });
  });

  test("one that worked before is still used, with the version it gave, and asked again next time", async () => {
    answers({ "/usr/local/bin/databricks": NEW_CLI });
    await resolveCurrentDatabricksCli(undefined, machine(ON_PATH));
    answers({ "/usr/local/bin/databricks": "slow" });
    await expect(resolveCurrentDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({ ok: true, versionOutput: "v0.299.0" });
    answers({ "/usr/local/bin/databricks": { stdout: "Databricks CLI v1.32.0", stderr: "" } });
    await expect(resolveCurrentDatabricksCli(undefined, machine(ON_PATH))).resolves.toMatchObject({ ok: true, versionOutput: "v1.32.0" });
  });

  test("a program stopped for printing too much is not a slow one", async () => {
    mockRunVersionCommand.mockRejectedValue(
      Object.assign(new RangeError("stdout maxBuffer length exceeded"), { killed: true, code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }),
    );
    await expect(resolveDatabricksCli(undefined, machine(ON_PATH))).resolves.toEqual({ ok: false, problem: "not_installed" });
  });
});
