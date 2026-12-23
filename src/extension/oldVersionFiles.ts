import path from "node:path";
import * as vscode from "vscode";
import { oldFile } from "../bundle/diff/gitVersions.js";

export const OLD_VERSION_SCHEME = "dbi-old-version";

/** Where VS Code reads a file as a commit has it. The path is the one on disk, so the tab has its name and language. */
export function oldVersionUri(bundleRoot: string, commit: string, file: string): vscode.Uri {
  return vscode.Uri.file(path.join(bundleRoot, ...file.split("/"))).with({ scheme: OLD_VERSION_SCHEME, query: JSON.stringify({ bundleRoot, commit, file }) });
}

/**
 * The files of the old version, read from Git and never written (#1145). Files rather than texts:
 * VS Code then compares notebooks cell by cell, and says so when a file isn't text.
 */
export class OldVersionFiles implements vscode.FileSystemProvider {
  // A commit's files never change.
  readonly onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>().event;

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const { length } = await this.readFile(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: length };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const { bundleRoot, commit, file } = JSON.parse(uri.query) as { bundleRoot: string; commit: string; file: string };
    const content = await oldFile(bundleRoot, commit, file);
    if (!content) throw vscode.FileSystemError.FileNotFound(uri);
    return content;
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }
  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  createDirectory(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  writeFile(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  delete(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  rename(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
}
