import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import { connectBrowser, findFrame, panelSizer, STANDARD_PANEL, type Frame, type PanelSizer } from "./browser.js";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

/** No check running or waiting to start. */
async function idle(): Promise<void> {
  await waitFor(
    async () =>
      !(await vscode.commands.executeCommand<{ checksPending: boolean }>("databricksBundleInspector.test.statusBar"))!.checksPending,
    "the checks to finish",
  );
}

export function graphRefreshSuite() {
  describe("rendered graph after refreshing", function () {
    this.timeout(120_000);

    it("keeps a user-selected job through saves after opening Issues and refreshing the preview", async function () {
      // alpha_second has no problems, so Open Bundle Issues lands on All with Issues dimmed
      // (issue 390). The test then gives alpha_first a missing notebook, so Issues becomes
      // available, and checks saves keep both the job and the open Issues list.
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:graph-refresh");
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      const config = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, "alpha/databricks.yml")));
      await vscode.window.showTextDocument(config);
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, "alpha/resources/jobs.yml")));
      const original = document.getText();
      const line = original.split(/\r?\n/).findIndex(text => text.includes("name: alpha_second"));
      const editor = await vscode.window.showTextDocument(document);
      editor.selection = new vscode.Selection(line, 0, line, 0);
      await vscode.commands.executeCommand("databricksBundleInspector.openBundleIssues");

      const browser = await connectBrowser(process.env.E2E_CDP_PORT);
      let graph: { sessionId: string; contextId: number } | undefined;
      const select = `document.querySelector('header select:not([aria-label="Target"])')`;
      const evaluate = async (expression: string, sessionId: string, contextId: number) => {
        const result = await browser.call("Runtime.evaluate", { expression, contextId, returnByValue: true }, sessionId);
        assert.ok(!result.exceptionDetails, "graph script must execute");
        return result.result?.value;
      };
      try {
        await waitFor(async () => {
          const { targetInfos } = await browser.call("Target.getTargets");
          for (const target of targetInfos.filter((item: any) => item.type === "iframe" && item.url.startsWith("vscode-webview://"))) {
            const { sessionId } = await browser.call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
            const { frameTree } = await browser.call("Page.getFrameTree", {}, sessionId);
            const frames: any[] = [];
            const visit = (node: any) => { frames.push(node.frame); for (const child of node.childFrames ?? []) visit(child); };
            visit(frameTree);
            for (const frame of frames) {
              const { executionContextId } = await browser.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: "dbi-graph-test" }, sessionId);
              if (await evaluate(`${select}?.value`, sessionId, executionContextId) === "jobs:alpha_second") {
                graph = { sessionId, contextId: executionContextId };
                return true;
              }
            }
            await browser.call("Target.detachFromTarget", { sessionId });
          }
          return false;
        }, "the rendered job dropdown");
        assert.ok(graph);
        // #335: controls must remain usable, not just present, below the 768px breakpoint.
        const { targetInfos: windowTargets } = await browser.call("Target.getTargets");
        const windowPage = windowTargets.find((target: any) => target.type === "page");
        assert.ok(windowPage);
        const { sessionId: windowSession } = await browser.call("Target.attachToTarget", { targetId: windowPage.targetId, flatten: true });
        const originalWidth = await evaluate("innerWidth", graph.sessionId, graph.contextId);
        const windowWidth = (await browser.call("Runtime.evaluate", { expression: "innerWidth", returnByValue: true }, windowSession)).result.value;
        const measurements = [];
        try {
          for (const width of [350, 400, 600, 767, 768]) {
            await browser.call("Emulation.setDeviceMetricsOverride", { width: width + windowWidth - originalWidth, height: 800, deviceScaleFactor: 1, mobile: false }, windowSession);
            await waitFor(async () => Math.abs(await evaluate("innerWidth", graph!.sessionId, graph!.contextId) - width) <= 2, `a ${width}px graph`);
            measurements.push(await evaluate(`(() => {
              const target = document.querySelector('header select[aria-label="Target"]').getBoundingClientRect();
              const copy = document.querySelector('header button[aria-label="Copy review"]').getBoundingClientRect();
              return { width: innerWidth, targetWidth: target.width, copyWidth: copy.width, copyRight: copy.right, scrollWidth: document.scrollingElement.scrollWidth };
            })()`, graph.sessionId, graph.contextId));
          }
        } finally {
          await browser.call("Emulation.clearDeviceMetricsOverride", {}, windowSession);
          await browser.call("Target.detachFromTarget", { sessionId: windowSession });
        }
        for (const measurement of measurements) {
          assert.ok(measurement.targetWidth >= 24, `target picker remains usable: ${JSON.stringify(measurement)}`);
          assert.ok(measurement.copyWidth >= 24 && measurement.copyRight <= measurement.width, `Copy review remains visible: ${JSON.stringify(measurement)}`);
          assert.ok(measurement.scrollWidth <= measurement.width, `no horizontal page overflow: ${JSON.stringify(measurement)}`);
        }
        await waitFor(async () => await evaluate("innerWidth", graph!.sessionId, graph!.contextId) === originalWidth, "the original graph width");
        const issuesOpen = `Boolean(document.querySelector('button[aria-label="Close Issues in This Job"]'))`;
        const issuesDimmed = `document.querySelector('[data-graph-mode="issues"]')?.getAttribute("aria-disabled") === "true"`;
        assert.equal(await evaluate(issuesOpen, graph.sessionId, graph.contextId), false, "a job with no problems opens on All, with no Issues list");
        assert.equal(await evaluate(issuesDimmed, graph.sessionId, graph.contextId), true, "Issues is dimmed for a job with no problems");
        await evaluate(`(()=>{const s=${select};s.value='jobs:alpha_first';s.dispatchEvent(new Event('change',{bubbles:true}));})()`, graph.sessionId, graph.contextId);
        await waitFor(async () => await evaluate(`${select}?.value`, graph!.sessionId, graph!.contextId) === "jobs:alpha_first", "the user's job selection");
        // A save that gives alpha_first a problem makes Issues available, without switching to it.
        const broken = original.replace("notebook_path: ../src/task.py", "notebook_path: ../src/missing_for_issues_test.py");
        assert.notEqual(broken, original, "the fixture still has alpha_first's notebook path");
        {
          const edit = new vscode.WorkspaceEdit();
          edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), broken);
          await vscode.workspace.applyEdit(edit);
          await document.save();
        }
        await waitFor(async () => await evaluate(issuesDimmed, graph!.sessionId, graph!.contextId) === false, "Issues available once alpha_first has a problem");
        assert.equal(await evaluate(issuesOpen, graph.sessionId, graph.contextId), false, "the view does not switch to Issues by itself");
        await evaluate(`document.querySelector('[data-graph-mode="issues"]').click()`, graph.sessionId, graph.contextId);
        await waitFor(async () => await evaluate(issuesOpen, graph!.sessionId, graph!.contextId) === true, "the reopened Issues panel");

        for (let round = 0; round < 3; round++) {
          const name = `alpha_first_refresh_${round}`;
          const edit = new vscode.WorkspaceEdit();
          edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), broken.replace("name: alpha_first", `name: ${name}`));
          await vscode.workspace.applyEdit(edit);
          await document.save();
          await waitFor(async () => {
            const data = await vscode.commands.executeCommand<any>("databricksBundleInspector.test.graphData");
            return data?.parsedBundle?.resources?.jobs?.alpha_first?.name === name;
          }, "the saved data reaching the graph");
          // Let React commit the posted refresh before reading the actual dropdown.
          await sleep(200);
          assert.equal(await evaluate(`${select}?.value`, graph.sessionId, graph.contextId), "jobs:alpha_first", `selection after save ${round + 1}`);
          assert.equal(await evaluate(issuesOpen, graph.sessionId, graph.contextId), true, "save keeps the Issues panel open");
        }
        await vscode.commands.executeCommand("databricksBundleInspector.test.selectTarget", undefined);
        await sleep(200);
        assert.equal(await evaluate(`${select}?.value`, graph.sessionId, graph.contextId), "jobs:alpha_first", "selection after refreshing the structural preview");

        const reopened = await vscode.window.showTextDocument(document);
        reopened.selection = new vscode.Selection(line, 0, line, 0);
        await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
        await waitFor(async () => await evaluate(`${select}?.value`, graph!.sessionId, graph!.contextId) === "jobs:alpha_second", "a fresh Inspect request selecting the job under the cursor");
        const requested = await vscode.commands.executeCommand<any>("databricksBundleInspector.test.graphData");
        assert.equal(requested.preserveView, false, "a new inspection is distinct from a refresh");
        assert.equal(await evaluate(issuesOpen, graph.sessionId, graph.contextId), false, "a fresh Inspect request returns to the normal view");
      } finally {
        browser.close();
        const restore = new vscode.WorkspaceEdit();
        restore.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), original);
        await vscode.workspace.applyEdit(restore);
        await document.save();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("opens on the overview with the pipeline under the cursor selected, and shows its details there (#436)", async function () {
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:graph-refresh");
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      // As in the next test: the previous test's close must not close the graph this one opens.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await waitFor(
        async () => !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview)),
        "the previous graph to close",
      );
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, "alpha/resources/jobs.yml")));
      const line = document.getText().split(/\r?\n/).findIndex(text => text.includes("name: alpha_pipeline"));
      const editor = await vscode.window.showTextDocument(document);
      editor.selection = new vscode.Selection(line, 0, line, 0);
      // The previous test's saves start checks. One landing as the graph opens would show the
      // preview without the pipeline to start on (#288, as #275 was for the include test).
      await idle();
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");

      const browser = await connectBrowser(process.env.E2E_CDP_PORT);
      try {
        let graph: { sessionId: string; contextId: number } | undefined;
        const evaluate = async (expression: string) => {
          const result = await browser.call("Runtime.evaluate", { expression, contextId: graph!.contextId, returnByValue: true }, graph!.sessionId);
          assert.ok(!result.exceptionDetails, "graph script must execute");
          return result.result?.value;
        };
        const select = `document.querySelector('header select:not([aria-label="Target"])')`;
        // A pipeline's details are in the overview's side panel (issue 436).
        const details = `document.querySelector('[data-pipeline-details="alpha_pipeline"]')`;
        const selected = `document.querySelector('[data-overview-item="resources.pipelines.alpha_pipeline"][aria-pressed="true"]')`;
        await waitFor(async () => {
          const { targetInfos } = await browser.call("Target.getTargets");
          for (const target of targetInfos.filter((item: any) => item.type === "iframe" && item.url.startsWith("vscode-webview://"))) {
            const { sessionId } = await browser.call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
            const { frameTree } = await browser.call("Page.getFrameTree", {}, sessionId);
            const frames: any[] = [];
            const visit = (node: any) => { frames.push(node.frame); for (const child of node.childFrames ?? []) visit(child); };
            visit(frameTree);
            for (const frame of frames) {
              const { executionContextId } = await browser.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: "dbi-pipeline-test" }, sessionId);
              graph = { sessionId, contextId: executionContextId };
              if (await evaluate(`${select}?.value`) === "overview" && await evaluate(`Boolean(${selected}) && Boolean(${details})`)) return true;
            }
            await browser.call("Target.detachFromTarget", { sessionId });
          }
          return false;
        }, "the overview with the pipeline selected");

        const shown = await evaluate(`({
          groups: [...${select}.querySelectorAll('optgroup')].map(g => [g.label, [...g.querySelectorAll('option')].map(o => o.value)]),
          runBy: ${details}.querySelector('[data-pipeline-run-by]')?.innerText,
          writesTo: ${details}.querySelector('[data-pipeline-writes-to]')?.textContent,
          settings: ${details}.querySelector('[data-pipeline-settings]')?.textContent,
          sources: [...${details}.querySelectorAll('[data-pipeline-source]')].map(li => li.innerText.replace(/\\s+/g, " ")),
          dataFlow: ${details}.querySelector('[data-pipeline-data-flow-summary]')?.innerText,
          openDataFlow: Boolean(document.querySelector('[data-pipeline-open-data-flow], [data-overview-open="resources.pipelines.alpha_pipeline"]')),
          usedBy: [...document.querySelectorAll('[data-overview-details] div')].some(d => d.textContent === 'Used by'),
        })`);
        // A Python-only pipeline has a data flow page too (#437).
        assert.deepEqual(shown.groups, [
          // alpha also includes the sales team's resource file.
          ["Jobs", ["jobs:alpha_first", "jobs:alpha_second", "jobs:sales_first", "jobs:sales_second"]],
          ["Pipelines", ["pipelines:alpha_pipeline"]],
        ]);
        assert.match(shown.runBy, /alpha_second\s+task refresh\n[\s\S]*alpha_second\s+task refresh_each/);
        assert.equal(shown.usedBy, false, "Run by says what runs it, once");
        assert.equal(shown.writesTo, "main.alpha");
        assert.equal(shown.settings, "Serverless · Starts when its job runs");
        assert.equal(shown.sources.length, 2);
        // A found source shows no status; the notebook listed as a file has its problem under it.
        assert.match(shown.sources[0], /^\.\.\/src\/task\.py jobs\.yml:\d+$/);
        assert.match(shown.sources[1], /^\.\.\/src\/task\.py jobs\.yml:\d+ "\.\.\/src\/task\.py" may be a notebook, not a file\.$/);
        assert.match(shown.dataFlow, /No tables or views found in this pipeline's Python\.\s+The best we can see from the code\./);
        assert.equal(shown.openDataFlow, true, "a data flow link for a Python-only pipeline");

        // A narrow editor keeps the source paths readable. Resizing the webview itself leaves
        // it 0px wide, so narrow the VS Code window by what it keeps beside the graph.
        const { targetInfos } = await browser.call("Target.getTargets");
        const workbench = targetInfos.find((item: any) => item.type === "page" && item.url.includes("workbench"));
        assert.ok(workbench, "the VS Code window");
        const { sessionId: windowSession } = await browser.call("Target.attachToTarget", { targetId: workbench.targetId, flatten: true });
        const windowWidth = async () =>
          (await browser.call("Runtime.evaluate", { expression: "window.innerWidth", returnByValue: true }, windowSession)).result.value;
        const fullWidth = await evaluate("window.innerWidth");
        try {
          const besideGraph = (await windowWidth()) - fullWidth;
          await browser.call("Emulation.setDeviceMetricsOverride", { width: 350 + besideGraph, height: 800, deviceScaleFactor: 1, mobile: false }, windowSession);
          await waitFor(async () => Math.abs(await evaluate("window.innerWidth") - 350) <= 2, "a 350px graph");
          const narrow = await evaluate(`({
            width: window.innerWidth,
            paths: [...document.querySelectorAll('[data-pipeline-source]')].map(li => li.firstElementChild.getBoundingClientRect().width),
            sideways: document.scrollingElement.scrollWidth > window.innerWidth,
          })`);
          assert.equal(narrow.paths.length, 2);
          for (const width of narrow.paths) assert.ok(width > 100, `source path width at ${narrow.width}px: ${width}`);
          assert.equal(narrow.sideways, false, `no sideways scroll at ${narrow.width}px`);
        } finally {
          await browser.call("Emulation.clearDeviceMetricsOverride", {}, windowSession);
          await browser.call("Target.detachFromTarget", { sessionId: windowSession });
        }
        await waitFor(async () => await evaluate("window.innerWidth") === fullWidth, "the graph's full width again");

        await evaluate(`(()=>{const s=${select};s.value='jobs:alpha_first';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await waitFor(async () => await evaluate(`Boolean(document.querySelector('.react-flow')) && !${details}`) === true, "the job's task graph");
        assert.equal(await evaluate(`Boolean(document.querySelector('header input'))`), true, "search is there for a job");

        // A pipeline task's Pipeline row leads to the pipeline, selected on the overview.
        await evaluate(`(()=>{const s=${select};s.value='jobs:alpha_second';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        const taskNode = (key: string) => `document.querySelector('.react-flow__node[data-id$=".tasks.${key}"]')`;
        await waitFor(async () => await evaluate(`Boolean(${taskNode("refresh")})`) === true, "the pipeline task");
        await evaluate(`${taskNode("refresh")}.click()`);
        const pipelineRow = `[...document.querySelectorAll('[title$="Click to show the pipeline."]')]`;
        await waitFor(async () => await evaluate(`${pipelineRow}.length === 1 && ${pipelineRow}[0].textContent.includes('alpha_pipeline')`) === true, "the task's Pipeline row");
        await evaluate(`${pipelineRow}[0].click()`);
        await waitFor(async () => await evaluate(`${select}.value === 'overview' && Boolean(${selected}) && Boolean(${details})`) === true, "the pipeline on the overview");

        // A pipeline task inside for_each_task leads to its pipeline too, from a row of its own.
        await evaluate(`(()=>{const s=${select};s.value='jobs:alpha_second';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await waitFor(async () => await evaluate(`Boolean(${taskNode("refresh_each")})`) === true, "the loop task");
        await evaluate(`${taskNode("refresh_each")}.click()`);
        await waitFor(async () => await evaluate(`${pipelineRow}.length === 1 && ${pipelineRow}[0].textContent.includes('alpha_pipeline')`) === true, "the loop's Pipeline row");
        await evaluate(`${pipelineRow}[0].click()`);
        await waitFor(async () => await evaluate(`${select}.value === 'overview' && Boolean(${selected}) && Boolean(${details})`) === true, "the pipeline on the overview from the loop");

        // A job's Copy review is a menu; Full report adds the task graph, built by the extension.
        await evaluate(`(()=>{const s=${select};s.value='jobs:alpha_second';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await waitFor(async () => await evaluate(`Boolean(${taskNode("refresh_each")})`) === true, "alpha_second's graph");
        await vscode.env.clipboard.writeText("");
        await evaluate(`[...document.querySelectorAll('header button')].find(b => b.textContent.includes('Copy review')).click()`);
        await waitFor(async () => await evaluate(`document.querySelectorAll('[role="menuitem"]').length`) === 2, "the Copy review menu");
        assert.equal(
          await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].every(b => [...b.querySelectorAll('span')].some(s => s.textContent.trim() === 'Markdown'))`),
          true,
          "each Copy review item says it copies Markdown",
        );
        await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.startsWith('Full report')).click()`);
        // Names are escaped in the report, so it shows them as text (#473).
        await waitFor(async () => (await vscode.env.clipboard.readText()).includes("## Databricks Bundle Review: alpha\\_second"), "the copied full report");
        const report = await vscode.env.clipboard.readText();
        assert.match(report, /\| Databricks CLI \| \d+\.\d+\.\d+ \|/);
        assert.match(report, /\| Databricks Bundle Inspector \| \d+\.\d+\.\d+ \|/);
        assert.match(report, /```mermaid\nflowchart LR\n/);
        assert.match(report, /t2\(\["<b>refresh<\/b><br\/>Pipeline"\]\)/);
        assert.match(report, /subgraph t3\["refresh_each · for each of \[1, 2\]"\]/);
        assert.match(report, /t1 --> t2\n {2}t2 --> t3/);
        assert.equal(await evaluate(`document.querySelectorAll('[role="menuitem"]').length`), 0, "the menu closes");
      } finally {
        browser.close();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("opens on the bundle overview from the bundle file, goes into a job and comes back", async function () {
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:graph-refresh");
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await waitFor(
        async () => !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview)),
        "the previous graph to close",
      );
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, "alpha/databricks.yml")));
      await idle();
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");

      const browser = await connectBrowser(process.env.E2E_CDP_PORT);
      // The panel's size for this test, so it does not depend on the window this machine opened.
      let sizer: PanelSizer | undefined;
      try {
        let graph: { sessionId: string; contextId: number } | undefined;
        const evaluate = async (expression: string) => {
          const result = await browser.call("Runtime.evaluate", { expression, contextId: graph!.contextId, returnByValue: true }, graph!.sessionId);
          assert.ok(!result.exceptionDetails, "graph script must execute");
          return result.result?.value;
        };
        const select = `document.querySelector('header select:not([aria-label="Target"])')`;
        const JOB = "resources.jobs.alpha_second";
        const PIPELINE = "resources.pipelines.alpha_pipeline";
        const read = () => evaluate(`({
          place: ${select}?.value,
          boxes: [...document.querySelectorAll("[data-overview-item]")].map((box) => box.dataset.overviewItem),
          pressed: [...document.querySelectorAll('[data-overview-item][aria-pressed="true"]')].map((box) => box.dataset.overviewItem),
          links: [...document.querySelectorAll("[data-overview-link]")].map((link) => link.dataset.overviewLink),
          back: Boolean(document.querySelector("[data-back-to-overview]")),
          search: document.querySelector("header input")?.placeholder ?? null,
          taskGraph: Boolean(document.querySelector(".react-flow")),
          pipelineDetails: Boolean(document.querySelector('[data-pipeline-details="alpha_pipeline"]')),
          rings: [...document.querySelectorAll('[data-overview-item] [data-type-mark="ring"]')].map((ring) => ring.closest("[data-overview-item]").textContent),
        })`);
        await waitFor(async () => {
          const { targetInfos } = await browser.call("Target.getTargets");
          for (const target of targetInfos.filter((item: any) => item.type === "iframe" && item.url.startsWith("vscode-webview://"))) {
            const { sessionId } = await browser.call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
            const { frameTree } = await browser.call("Page.getFrameTree", {}, sessionId);
            const frames: any[] = [];
            const visit = (node: any) => { frames.push(node.frame); for (const child of node.childFrames ?? []) visit(child); };
            visit(frameTree);
            for (const frame of frames) {
              const { executionContextId } = await browser.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: "dbi-overview-place-test" }, sessionId);
              graph = { sessionId, contextId: executionContextId };
              if (await evaluate(`document.querySelectorAll("[data-overview-item]").length`) > 0) return true;
            }
            await browser.call("Target.detachFromTarget", { sessionId });
          }
          return false;
        }, "the bundle overview");

        // The bundle has jobs and a pipeline, and still opens on its overview.
        await waitFor(async () => (await read()).boxes.includes(PIPELINE), "the overview's boxes");
        // Lines need the two columns side by side. A small window (as on CI) would stack
        // them and draw none, so the test sets the panel's size itself.
        sizer = await panelSizer(browser, () => evaluate("({ width: innerWidth, height: innerHeight })"));
        await sizer.set(STANDARD_PANEL);
        await waitFor(async () => (await read()).links.includes(`${JOB}->${PIPELINE}`), "the line from the job to the pipeline it runs");
        const opened = await read();
        assert.equal(opened.place, "overview");
        for (const id of ["resources.jobs.alpha_first", JOB, PIPELINE]) assert.ok(opened.boxes.includes(id), `a box for ${id}`);
        assert.deepEqual(
          { pressed: opened.pressed, back: opened.back, search: opened.search, taskGraph: opened.taskGraph },
          { pressed: [], back: false, search: "Find a resource", taskGraph: false },
        );
        // Serverless or inherited compute shows a hollow ring, not a dot or a cluster icon (issue 556).
        assert.equal(opened.rings.length, 1);
        assert.ok(opened.rings[0].includes("Serverless or inherited"), opened.rings[0]);

        // A picture of the overview on a bundle with jobs, for a look by eye. Not compared.
        const { targetInfos: pages } = await browser.call("Target.getTargets");
        const page = pages.find((item: any) => item.type === "page" && item.url.includes("workbench"));
        if (page) {
          const { sessionId: pageSession } = await browser.call("Target.attachToTarget", { targetId: page.targetId, flatten: true });
          const { data } = await browser.call("Page.captureScreenshot", { format: "png" }, pageSession);
          const shots = path.resolve(__dirname, "../overview");
          mkdirSync(shots, { recursive: true });
          writeFileSync(path.join(shots, "overview-with-jobs.png"), Buffer.from(data, "base64"));
          await browser.call("Target.detachFromTarget", { sessionId: pageSession });
        }

        // This bundle has a problem (on the pipeline), so Issues is available on the overview,
        // keeps the box with the problem and what it links to, and All brings back the rest.
        const issues = `document.querySelector('[data-graph-mode="issues"]')`;
        assert.equal(await evaluate(`${issues}.getAttribute("aria-disabled")`), null, "Issues is available");
        const everyBox = (await read()).boxes.length;
        await evaluate(`${issues}.click()`);
        await waitFor(async () => (await read()).boxes.length < everyBox, "Issues keeping fewer boxes");
        const kept = (await read()).boxes;
        assert.ok(kept.includes(PIPELINE), `the box with the problem stays: ${JSON.stringify(kept)}`);
        assert.ok(kept.includes(JOB), `the job that runs it stays too: ${JSON.stringify(kept)}`);
        // A box with keyboard focus that Issues filters out must not leave the rest faded
        // (found by a random-action stress run): go back to All, focus a healthy job, press Issues.
        await evaluate(`document.querySelector('[data-graph-mode="all"]').click()`);
        await waitFor(async () => (await read()).boxes.length === everyBox, "All again");
        await browser.call("Emulation.setFocusEmulationEnabled", { enabled: true }, graph!.sessionId);
        try {
          await evaluate(`document.querySelector('[data-overview-item="resources.jobs.alpha_first"]').focus()`);
          await sleep(200);
          await evaluate(`${issues}.click()`);
          await waitFor(async () => (await read()).boxes.length < everyBox, "Issues filtering again");
          await sleep(200);
          const fadedCount = await evaluate(`[...document.querySelectorAll("[data-overview-item]")].filter((box) => box.dataset.dimmed === "true").length`);
          assert.equal(fadedCount, 0, "no box fades for a focused box that Issues filtered out");
        } finally {
          await browser.call("Emulation.setFocusEmulationEnabled", { enabled: false }, graph!.sessionId);
        }

        // Pressing Issues again opens or closes its list, as the list's x does; the view stays filtered.
        const listOpen = `Boolean(document.querySelector('button[aria-label="Close Bundle Issues"]'))`;
        assert.equal(await evaluate(listOpen), true, "the first press opens the Issues list");
        await evaluate(`${issues}.click()`);
        await waitFor(async () => (await evaluate(listOpen)) === false, "the second press to close the list");
        assert.deepEqual((await read()).boxes, kept, "closing the list keeps the view on Issues");
        await evaluate(`${issues}.click()`);
        await waitFor(async () => (await evaluate(listOpen)) === true, "the third press to open the list again");
        // Picking a healthy job from the search while Issues is on selects it and shows it
        // (issue 395): Issues keeps the selected box.
        assert.ok(!kept.includes("resources.jobs.alpha_first"), "alpha_first is hidden by Issues, or this proves nothing");
        await evaluate(`(() => {
          const input = document.querySelector('header input[aria-label="Find a resource"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "alpha_first");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        await waitFor(async () => await evaluate(`[...document.querySelectorAll("header button")].some((button) => button.textContent.includes("alpha_first"))`), "the search list");
        await evaluate(`[...document.querySelectorAll("header button")].find((button) => button.textContent.includes("alpha_first")).click()`);
        await waitFor(async () => (await read()).pressed.includes("resources.jobs.alpha_first"), "alpha_first selected and shown under Issues");
        await evaluate(`document.querySelector("[data-overview-details] [aria-label='Close details']")?.click()`);
        await evaluate(`(() => {
          const input = document.querySelector('header input[aria-label="Find a resource"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        await evaluate(`document.querySelector('[data-graph-mode="all"]').click()`);
        await waitFor(async () => (await read()).boxes.length === everyBox, "every box again");

        // The Open link on a job's box goes to that job's graph.
        await evaluate(`document.querySelector('[data-overview-open="${JOB}"]').click()`);
        await waitFor(async () => { const now = await read(); return now.place === "jobs:alpha_second" && now.taskGraph; }, "alpha_second's graph");
        const inJob = await read();
        assert.deepEqual({ back: inJob.back, search: inJob.search, boxes: inJob.boxes }, { back: true, search: "Search tasks", boxes: [] });

        // The back arrow returns to the overview, with the job that was open selected.
        await evaluate(`document.querySelector("[data-back-to-overview]").click()`);
        await waitFor(async () => (await read()).place === "overview", "the overview again");
        const back = await read();
        assert.deepEqual({ pressed: back.pressed, taskGraph: back.taskGraph, back: back.back }, { pressed: [JOB], taskGraph: false, back: false });

        // Selecting a pipeline opens nothing: its details are in the side panel (issue 436).
        // Its box links to its data flow, also for this Python-only one (#437).
        assert.equal(await evaluate(`document.querySelector('[data-overview-open="${PIPELINE}"]')?.textContent`), "Data flow ›");
        await evaluate(`document.querySelector('[data-overview-item="${PIPELINE}"]').click()`);
        await waitFor(async () => (await read()).pipelineDetails, "the pipeline's details");
        assert.equal((await read()).place, "overview");
        await evaluate(`document.querySelector('[data-overview-item="${JOB}"]').click()`);
        await waitFor(async () => { const now = await read(); return now.pressed.length === 1 && now.pressed[0] === JOB && !now.pipelineDetails; }, "the job selected again");

        // A short panel makes the overview scroll. Coming back from a job keeps the place.
        const scroller = `document.querySelector("[data-overview-scroller]")`;
        {
          await sizer.set({ width: STANDARD_PANEL.width, height: 320 });
          await waitFor(async () => await evaluate(`${scroller}.scrollHeight > ${scroller}.clientHeight + 40`), "an overview that scrolls");
          await evaluate(`${scroller}.scrollTop = ${scroller}.scrollHeight; ${scroller}.dispatchEvent(new Event("scroll"))`);
          await sleep(200);
          const scrolledTo = await evaluate(`${scroller}.scrollTop`);
          assert.ok(scrolledTo > 20, `the overview scrolled down: ${scrolledTo}`);
          await evaluate(`document.querySelector('[data-overview-open="resources.jobs.alpha_first"]').click()`);
          await waitFor(async () => (await read()).taskGraph, "alpha_first's graph");
          await evaluate(`document.querySelector("[data-back-to-overview]").click()`);
          await waitFor(async () => (await read()).place === "overview", "the overview again");
          await sleep(200);
          assert.ok(Math.abs((await evaluate(`${scroller}.scrollTop`)) - scrolledTo) <= 2, "the overview is scrolled where it was left");

          // The top is a place too: left at the top with the selected box out of view below,
          // coming back stays at the top instead of jumping to the box.
          const lowest = await evaluate(`[...document.querySelectorAll("[data-overview-item]")].sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0].dataset.overviewItem`);
          await evaluate(`document.querySelector('[data-overview-item="${lowest}"]').click()`);
          await waitFor(async () => (await read()).pressed.includes(lowest), "the lowest box selected");
          await evaluate(`${scroller}.scrollTop = 0; ${scroller}.dispatchEvent(new Event("scroll"))`);
          await sleep(200);
          const below = await evaluate(`document.querySelector('[data-overview-item="${lowest}"]').getBoundingClientRect().top >= ${scroller}.getBoundingClientRect().bottom`);
          assert.equal(below, true, "the selected box is out of view below, or this proves nothing");
          await evaluate(`document.querySelector('[data-overview-open="resources.jobs.alpha_first"]').click()`);
          await waitFor(async () => (await read()).taskGraph, "alpha_first's graph again");
          await evaluate(`document.querySelector("[data-back-to-overview]").click()`);
          await waitFor(async () => (await read()).place === "overview", "the overview once more");
          await sleep(200);
          assert.equal(await evaluate(`${scroller}.scrollTop`), 0, "the overview is still at the top");
          assert.deepEqual((await read()).pressed, [lowest], "the selection is kept");
        }
      } finally {
        await sizer?.release().catch(() => undefined);
        browser.close();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("the bundle settings card says which folder the bundle is in, and its link opens that file (#1254)", async function () {
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:graph-refresh");
      const file = path.join(vscode.workspace.workspaceFolders![0]!.uri.fsPath, "alpha/teams/sales/databricks.yaml");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await waitFor(
        async () => !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview)),
        "the previous graph to close",
      );
      await vscode.window.showTextDocument(vscode.Uri.file(file));
      await idle();
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");

      const browser = await connectBrowser(process.env.E2E_CDP_PORT);
      let sizer: PanelSizer | undefined;
      try {
        const link = `document.querySelector("[data-bundle-settings-panel] [data-overview-open-file]")`;
        let graph: Frame | undefined;
        await waitFor(async () => Boolean((graph = await findFrame(browser, `Boolean(${link})`))), "the bundle settings card");
        const evaluate = async (expression: string) => {
          const result = await browser.call("Runtime.evaluate", { expression, contextId: graph!.contextId, returnByValue: true }, graph!.sessionId);
          assert.ok(!result.exceptionDetails, "graph script must execute");
          return result.result?.value;
        };
        // Wide enough for the card to be open beside the boxes; below 1024px it folds to a line.
        sizer = await panelSizer(browser, () => evaluate("({ width: innerWidth, height: innerHeight })"));
        await sizer.set({ width: 1280, height: STANDARD_PANEL.height });
        await waitFor(async () => await evaluate(`${link}.innerText`) === "alpha/teams/sales/databricks.yaml", "the path from the open folder");

        // With less room than the path needs, it wraps after a slash and cuts no name in two. At
        // several widths: at a single one, the room can run out at a slash by chance.
        for (const width of [120, 130, 140, 150, 160, 170]) {
          const lines = await evaluate(`(() => {
            const link = ${link};
            link.style.width = "${width}px";
            const range = document.createRange();
            const lines = new Map();
            const texts = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
            while (texts.nextNode()) {
              const text = texts.currentNode;
              for (let i = 0; i < text.length; i++) {
                range.setStart(text, i);
                range.setEnd(text, i + 1);
                const top = Math.round(range.getBoundingClientRect().top);
                lines.set(top, (lines.get(top) ?? "") + text.data[i]);
              }
            }
            link.style.width = "";
            return [...lines.values()];
          })()`) as string[];
          assert.equal(lines.join(""), "alpha/teams/sales/databricks.yaml");
          assert.ok(lines.length > 1, `the path wraps at ${width}px: ${JSON.stringify(lines)}`);
          for (const line of lines.slice(0, -1)) assert.ok(line.endsWith("/"), `at ${width}px every line but the last ends after a slash: ${JSON.stringify(lines)}`);
        }

        await evaluate(`${link}.click()`);
        await waitFor(async () => {
          const shown = vscode.window.activeTextEditor?.document.uri.fsPath;
          return shown !== undefined && path.relative(shown, file) === "";
        }, "the bundle file the card names");
      } finally {
        await sizer?.release();
        browser.close();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("a short webview never scrolls the page: the Issues list fits, and its items scroll inside it", async function () {
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:graph-refresh");
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      // The previous test closes every editor. Until that close has finished, it can also
      // close the graph this test opens while it loads, and the graph then quietly stays
      // closed, so wait for the old graph tab to be gone.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await waitFor(
        async () => !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview)),
        "the previous graph to close",
      );
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, "alpha/databricks.yml")));
      await vscode.commands.executeCommand("databricksBundleInspector.openBundleIssues");

      const browser = await connectBrowser(process.env.E2E_CDP_PORT);
      try {
        let graph: { sessionId: string; contextId: number } | undefined;
        const evaluate = async (expression: string) => {
          const result = await browser.call("Runtime.evaluate", { expression, contextId: graph!.contextId, returnByValue: true }, graph!.sessionId);
          assert.ok(!result.exceptionDetails, "graph script must execute");
          return result.result?.value;
        };
        // Opened from the bundle file, so the panel is on the bundle overview with every issue listed.
        const panel = `document.querySelector('[aria-label="Close Bundle Issues"]')?.closest('div.absolute')`;
        await waitFor(async () => {
          const { targetInfos } = await browser.call("Target.getTargets");
          for (const target of targetInfos.filter((item: any) => item.type === "iframe" && item.url.startsWith("vscode-webview://"))) {
            const { sessionId } = await browser.call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
            const { frameTree } = await browser.call("Page.getFrameTree", {}, sessionId);
            const frames: any[] = [];
            const visit = (node: any) => { frames.push(node.frame); for (const child of node.childFrames ?? []) visit(child); };
            visit(frameTree);
            for (const frame of frames) {
              const { executionContextId } = await browser.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: "dbi-layout-test" }, sessionId);
              graph = { sessionId, contextId: executionContextId };
              if (await evaluate(`Boolean(${panel})`)) return true;
            }
            await browser.call("Target.detachFromTarget", { sessionId });
          }
          return false;
        }, "the open Issues list");

        // As with the Problems panel open below a small editor. The webview gets less than
        // the size asked for (about 100px goes to VS Code's frame around it).
        await browser.call("Emulation.setVisibleSize", { width: 1000, height: 230 }, graph!.sessionId);
        await sleep(500);
        const short = await evaluate(`(() => { const p = ${panel}; const list = p.querySelector('.overflow-auto');
          return { height: innerHeight, needed: p.getBoundingClientRect().top + p.firstElementChild.getBoundingClientRect().height + list.scrollHeight }; })()`);
        // Otherwise the Issues list fits anyway and the test proves nothing.
        assert.ok(short.needed > short.height + 20, `the Issues list should need more room than the webview has: ${JSON.stringify(short)}`);
        const box = await evaluate(`(() => { const r = ${panel}.querySelector('.overflow-auto').getBoundingClientRect(); return { x: r.left + r.width / 2, y: Math.min(r.top + 10, innerHeight - 5) }; })()`);
        for (let i = 0; i < 20; i++) {
          await browser.call("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: 400 }, graph!.sessionId);
        }
        await sleep(300);
        const layout = await evaluate(`({
          pageTaller: document.documentElement.scrollHeight > innerHeight,
          scrollY,
          headerTop: Math.round(document.querySelector('header').getBoundingClientRect().top),
          panelInside: ${panel}.getBoundingClientRect().bottom <= innerHeight,
          listScrolls: (() => { const list = ${panel}.querySelector('.overflow-auto'); return list.scrollHeight > list.clientHeight && getComputedStyle(list).overflowY === 'auto'; })(),
        })`);
        assert.deepEqual(layout, { pageTaller: false, scrollY: 0, headerTop: 0, panelInside: true, listScrolls: true });
      } finally {
        browser.close();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("says it is out of date while the bundle can't be loaded, or is gone", async function () {
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      const file = path.join(root, "alpha/databricks.yml");
      const document = await vscode.workspace.openTextDocument(file);
      const original = document.getText();
      const save = async (text: string) => {
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
        await vscode.workspace.applyEdit(edit);
        await document.save();
      };
      await vscode.window.showTextDocument(document);
      await idle();
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
      const browser = await connectBrowser(process.env.E2E_CDP_PORT!);
      try {
        const job = `document.querySelector('[data-overview-item="resources.jobs.alpha_first"]')`;
        let graph: Frame | undefined;
        await waitFor(async () => (graph = await findFrame(browser, `Boolean(${job})`)) !== undefined, "the overview");
        /** The note above the graph, and whether the job from before is still drawn. */
        const shown = async () => browser.callFunction(
          `() => [[...document.querySelectorAll('[role="status"]')].map(note => note.innerText).filter(text => text.startsWith("Out of date")).join(), Boolean(${job})]`,
          [], graph!.sessionId, graph!.contextId,
        );
        const says = (note: string) => waitFor(async () => { const [text, drawn] = await shown(); return drawn && (note === "" ? text === "" : text.startsWith(note)); }, note || "no note");
        await says("");
        await save(`${original}\nresources: [oops\n`);
        await says("Out of date: this bundle can't be loaded.");
        await save(original);
        await says("");
        await rename(file, `${file}.away`);
        await says("Out of date: its databricks.yml was moved or deleted.");
        await rename(`${file}.away`, file);
        await says("");
      } finally {
        if (existsSync(`${file}.away`)) await rename(`${file}.away`, file);
        if (document.getText() !== original) await save(original);
        browser.close();
      }
    });
  });
}
