import { realpath } from "node:fs/promises";
import * as vscode from "vscode";
import { repositoryRoot } from "../bundle/diff/gitVersions.js";

/** The part of VS Code's Git extension that is used here (`extensions/git/src/api/git.d.ts`). */
interface GitExtension {
  readonly enabled: boolean;
  getAPI(version: 1): {
    readonly git: { readonly path: string };
    readonly repositories: readonly { readonly rootUri: vscode.Uri }[];
    openRepository(root: vscode.Uri): Promise<unknown>;
  };
}

async function gitExtension(): Promise<GitExtension | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>("vscode.git");
  return extension?.isActive ? extension.exports : await extension?.activate();
}

/** The Git that VS Code runs: from its `git.path` setting, which no folder can set, or the one it found itself. */
export async function gitOfVsCode(): Promise<string | undefined> {
  try {
    const git = await gitExtension();
    return git?.enabled ? git.getAPI(1).git.path : undefined;
  } catch (error) {
    // It found none either.
    console.warn("[BundleInspector] asking VS Code for its Git failed:", error);
    return undefined;
  }
}

/**
 * Opens VS Code's own list of branches to check out, for the repository a folder is in (#1269). The
 * user picks there, and VS Code switches: it asks what to do when edits that aren't committed are in
 * the way. The inspector never switches a branch, so none is named here: with a name, that question
 * isn't asked.
 */
export async function switchBranch(folder: string): Promise<void> {
  const git = await gitExtension();
  if (!git?.enabled) return say("Git is turned off in VS Code.");
  const root = await repositoryRoot(folder);
  const api = git.getAPI(1);
  // By the folder itself: VS Code can have it under another name, through a link. The command gets the
  // name VS Code has. For one it doesn't know, it takes the only other repository there is.
  const opened = async () => {
    for (const { rootUri } of api.repositories) if (await isSameFolder(rootUri.fsPath, root)) return rootUri;
    return undefined;
  };
  const repository = (await opened()) ?? (await api.openRepository(vscode.Uri.file(root)).then(opened));
  if (!repository) return say("VS Code hasn't opened this Git repository.");
  await vscode.commands.executeCommand("git.checkout", repository);
}

const say = (why: string) => void vscode.window.showInformationMessage(`${why} Switch branches in a terminal, and this tab follows.`);

async function isSameFolder(one: string, other: string): Promise<boolean> {
  const [a, b] = await Promise.all([one, other].map((folder) => realpath(folder).catch(() => folder)));
  return process.platform === "win32" ? a!.toLowerCase() === b!.toLowerCase() : a === b;
}
