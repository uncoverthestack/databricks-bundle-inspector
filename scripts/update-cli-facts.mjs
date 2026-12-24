#!/usr/bin/env node
// Writes docs/databricks-cli-facts.txt again, from the `databricks` CLI on your PATH.
// It needs no sign-in: the CLI talks to a pretend workspace on this computer.
import { spawnSync } from "node:child_process";

const { status } = spawnSync(process.execPath, ["node_modules/jest/bin/jest.js", "--config", "jest.cli-facts.config.cjs"], {
  env: { ...process.env, UPDATE_CLI_FACTS: "1" },
  stdio: "inherit",
});
process.exit(status ?? 1);
