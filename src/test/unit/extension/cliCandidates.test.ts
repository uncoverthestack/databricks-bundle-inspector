import { describe, expect, test } from "@jest/globals";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  cliFilesOnPath,
  expandWindowsVariables,
  fileRunByName,
  moreCliCandidates,
  parseRegQueryPath,
  pathEntries,
  programAt,
  programOnPath,
  projectFolders,
  storedWindowsPath,
  WINDOWS_PATH_KEYS,
  type CliLookupEnvironment,
} from "../../../databricksCli/cliCandidates.js";

function machine(overrides: Partial<CliLookupEnvironment> & { files?: string[] } = {}): CliLookupEnvironment {
  const files = new Set(overrides.files ?? []);
  return {
    platform: "win32",
    pathValue: "",
    env: {},
    isFile: (file) => files.has(file),
    readRegistryPath: async () => undefined,
    extraCandidates: () => [],
    ...overrides,
  };
}

describe("pathEntries", () => {
  test("skips empty entries, a trailing separator and repeats", () => {
    expect(pathEntries("C:\\a;;C:\\b;C:\\a;", "win32")).toEqual(["C:\\a", "C:\\b"]);
  });

  test("treats Windows entries that differ only in letter case as one", () => {
    expect(pathEntries("C:\\Tools;c:\\tools", "win32")).toEqual(["C:\\Tools"]);
  });

  test("keeps macOS and Linux entries that differ in letter case apart", () => {
    expect(pathEntries("/opt/Tools:/opt/tools", "linux")).toEqual(["/opt/Tools", "/opt/tools"]);
  });

  test("removes quotes and spaces around an entry, keeping spaces and brackets inside", () => {
    expect(pathEntries(' "C:\\Program Files (x86)\\Tool" ;C:\\b', "win32")).toEqual([
      "C:\\Program Files (x86)\\Tool",
      "C:\\b",
    ]);
  });

  test("handles a missing PATH", () => {
    expect(pathEntries(undefined, "linux")).toEqual([]);
  });

  test("splits on : outside Windows, so C: is not split there", () => {
    expect(pathEntries("C:\\a;C:\\b", "win32")).toEqual(["C:\\a", "C:\\b"]);
    expect(pathEntries("/a:/b", "darwin")).toEqual(["/a", "/b"]);
  });
});

describe("pathEntries keeps only full paths outside the workspace (#459)", () => {
  test("drops empty, . and other relative entries, which mean the folder the CLI runs in", () => {
    expect(pathEntries(":/a:.:./b:b:~/c:/d:", "darwin")).toEqual(["/a", "/d"]);
    expect(pathEntries(";C:\\a;.;.\\b;b;C:b;\\c;C:/d", "win32")).toEqual(["C:\\a", "C:/d"]);
  });

  test("keeps a Windows network share", () => {
    expect(pathEntries("\\\\server\\share\\bin", "win32")).toEqual(["\\\\server\\share\\bin"]);
  });

  test("drops folders inside a workspace folder, and the folder itself", () => {
    expect(pathEntries("/work/repo:/work/repo/bin:/work/repo-other/bin:/work:/usr/bin", "linux", ["/work/repo"])).toEqual([
      "/work/repo-other/bin",
      "/work",
      "/usr/bin",
    ]);
  });

  test("ignores letter case for that on Windows only", () => {
    expect(pathEntries("C:\\Work\\Repo\\bin;C:\\tools", "win32", ["c:\\work\\repo"])).toEqual(["C:\\tools"]);
    expect(pathEntries("/Work/Repo/bin:/tools", "linux", ["/work/repo"])).toEqual(["/Work/Repo/bin", "/tools"]);
  });

  test("a folder named like ..x inside the workspace is still inside it", () => {
    expect(pathEntries("/work/repo/..bin:/tools", "linux", ["/work/repo"])).toEqual(["/tools"]);
  });
});

describe("cliFilesOnPath", () => {
  test("lists only folders that hold the CLI file, in PATH order", () => {
    const files = new Set(["/b/databricks", "/c/databricks"]);
    expect(cliFilesOnPath("/a:/b:/c", "linux", (f) => files.has(f))).toEqual(["/b/databricks", "/c/databricks"]);
  });

  test("looks for databricks.exe on Windows, never .cmd or .bat", () => {
    const seen: string[] = [];
    cliFilesOnPath("C:\\a", "win32", (f) => (seen.push(f), false));
    expect(seen).toEqual(["C:\\a\\databricks.exe"]);
  });
});

describe("parseRegQueryPath", () => {
  // Shapes checked with `reg query` on a real Windows machine.
  test("reads the system Path (REG_EXPAND_SZ)", () => {
    const output =
      "\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\r\n" +
      "    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;%SYSTEMROOT%\\System32\\Wbem;C:\\ProgramData\\chocolatey\\bin\r\n\r\n";
    expect(parseRegQueryPath(output)).toBe(
      "%SystemRoot%\\system32;%SYSTEMROOT%\\System32\\Wbem;C:\\ProgramData\\chocolatey\\bin",
    );
  });

  test("reads the user Path (REG_SZ)", () => {
    expect(parseRegQueryPath("\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\a;C:\\b;\r\n")).toBe(
      "C:\\a;C:\\b;",
    );
  });

  test("ignores other values and errors", () => {
    expect(parseRegQueryPath("    PATHEXT    REG_SZ    .COM;.EXE")).toBeUndefined();
    expect(parseRegQueryPath("ERROR: The system was unable to find the specified registry key or value.")).toBeUndefined();
    expect(parseRegQueryPath("")).toBeUndefined();
  });

  test("keeps spaces inside the value", () => {
    expect(parseRegQueryPath("    Path    REG_SZ    C:\\Program Files\\x;C:\\b")).toBe("C:\\Program Files\\x;C:\\b");
  });
});

describe("expandWindowsVariables", () => {
  test("fills in variables ignoring letter case", () => {
    expect(
      expandWindowsVariables("%SystemRoot%\\a;%SYSTEMROOT%\\b;%localappdata%\\c", {
        SystemRoot: "C:\\Windows",
        LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      }),
    ).toBe("C:\\Windows\\a;C:\\Windows\\b;C:\\Users\\me\\AppData\\Local\\c");
  });

  test("leaves unknown variables and lone percent signs as they are", () => {
    expect(expandWindowsVariables("%NOPE%\\a;C:\\100%;C:\\b", {})).toBe("%NOPE%\\a;C:\\100%;C:\\b");
  });

  test("does not join two entries through a percent sign in each", () => {
    expect(expandWindowsVariables("C:\\50%;%X%", { X: "C:\\x" })).toBe("C:\\50%;C:\\x");
  });
});

describe("storedWindowsPath", () => {
  test("reads the system Path, then the user Path", async () => {
    const read: string[] = [];
    const path = await storedWindowsPath(
      machine({
        env: { SystemRoot: "C:\\Windows" },
        readRegistryPath: async (key) => {
          read.push(key);
          return key === WINDOWS_PATH_KEYS[0]
            ? "    Path    REG_EXPAND_SZ    %SystemRoot%\\system32"
            : "    Path    REG_SZ    C:\\user";
        },
      }),
    );
    expect(read).toEqual(WINDOWS_PATH_KEYS);
    expect(path).toBe("C:\\Windows\\system32;C:\\user");
  });

  test("uses what it could read when one key fails", async () => {
    const path = await storedWindowsPath(
      machine({ readRegistryPath: async (key) => (key === "HKCU\\Environment" ? "    Path    REG_SZ    C:\\user" : undefined) }),
    );
    expect(path).toBe("C:\\user");
  });
});

describe("moreCliCandidates", () => {
  test("PATH first, then the stored Path, then other extensions, each once", async () => {
    const lookup = machine({
      pathValue: "C:\\a;C:\\shared",
      files: ["C:\\a\\databricks.exe", "C:\\shared\\databricks.exe", "C:\\stored\\databricks.exe", "C:\\ext\\databricks.exe"],
      readRegistryPath: async (key) => (key === "HKCU\\Environment" ? "    Path    REG_SZ    C:\\SHARED;C:\\stored" : undefined),
      extraCandidates: () => ["C:\\ext\\databricks.exe", "C:\\missing\\databricks.exe"],
    });
    expect(await moreCliCandidates(lookup)).toEqual([
      "C:\\a\\databricks.exe",
      "C:\\shared\\databricks.exe",
      "C:\\stored\\databricks.exe",
      "C:\\ext\\databricks.exe",
    ]);
  });

  test("skips stored entries that are files rather than folders", async () => {
    const lookup = machine({
      files: ["C:\\tool.exe"],
      readRegistryPath: async () => "    Path    REG_SZ    C:\\tool.exe",
    });
    expect(await moreCliCandidates(lookup)).toEqual([]);
  });
});

describe("fileRunByName", () => {
  test("skips a file the OS can't run, as running by name does", () => {
    const files = ["/first/databricks", "/second/databricks"];
    expect(fileRunByName(files, "darwin", (file) => file === "/second/databricks")).toBe("/second/databricks");
    expect(fileRunByName(files, "linux", () => true)).toBe("/first/databricks");
    expect(fileRunByName(files, "linux", () => false)).toBeUndefined();
  });

  test("on Windows, the first file runs: there is no execute permission", () => {
    expect(fileRunByName(["C:\\a\\databricks.exe", "C:\\b\\databricks.exe"], "win32", () => false)).toBe(
      "C:\\a\\databricks.exe",
    );
  });

  // Windows has no execute permission: Node's X_OK check there only asks whether the file exists.
  (process.platform === "win32" ? test.skip : test)("reads the real execute permission by default", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bundle-inspector-run-"));
    try {
      const plain = path.join(dir, "plain");
      const runnable = path.join(dir, "runnable");
      writeFileSync(plain, "");
      writeFileSync(runnable, "", { mode: 0o755 });
      chmodSync(plain, 0o644);
      expect(fileRunByName([plain, runnable], "linux")).toBe(runnable);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("PATH folders that come with a project are never searched", () => {
  test("node_modules/.bin folders, here and in any parent, are left out", () => {
    // npm exec and npx put <folder>/node_modules/.bin for the current folder and every parent on PATH.
    expect(
      pathEntries("/repo/sub/node_modules/.bin:/repo/node_modules/.bin:/usr/local/bin", "linux"),
    ).toEqual(["/usr/local/bin"]);
    expect(pathEntries("C:\\repo\\NODE_MODULES\\.bin;C:\\tools", "win32")).toEqual(["C:\\tools"]);
  });

  test("a folder only named like node_modules is kept", () => {
    expect(pathEntries("/opt/node_modules_tools/bin", "linux")).toEqual(["/opt/node_modules_tools/bin"]);
  });
});

describe("programOnPath", () => {
  const files = ["C:\\work\\tools\\git.exe", "C:\\Users\\me\\scoop\\shims\\git.exe", "C:\\Program Files\\Git\\cmd\\git.exe"];
  const pathValue = files.map((file) => path.win32.dirname(file)).join(";");
  const git = (overrides: Parameters<typeof machine>[0]) => programOnPath("git", "C:\\Users\\me", machine({ files, pathValue, ...overrides }));

  test("the first one, never one in an open folder", () => {
    expect(git({})).toBe(files[0]);
    expect(git({ workspaceFolders: () => ["c:\\Work"] })).toBe(files[1]);
    expect(git({ workspaceFolders: () => ["C:\\work", "C:\\Users\\me\\scoop"] })).toBe(files[2]);
  });

  test("with the whole home folder open, one installed there counts", () => {
    expect(git({ workspaceFolders: () => ["C:\\work", "C:\\Users\\me"] })).toBe(files[1]);
    expect(git({ workspaceFolders: () => ["C:\\"] })).toBe(files[0]);
  });

  test("none when there is only a script, or one where the program would run", () => {
    expect(git({ files: ["C:\\work\\tools\\git.cmd", "C:\\work\\tools\\git"] })).toBeUndefined();
    expect(git({ pathValue: ".;;tools", files: ["git.exe", ".\\git.exe", "tools\\git.exe"] })).toBeUndefined();
    expect(git({ pathValue: undefined })).toBeUndefined();
  });

  test("on macOS and Linux, one that can't be run is passed over", () => {
    const lookup = machine({ platform: "linux", pathValue: "/a:/usr/bin", files: ["/a/git", "/usr/bin/git"], canRun: (file) => file !== "/a/git" });
    expect(programOnPath("git", "/home/me", lookup)).toBe("/usr/bin/git");
  });
});

describe("programAt: a program found some other way than on PATH", () => {
  const file = "D:\\Tools\\Git\\cmd\\git.exe";
  const at = (given: string | undefined, overrides: Parameters<typeof machine>[0] = {}) =>
    programAt(given, "C:\\Users\\me", machine({ files: given ? [given] : [], pathValue: undefined, ...overrides }));

  test("used by its full path", () => {
    expect(at(file)).toBe(file);
    expect(at(undefined)).toBeUndefined();
    expect(at(file, { files: [] })).toBeUndefined();
  });

  test("by the rules for PATH: no bare name, nothing from an open folder or a node_modules, no script", () => {
    expect(at("git.exe")).toBeUndefined();
    expect(at("\\Git\\git.exe")).toBeUndefined();
    expect(at(file, { workspaceFolders: () => ["d:\\tools"] })).toBeUndefined();
    expect(at("D:\\app\\node_modules\\.bin\\git.exe")).toBeUndefined();
    expect(at("D:\\Tools\\git.cmd")).toBeUndefined();
  });

  test("on macOS and Linux, only one that can be run", () => {
    const linux = { platform: "linux" as const, files: ["/opt/git/bin/git"] };
    expect(at("/opt/git/bin/git", { ...linux, canRun: () => true })).toBe("/opt/git/bin/git");
    expect(at("/opt/git/bin/git", { ...linux, canRun: () => false })).toBeUndefined();
    expect(at("git", { ...linux, files: ["git"], canRun: () => true })).toBeUndefined();
  });
});

describe("projectFolders", () => {
  test("skips the folder the tool is run from", () => {
    expect(projectFolders("/home/ana/repo", "/home/ana", "linux")).toEqual(["/home/ana/repo"]);
    expect(projectFolders("/builds/repo", "/home/ana", "linux")).toEqual(["/builds/repo"]);
    expect(projectFolders("C:\\Users\\ana\\repo", "C:\\Users\\ana", "win32")).toEqual(["C:\\Users\\ana\\repo"]);
  });

  test("skips nothing when run from the home folder or above it", () => {
    for (const cwd of ["/home/ana", "/home/ana/", "/home", "/"]) {
      expect(projectFolders(cwd, "/home/ana", "linux")).toEqual([]);
    }
    for (const cwd of ["C:\\Users\\Ana", "C:\\Users", "C:\\"]) {
      expect(projectFolders(cwd, "C:\\Users\\ana", "win32")).toEqual([]);
    }
  });
});
