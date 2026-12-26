import { afterAll, beforeAll, beforeEach, expect, jest, test } from "@jest/globals";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** What VS Code was asked, and what its Git extension answers. */
const mockAsked: unknown[][] = [];
let mockGit: { isActive: boolean; exports: unknown; activate(): Promise<unknown> } | undefined;
jest.mock(
  "vscode",
  () => ({
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    extensions: { getExtension: (id: string) => (id === "vscode.git" ? mockGit : undefined) },
    commands: { executeCommand: (...args: unknown[]) => (mockAsked.push(args), Promise.resolve()) },
    window: { showInformationMessage: (text: string) => (mockAsked.push(["says", text]), Promise.resolve()) },
  }),
  { virtual: true },
);

import { switchBranch } from "../../../extension/switchBranch.js";
import { GitRepository, useEmptyGitSettings } from "../../gitRepository.js";

/** The way to VS Code's own list of branches (#1269). In the real VS Code it is in the `bundleChanges` e2e suite. */

const environmentBefore = { ...process.env };
let folder: string;
let shop: string;
beforeAll(async () => {
  folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "dbi-switch-")));
  await writeFile(path.join(folder, "empty"), "");
  useEmptyGitSettings(path.join(folder, "empty"));
  const { root } = await GitRepository.create(path.join(folder, "repo"), { "bundles/shop/databricks.yml": "bundle: { name: shop }\n" });
  shop = path.join(root, "bundles", "shop");
});
afterAll(async () => {
  process.env = environmentBefore;
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  mockAsked.length = 0;
});

/** VS Code with these repositories open, and those it opens when asked. */
function vscodeHas(open: string[], opens: string[] = [], { enabled = true, isActive = true } = {}) {
  const repositories = open.map((fsPath) => ({ rootUri: { fsPath } }));
  const git = {
    enabled,
    getAPI: () => {
      if (!enabled) throw new Error("Git model not found");
      return { repositories, openRepository: () => Promise.resolve(void repositories.push(...opens.map((fsPath) => ({ rootUri: { fsPath } })))) };
    },
  };
  mockGit = { isActive, exports: isActive ? git : undefined, activate: () => Promise.resolve(git) };
}
const repo = () => path.join(folder, "repo");

test("opens the list for the repository the bundle is in, and never names a branch", async () => {
  vscodeHas([folder, repo()]);
  await switchBranch(shop);
  expect(mockAsked).toEqual([["git.checkout", { fsPath: repo() }]]);
});

test("also when VS Code hasn't started Git yet, or doesn't have that repository open", async () => {
  vscodeHas([], [repo()], { isActive: false });
  await switchBranch(shop);
  expect(mockAsked).toEqual([["git.checkout", { fsPath: repo() }]]);
});

test("never for another repository, such as the only one open or the one around it", async () => {
  vscodeHas([folder], [folder]);
  await switchBranch(shop);
  expect(mockAsked).toEqual([["says", "VS Code hasn't opened this Git repository. Switch branches in a terminal, and this tab follows."]]);
});

test("without Git in VS Code it says so", async () => {
  const off = [["says", "Git is turned off in VS Code. Switch branches in a terminal, and this tab follows."]];
  vscodeHas([repo()], [], { enabled: false });
  await switchBranch(shop);
  expect(mockAsked.splice(0)).toEqual(off);
  mockGit = undefined;
  await switchBranch(shop);
  expect(mockAsked).toEqual(off);
});

// Windows only makes links for an administrator.
(process.platform === "win32" ? test.skip : test)("a repository opened through a link is the same one, and the command gets the name VS Code has for it", async () => {
  await mkdir(path.join(folder, "links"));
  const link = path.join(folder, "links", "repo");
  await symlink(repo(), link);
  vscodeHas([link]);
  await switchBranch(path.join(link, "bundles", "shop"));
  await switchBranch(shop);
  expect(mockAsked).toEqual([["git.checkout", { fsPath: link }], ["git.checkout", { fsPath: link }]]);
});
