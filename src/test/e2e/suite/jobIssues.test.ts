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

/** The bundle-wide finding's message, as the bundle's Issues list shows it. */
const BUNDLE_WIDE_MESSAGE = "The bundle has no name";

/**
 * A bundle-wide finding shows its message once in the bundle's Issues list (#953), and isn't
 * in a job's list (#955). The fixture has no bundle name, so the missing-name finding applies
 * to the whole bundle, and the job has a missing notebook so its Issues is available.
 */
export function jobIssuesSuite() {
  describe("the Issues lists with a bundle-wide finding", function () {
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

      await waitFor(async () => Boolean(await evaluate(`Boolean(document.querySelector('[aria-label="Close Bundle Issues"]'))`)), "the Bundle Issues list");
      // Every row that carries the bundle-wide message: its title, and any second line that repeats it.
      const rows = await evaluate(`(() => {
        const titles = [...document.querySelectorAll('section span[title]')].filter((el) => el.getAttribute("title").includes(${JSON.stringify(BUNDLE_WIDE_MESSAGE)}));
        return titles.map((el) => {
          const row = el.closest("div");
          return { text: row ? row.textContent : "", titles: titles.length };
        });
      })()`);
      assert.ok(Array.isArray(rows) && rows.length === 1, `the bundle-wide finding is one row in the bundle's Issues list: ${JSON.stringify(rows)}`);
      const occurrences = rows[0].text.split(BUNDLE_WIDE_MESSAGE).length - 1;
      assert.equal(occurrences, 1, `the message appears once in its row, not twice: ${JSON.stringify(rows[0].text)}`);

      await evaluate(`(() => { const s = ${select}; s.value = 'jobs:nightly'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor(async () => (await evaluate(`${select}?.value`)) === "jobs:nightly", "the job selection");
      await waitFor(async () => (await evaluate(`document.querySelector('[data-graph-mode="issues"]')?.getAttribute("aria-disabled") !== "true"`)) === true, "Issues available for the job");
      await evaluate(`document.querySelector('[data-graph-mode="issues"]').click()`);

      // What wasn't checked is not an issue (#979): the path set by a variable is in neither the
      // Issues list nor its count, and has its own list with the next step.
      const issuesText = String(await evaluate(`document.querySelector('[aria-label^="Close Issues"]')?.closest("div.absolute")?.textContent ?? ""`));
      assert.ok(!issuesText.includes(BUNDLE_WIDE_MESSAGE) && !issuesText.includes("uses a variable"), `Issues holds the job's own problems only: ${issuesText}`);
      const all = (await vscode.commands.executeCommand<{ inspectorIssues: Array<{ kind: string; severity: string; taskId?: string; resourceId?: string }> }>("databricksBundleInspector.test.graphData"))!
        .inspectorIssues;
      const kinds = all.map((issue) => issue.kind);
      console.log(`[jobIssues] findings: ${kinds.join(", ")}`);
      assert.equal(kinds.filter((kind) => kind === "path_not_checked").length, 1, `one unchecked path among: ${kinds.join(", ")}`);
      // The job's own: on one of its tasks or on the job, never the bundle-wide ones (#955).
      const own = all.filter((issue) => issue.kind !== "path_not_checked" && (issue.taskId || issue.resourceId));
      assert.ok(own.length < all.length - 1, `at least one bundle-wide finding among: ${kinds.join(", ")}`);
      const pill = (name: string) => evaluate(`Number(document.querySelector('[data-graph-mode="issues"] [data-${name}-count]')?.firstChild?.textContent ?? 0)`);
      assert.equal((await pill("issue")) + (await pill("note")), own.length, "issues and notes together are the job's own findings");
      // A note is not an issue (#1008): the unused parameter is counted beside the issues, and
      // listed after them under its own heading.
      const noteCount = own.filter((issue) => issue.severity === "info").length;
      assert.equal(noteCount, 1, `one note among: ${kinds.join(", ")}`);
      assert.equal(await pill("note"), 1);
      assert.equal(await pill("issue"), own.length - 1);
      assert.ok(issuesText.includes(`${own.length - 1} issue${own.length === 2 ? "" : "s"}, 1 note`), `the list counts them apart: ${issuesText}`);
      assert.equal(await evaluate(`document.querySelector('[data-notes-heading]')?.textContent`), "Notes · 1");
      assert.equal(await evaluate(`(() => {
        const heading = document.querySelector('[data-notes-heading]');
        const rows = [...heading.parentElement.querySelectorAll('span[title]')];
        const note = rows.find((row) => row.getAttribute("title").includes("never_read"));
        return Boolean(note) && rows.filter((row) => heading.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).length === 1
          && Boolean(heading.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING);
      })()`), true, "only the note is under the Notes heading");
      await screenshot("notes-in-issues-list");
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
      // The details panel takes the graph's right side; the clicked box is centred in what is left
      // (#952). Centred, not wholly inside: in a small window the graph is narrower than the box.
      const offCentre = `(() => { const task = ${box}.getBoundingClientRect(); const graph = ${box}.closest(".react-flow").getBoundingClientRect(); return Math.max(Math.abs((task.left + task.right) - (graph.left + graph.right)), Math.abs((task.top + task.bottom) - (graph.top + graph.bottom))) / 2; })()`;
      await sleep(800);
      await screenshot("clicked-task-in-view");
      const off = Number(await evaluate(offCentre));
      assert.ok(off < 5, `the clicked task is centred, ${off} px off: ${await evaluate(`JSON.stringify([${box}.getBoundingClientRect(), ${box}.closest(".react-flow").getBoundingClientRect()])`)}`);
      await screenshot("not-checked-task");

      // A task with only a note: a "1 note" chip and a Notes section, and the word "issue" nowhere (#1008).
      const noteBox = `document.querySelector('.react-flow__node[data-id$=".tasks.note_only"]')`;
      await evaluate(`${noteBox}.click()`);
      const headings = () => evaluate(`[...document.querySelectorAll('section > div:first-child')].map((el) => el.textContent)`) as Promise<string[]>;
      await waitFor(async () => (await headings()).includes("Notes · 1"), "the task's Notes section");
      assert.ok(!(await headings()).some((heading) => heading.startsWith("Issue Summary")), "no Issue Summary for a task with only a note");
      const chips = (await evaluate(`[...document.querySelectorAll('span.rounded-md.border')].map((el) => el.textContent)`)) as string[];
      assert.ok(chips.includes("1 note"), `the chip says 1 note: ${chips.join(" | ")}`);
      assert.ok(!chips.some((chip) => /issue/i.test(chip)), `no chip calls it an issue: ${chips.join(" | ")}`);
      await screenshot("note-only-task");

      // Only notes left (#1025): fix the bundle's problems on this copy of the fixture, so the
      // unused parameter is the one finding. The header has no issue count, and the graph and
      // the status bar give the same counts.
      writeFileSync(path.join(root, "databricks.yml"), "bundle:\n  name: notes_only\n\ninclude:\n  - resources/*.yml\n");
      writeFileSync(path.join(root, "resources", "job.yml"), [
        "resources:",
        "  jobs:",
        "    nightly:",
        "      name: nightly",
        "      tasks:",
        "        - task_key: note_only",
        "          notebook_task:",
        "            notebook_path: ../src/reads_nothing.py",
        "            base_parameters:",
        "              never_read: \"1\"",
        "",
      ].join("\n"));
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
      const statusText = async () => (await vscode.commands.executeCommand<{ view?: { text: string } }>("databricksBundleInspector.test.statusBar"))?.view?.text ?? "";
      await waitFor(async () => /Bundle: 1 note\b/.test(await statusText()) && !(await statusText()).includes("problem"), "the status bar to count only the note");
      const onlyNotes = (await vscode.commands.executeCommand<{ inspectorIssues: Array<{ kind: string; severity: string }> }>("databricksBundleInspector.test.graphData"))!
        .inspectorIssues;
      assert.deepEqual(onlyNotes.map((issue) => issue.severity), ["info"], `only the note is left: ${JSON.stringify(onlyNotes)}`);
      await waitFor(async () => (await pill("note")) === 1 && (await pill("issue")) === 0, "the header to count one note and no issue");
      assert.equal(await evaluate(`document.querySelector('[data-graph-mode="issues"] [data-issue-count]') === null`), true, "no issue count in the header");
      assert.equal(await evaluate(`document.querySelector('[data-graph-mode="issues"]')?.getAttribute("aria-disabled")`), null, "Issues still finds the note");
      await screenshot("only-notes-header");

      // Names of 100 letters, the longest Databricks takes: the fix wraps as its message does, also
      // with the panel at its narrowest (#1271). Its frame hides what sticks out, so nothing scrolls.
      const longName = (start: string) => `${start}_`.padEnd(100, "customer_transactions_");
      writeFileSync(path.join(root, "resources", "job.yml"), [
        "resources:",
        "  jobs:",
        "    nightly:",
        "      name: nightly",
        "      environments:",
        ...["first", "second"].flatMap((start) => [`        - environment_key: ${longName(start)}`, "          spec:", '            environment_version: "4"']),
        "      tasks:",
        "        - task_key: long_names",
        `          environment_key: ${longName("unknown")}`,
        "          spark_python_task:",
        "            python_file: ../src/reads_nothing.py",
        "",
      ].join("\n"));
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
      const longBox = `document.querySelector('.react-flow__node[data-id$=".tasks.long_names"]')`;
      // The check opens the overview: its job is the way back to the tasks.
      await waitFor(async () => Boolean(await evaluate(`(() => {
        if (${longBox}) return true;
        const s = ${select};
        if (s.value !== "jobs:nightly") { s.value = "jobs:nightly"; s.dispatchEvent(new Event("change", { bubbles: true })); }
        return false;
      })()`)), "the task with long names");
      await evaluate(`${longBox}.click()`);
      await waitFor(async () => Boolean(await evaluate(`document.querySelector("aside")?.textContent.includes(${JSON.stringify(longName("second"))})`)), "the fix that names the environments");
      await evaluate(`document.documentElement.style.setProperty("--side-panel-width", "280px")`);
      const narrow = await evaluate(`(() => {
        const aside = document.querySelector("aside");
        const cut = [...aside.querySelectorAll("section *")].filter((el) => el.textContent.includes("customer_transactions_") && el.scrollWidth > el.clientWidth && getComputedStyle(el).display !== "inline" && getComputedStyle(el).textOverflow !== "ellipsis");
        return { width: Math.round(aside.getBoundingClientRect().width), cut: cut.map((el) => el.className + ": " + (el.scrollWidth - el.clientWidth) + " px") };
      })()`);
      await screenshot("long-names-narrow");
      assert.deepEqual(narrow, { width: 280, cut: [] }, "no name is cut off in the narrowest panel");

      // The Issues list too: its rows wrap, so it never scrolls sideways and no title is cut off.
      const issuesList = `document.querySelector('[aria-label^="Close Issues"]')?.closest("div.absolute")`;
      await evaluate(`document.querySelector('[data-graph-mode="issues"]').click()`);
      await waitFor(async () => Boolean(await evaluate(`${issuesList}?.textContent.includes(${JSON.stringify(longName("second"))})`)), "the Issues list with the long names");
      await screenshot("long-names-issues-list");
      const over = await evaluate(`(() => {
        const list = ${issuesList}.querySelector(".overflow-auto");
        const past = (el) => el.scrollWidth - el.clientWidth;
        return { sideways: past(list), titles: [...list.querySelectorAll("span[title]")].filter((el) => past(el) > 0).map((el) => el.title) };
      })()`);
      assert.deepEqual(over, { sideways: 0, titles: [] }, "no name is cut off in the Issues list");
    });
  });
}
