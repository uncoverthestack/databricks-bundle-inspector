import path from "node:path";
import * as vscode from "vscode";
import { isOpenFilePathAllowed } from "./paths.js";

/** Shows a file at a line, both counted from 1. */
export function showFile(uri: vscode.Uri, line: number | undefined, column: number | undefined, label?: string): void {
  if (uri.path.endsWith(".ipynb")) {
    // The notebook editor can't be sent to a line.
    void vscode.commands.executeCommand("vscode.open", uri, undefined, label);
    return;
  }
  const at = new vscode.Position(Math.max(0, (line ?? 1) - 1), Math.max(0, (column ?? 1) - 1));
  const selection = new vscode.Range(at, at);
  if (label === undefined) void vscode.window.showTextDocument(uri, { selection });
  else void vscode.commands.executeCommand("vscode.open", uri, { selection }, label);
}

/** Opens a file a panel asks for, when it is one the panel may open. Returns its path then. */
export function openFileFromPanel(request: { path: string; line: number | undefined; column: number | undefined }, bundleRoot: string | undefined): string | undefined {
  if (!isOpenFilePathAllowed(request.path, bundleRoot, vscode.workspace.workspaceFolders)) {
    console.warn(`[BundleInspector] blocked webview file open outside workspace: ${request.path}`);
    return undefined;
  }
  const file = path.resolve(request.path);
  showFile(vscode.Uri.file(file), request.line, request.column);
  return file;
}
