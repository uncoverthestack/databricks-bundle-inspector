import assert from "node:assert/strict";
import path from "node:path";
import * as vscode from "vscode";
import { connectBrowser, type Browser } from "./browser.js";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

/** The bundle-wide finding's message, as the job's Issues list shows it. */
const BUNDLE_WIDE_MESSAGE = "The bundle has no name";

/**
 * A bundle-wide finding in a job's Issues list shows its message once (#953). The fixture has
 * no bundle name, so the missing-name finding applies to the whole bundle, and the job has a
 * missing notebook so Issues is available.
 */
export function jobIssuesSuite() {
  describe("a job's Issues list with a bundle-wide finding", function () {
    this.timeout(120_000);

    it("shows the bundle-wide message once, not as its own subtitle (#953)", async function () {
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:job-issues");
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      const config = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, "databricks.yml")));
      await vscode.window.showTextDocument(config);
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
      await vscode.commands.executeCommand("databricksBundleInspector.openBundleIssues");

      const browser: Browser = await connectBrowser(process.env.E2E_CDP_PORT!);
      let graph: { sessionId: string; contextId: number } | undefined;
      const select = `document.querySelector('header select:not([aria-label="Target"])')`;
      const evaluate = async (expression: string) => {
        assert.ok(graph, "the graph webview must be attached");
        const result = await browser.call("Runtime.evaluate", { expression, contextId: graph.contextId, returnByValue: true }, graph.sessionId);
        assert.ok(!result.exceptionDetails, "graph script must execute");
        return result.result?.value;
      };

      await waitFor(async () => {
        const { targetInfos } = await browser.call("Target.getTargets");
        for (const target of targetInfos.filter((item: any) => item.type === "iframe" && item.url.startsWith("vscode-webview://"))) {
          const { sessionId } = await browser.call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
          const { frameTree } = await browser.call("Page.getFrameTree", {}, sessionId);
          const frames: any[] = [];
          const visit = (node: any) => { frames.push(node.frame); for (const child of node.childFrames ?? []) visit(child); };
          visit(frameTree);
          for (const frame of frames) {
            const { executionContextId } = await browser.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: "dbi-job-issues-test" }, sessionId);
            const found = await browser.call("Runtime.evaluate", { expression: `Boolean(${select})`, contextId: executionContextId, returnByValue: true }, sessionId);
            if (found.result?.value === true) {
              graph = { sessionId, contextId: executionContextId };
              return true;
            }
          }
          await browser.call("Target.detachFromTarget", { sessionId });
        }
        return false;
      }, "the rendered job dropdown");

      await evaluate(`(() => { const s = ${select}; s.value = 'jobs:nightly'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor(async () => (await evaluate(`${select}?.value`)) === "jobs:nightly", "the job selection");
      await waitFor(async () => (await evaluate(`document.querySelector('[data-graph-mode="issues"]')?.getAttribute("aria-disabled") !== "true"`)) === true, "Issues available for the job");
      await evaluate(`document.querySelector('[data-graph-mode="issues"]').click()`);

      // Every row that carries the bundle-wide message: its title, and any second line that repeats it.
      const rows = await evaluate(`(() => {
        const titles = [...document.querySelectorAll('section span[title]')].filter((el) => el.getAttribute("title").includes(${JSON.stringify(BUNDLE_WIDE_MESSAGE)}));
        return titles.map((el) => {
          const row = el.closest("div");
          return { text: row ? row.textContent : "", titles: titles.length };
        });
      })()`);
      assert.ok(Array.isArray(rows) && rows.length === 1, `the bundle-wide finding is one row in the job's Issues list: ${JSON.stringify(rows)}`);
      const occurrences = rows[0].text.split(BUNDLE_WIDE_MESSAGE).length - 1;
      assert.equal(occurrences, 1, `the message appears once in its row, not twice: ${JSON.stringify(rows[0].text)}`);
    });
  });
}
