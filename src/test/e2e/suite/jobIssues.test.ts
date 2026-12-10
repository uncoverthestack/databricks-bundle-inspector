import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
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
      const screenshot = async (name: string) => {
        const { targetInfos } = await browser.call("Target.getTargets");
        const page = targetInfos.find((item: any) => item.type === "page" && item.url.includes("workbench"));
        if (!page) return;
        const { sessionId: pageSession } = await browser.call("Target.attachToTarget", { targetId: page.targetId, flatten: true });
        const { data } = await browser.call("Page.captureScreenshot", { format: "png" }, pageSession);
        const shots = path.join(__dirname, "..", "job-issues");
        mkdirSync(shots, { recursive: true });
        writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, "base64"));
        await browser.call("Target.detachFromTarget", { sessionId: pageSession });
      };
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

      // What wasn't checked is not an issue (#979): the path set by a variable is in neither the
      // Issues list nor its count, and has its own list with the next step.
      const issuesText = String(await evaluate(`document.querySelector('[aria-label^="Close Issues"]')?.closest("div.absolute")?.textContent ?? ""`));
      assert.ok(issuesText.includes(BUNDLE_WIDE_MESSAGE) && !issuesText.includes("uses a variable"), `Issues holds problems only: ${issuesText}`);
      const kinds = (await vscode.commands.executeCommand<{ inspectorIssues: Array<{ kind: string }> }>("databricksBundleInspector.test.graphData"))!
        .inspectorIssues.map((issue) => issue.kind);
      console.log(`[jobIssues] findings: ${kinds.join(", ")}`);
      assert.equal(kinds.filter((kind) => kind === "path_not_checked").length, 1, `one unchecked path among: ${kinds.join(", ")}`);
      assert.equal(await evaluate(`document.querySelector('[data-graph-mode="issues"] span')?.textContent`), String(kinds.length - 1), "Issues counts every finding but the unchecked path");
      assert.equal(await evaluate(`document.querySelector('[data-not-checked-button]')?.textContent`), "Not checked1");
      await evaluate(`document.querySelector('[data-not-checked-button]').click()`);
      await waitFor(async () => Boolean(await evaluate(`Boolean(document.querySelector('[aria-label="Close Not Checked"]'))`)), "the Not checked list");
      const list = String(await evaluate(`document.querySelector('[aria-label="Close Not Checked"]').closest("div.absolute").textContent`));
      assert.ok(list.includes("uses a variable, so the file isn't known yet."), `the unchecked path is listed: ${list}`);
      assert.equal(await evaluate(`document.querySelector('div.absolute [data-not-checked-step]')?.textContent`), "Pick a target");
      assert.equal(await evaluate(`document.querySelector('div.absolute svg[aria-label="Note"], div.absolute svg[aria-label="Warning"], div.absolute svg[aria-label="Error"]') === null`), true, "no severity icon in the Not checked list");
      await screenshot("not-checked-list");

      // The task's details name what wasn't checked, apart from its Issue Summary.
      const box = `document.querySelector('.react-flow__node[data-id$=".tasks.from_variable"]')`;
      // The box itself carries no problem mark: nothing is known to be wrong with the task.
      assert.equal(await evaluate(`${box}.querySelector('[title*="note"], [title*="warning"], [title*="error"]') === null`), true);
      await evaluate(`${box}.click()`);
      await waitFor(async () => Boolean(await evaluate(`Boolean(document.querySelector('section[data-not-checked]'))`)), "the task's Not checked section");
      const section = String(await evaluate(`document.querySelector('section[data-not-checked]').textContent`));
      assert.ok(section.startsWith("Not Checked · 1File not checked"), `the section names what wasn't checked: ${section}`);
      assert.ok(section.includes("Pick a target"), "with its next step");
      await screenshot("not-checked-task");
    });
  });
}
