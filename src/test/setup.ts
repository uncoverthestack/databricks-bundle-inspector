import { jest, beforeEach, afterAll } from "@jest/globals";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useGitUserDirs } from "../bundle/syncRules.js";

beforeEach(() => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

// The Databricks CLI skips files in the global git ignore file (#747). Point git's user
// settings at an empty folder, so the machine's own `~/.config/git/ignore` or
// `core.excludesfile` can't change what a test expects.
const emptyHome = mkdtempSync(path.join(tmpdir(), "bdi-git-home-"));
useGitUserDirs({ home: emptyHome, xdgConfigHome: path.join(emptyHome, ".config") });
afterAll(() => {
  useGitUserDirs(undefined);
  rmSync(emptyHome, { recursive: true, force: true });
});
