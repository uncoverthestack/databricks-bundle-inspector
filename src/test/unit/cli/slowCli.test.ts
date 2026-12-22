import path from "node:path";
import { beforeEach, expect, jest, test } from "@jest/globals";
import * as runner from "../../../databricksCli/processRunner.js";
import { findDatabricksCli } from "../../../cli/check.js";

// #1075: a CLI passed on purpose that is only slow was called "not a working Databricks CLI".
beforeEach(() => {
  jest.restoreAllMocks();
});

test("--databricks-cli with a slow CLI says it is slow, and which file", async () => {
  jest.spyOn(runner, "runVersionCommand").mockRejectedValue(Object.assign(new Error("Command failed"), { killed: true, code: null }));
  const file = path.resolve("tools", "databricks");
  expect(await findDatabricksCli(file, process.cwd())).toEqual({
    ok: false,
    message: `Nothing has been checked yet. The Databricks CLI (${file}) took more than 15 seconds to start. Try again in a moment.`,
  });
});

test("--databricks-cli with a file that can't run still says so", async () => {
  jest.spyOn(runner, "runVersionCommand").mockRejectedValue(Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
  expect(await findDatabricksCli("tools/databricks", process.cwd())).toEqual({
    ok: false,
    message: "--databricks-cli tools/databricks is not a working Databricks CLI.",
  });
});
