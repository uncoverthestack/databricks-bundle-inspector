import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@jest/globals";
import { runVersionCommand, VERSION_TIMEOUT_MS } from "../../../databricksCli/processRunner.js";

// The lookup tells a slow CLI from a missing one by what Node reports here (#1075).
// Windows can't start this script; Node sets `killed` itself, the same way on every OS.
(process.platform === "win32" ? test.skip : test)("a program stopped by the timeout is reported as killed", async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "slow-cli-"));
  try {
    const file = path.join(folder, "databricks");
    writeFileSync(file, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(file, 0o755);
    await expect(runVersionCommand(file, 200)).rejects.toMatchObject({ killed: true });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a missing program is not reported as killed", async () => {
  const missing: unknown = await runVersionCommand("/no/such/databricks").catch((error: unknown) => error);
  expect(missing).toMatchObject({ code: "ENOENT" });
  expect((missing as { killed?: unknown }).killed).not.toBe(true);
});

test("a CLI that needs 8 seconds is waited for", () => {
  expect(VERSION_TIMEOUT_MS).toBeGreaterThan(8_000);
});
