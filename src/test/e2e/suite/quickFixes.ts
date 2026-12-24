import assert from "node:assert/strict";
import * as vscode from "vscode";

/**
 * The quick fixes at a place, once the one with this title is among them.
 *
 * VS Code drops an extension's answer when any extension registers a fix provider, for any
 * language, while it is asking. Its own extensions do that in a session's first seconds, so
 * asking once can miss a fix that is there (#1024). The light bulb asks again by itself.
 */
export async function quickFixesWith(title: string, uri: vscode.Uri, range: vscode.Range): Promise<vscode.CodeAction[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider", uri, range, vscode.CodeActionKind.QuickFix.value,
    );
    if (actions.some((action) => action.title === title)) return actions;
    if (Date.now() > deadline) {
      assert.fail(`the quick fix '${title}' should be offered, got: ${actions.map((action) => action.title).join(", ") || "none"}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
