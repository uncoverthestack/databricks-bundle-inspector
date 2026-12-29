import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli } from "../../../cli/main.js";

describe.each(["check", "changes"])("%s --output, before it starts (#1289)", (command) => {
  let cwd: string;
  beforeEach(() => { cwd = mkdtempSync(path.join(os.tmpdir(), "dbi-cli-output-")); });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  async function saving(file: string) {
    let stderr = "";
    let stdout = "";
    const code = await runCli([command, "--output", file], { cwd, env: {}, isTty: false, stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; } });
    return { code, stdout, stderr };
  }

  test("a folder that doesn't exist is named, and isn't created", async () => {
    expect(await saving("reports/r.md")).toEqual({ code: 2, stdout: "", stderr: "Can't write the report to reports/r.md: there is no folder reports. Create it first.\n" });
    expect(readdirSync(cwd)).toEqual([]);
  });

  test("a folder instead of a file says to add a file name", async () => {
    mkdirSync(path.join(cwd, "reports"));
    expect(await saving("reports")).toEqual({ code: 2, stdout: "", stderr: "--output reports is a folder. Add a file name to it.\n" });
  });

  test("a new file in a folder that exists gets as far as looking for a bundle", async () => {
    expect((await saving("r.md")).stderr).not.toContain("r.md");
    writeFileSync(path.join(cwd, "old.md"), "last week's");
    expect((await saving("old.md")).stderr).not.toContain("old.md");
  });

  // Windows has no such permissions, and an administrator may write anywhere.
  const hasPermissions = process.platform !== "win32" && process.getuid?.() !== 0;
  (hasPermissions ? test : test.skip)("a file or a folder that can't be written to is said before anything else (#1356)", async () => {
    writeFileSync(path.join(cwd, "locked.md"), "keep");
    chmodSync(path.join(cwd, "locked.md"), 0o444);
    expect(await saving("locked.md")).toEqual({ code: 2, stdout: "", stderr: "Can't write the report to locked.md: you don't have permission to change that file.\n" });
    mkdirSync(path.join(cwd, "locked"));
    chmodSync(path.join(cwd, "locked"), 0o555);
    try {
      expect(await saving("locked/r.md")).toEqual({ code: 2, stdout: "", stderr: "Can't write the report to locked/r.md: you don't have permission to add a file to locked.\n" });
    } finally {
      chmodSync(path.join(cwd, "locked"), 0o755);
    }
  });
});
