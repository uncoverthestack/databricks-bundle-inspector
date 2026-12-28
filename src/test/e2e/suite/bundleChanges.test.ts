import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as vscode from "vscode";
import type { ChangesMessage } from "../../../shared/changesMessages.js";
import { connectBrowser, findFrame, panelSizer, STANDARD_PANEL, type Browser, type Frame, type PanelSize, type PanelSizer } from "./browser.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const TAB = "document.querySelector('[data-changes-tab], [data-compare-state]') !== null";
const box = (id: string) => `[data-overview-item="resources.${id}"]`;

function databricksCliAvailable(): boolean {
  try {
    execFileSync("databricks", ["--version"], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * The Bundle Changes tab (#1145) in the real VS Code, on a branch with changes that aren't committed:
 * what opens it, what its links open, and what makes it compare again. What it says and draws is
 * unit tested. Needs the Databricks CLI, and no workspace.
 */
export function bundleChangesSuite() {
  describe("bundle changes (needs a real Databricks CLI)", function () {
    this.timeout(120_000);
    let browser: Browser;
    let frame: Frame;
    let sizer: PanelSizer;
    let root = "";
    const shots = path.resolve(__dirname, "../changes");

    const evaluate = async (expression: string) => {
      const { result, exceptionDetails } = await browser.call("Runtime.evaluate", { expression, contextId: frame.contextId, returnByValue: true, awaitPromise: true }, frame.sessionId);
      assert.ok(!exceptionDetails, `the script must run: ${JSON.stringify(exceptionDetails)}`);
      return result?.value;
    };
    async function until(check: () => Promise<boolean> | boolean, label: string): Promise<void> {
      for (const end = Date.now() + 20_000; Date.now() < end; await sleep(100)) if (await check()) return;
      const text = await evaluate("document.body.innerText").catch(() => "");
      assert.fail(`Timed out waiting for ${label}. The tab says: ${text}`);
    }
    const text = (selector = "body") => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`) as Promise<string>;
    const says = (words: string, selector?: string) => until(async () => (await text(selector)).includes(words), `"${words}" in ${selector ?? "the tab"}`);
    /** What the panel says the bundle is compared with, once no newer comparison is on its way. */
    const comparedWith = (words: string) =>
      until(async () => (await evaluate(`document.querySelector("[data-compared-with]")?.dataset.comparedWith`)) === words && !(await text("[data-changes-panel]")).includes("Comparing again"), `compared with ${words}`);
    /** Waits for it first: a save can start two comparisons, and what the first one drew is gone while the second runs. */
    const click = (selector: string) =>
      until(async () => (await evaluate(`document.querySelector(${JSON.stringify(selector)}) !== null && (document.querySelector(${JSON.stringify(selector)}).click(), true)`)) as boolean, `${selector} to click`);
    /** Picks an entry of one of the header's menus, as a person would. */
    const pick = (menu: string, value: string) =>
      evaluate(`(() => {
        const select = document.querySelector('select[aria-label="${menu}"]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(value)});
        select.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
    const lastSent = async () => (await vscode.commands.executeCommand<ChangesMessage | undefined>("databricksBundleInspector.test.changesMessage"))!;
    const targetShown = async () => {
      const message = await lastSent();
      return message.state === "compared" ? message.target : undefined;
    };
    const attach = async () => {
      let found: Frame | undefined;
      for (const end = Date.now() + 30_000; !found && Date.now() < end; await sleep(200)) found = await findFrame(browser, TAB);
      assert.ok(found, "the tab is on screen");
      frame = found;
    };
    /** VS Code's own window, around the tab. */
    const inWindow = async <T>(use: (sessionId: string) => Promise<T>): Promise<T> => {
      const { targetInfos } = await browser.call("Target.getTargets");
      const page = targetInfos.find((item: any) => item.type === "page" && item.url.includes("workbench"));
      const { sessionId } = await browser.call("Target.attachToTarget", { targetId: page.targetId, flatten: true });
      try {
        return await use(sessionId);
      } finally {
        await browser.call("Target.detachFromTarget", { sessionId });
      }
    };
    const screenshot = (name: string) =>
      inWindow(async (sessionId) => {
        const { data } = await browser.call("Page.captureScreenshot", { format: "png" }, sessionId);
        mkdirSync(shots, { recursive: true });
        writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, "base64"));
      });
    /** The buttons VS Code shows on the Changes row while the pointer is on it. */
    const buttonsOnRow = () =>
      inWindow(async (sessionId) => {
        const inPage = async (expression: string) => (await browser.call("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
        const row = `[...document.querySelectorAll(".monaco-list-row")].find((item) => item.querySelector(".label-name")?.textContent === "Changes")`;
        const at = await inPage(`(() => { const box = ${row}?.getBoundingClientRect(); return box && { x: box.x + 60, y: box.y + box.height / 2 }; })()`);
        assert.ok(at, `the Changes row is on screen, among ${await inPage(`[...document.querySelectorAll(".monaco-list-row")].map((item) => item.textContent).join(" | ")`)}`);
        await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }, sessionId);
        await sleep(300);
        return (await inPage(`[...(${row}?.querySelectorAll(".actions .action-label") ?? [])].filter((button) => button.getBoundingClientRect().width > 0).map((button) => button.getAttribute("aria-label"))`)) as string[];
      });
    /** What a right-click on the Changes row lists. The pointer is on the row after `buttonsOnRow`. */
    const menuOnRow = () =>
      inWindow(async (sessionId) => {
        const inPage = async (expression: string) => (await browser.call("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
        const at = await inPage(`(() => { const box = [...document.querySelectorAll(".monaco-list-row")].find((item) => item.querySelector(".label-name")?.textContent === "Changes").getBoundingClientRect(); return { x: box.x + 60, y: box.y + box.height / 2 }; })()`);
        for (const type of ["mousePressed", "mouseReleased"]) await browser.call("Input.dispatchMouseEvent", { type, ...at, button: "right", clickCount: 1 }, sessionId);
        // VS Code keeps its menu in a shadow root, and has others in the page that aren't on screen.
        const entries = `[document, ...[...document.querySelectorAll("*")].flatMap((item) => item.shadowRoot ?? [])].flatMap((part) => [...part.querySelectorAll(".monaco-menu .action-item:not(.disabled) .action-label:not(.separator)")]).filter((item) => item.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && item.getBoundingClientRect().width > 0).map((item) => item.textContent.trim())`;
        let listed: string[] = [];
        for (const end = Date.now() + 5_000; listed.length === 0 && Date.now() < end; await sleep(100)) listed = await inPage(entries);
        const { data } = await browser.call("Page.captureScreenshot", { format: "png" }, sessionId);
        mkdirSync(shots, { recursive: true });
        writeFileSync(path.join(shots, "row-menu.png"), Buffer.from(data, "base64"));
        for (const type of ["keyDown", "keyUp"]) await browser.call("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
        return listed;
      });
    /** The names of the usage events so far. */
    const telemetryEvents = async () => (await vscode.commands.executeCommand<{ event: string }[]>("databricksBundleInspector.test.telemetryEvents"))!.map(({ event }) => event);
    /** Those sent while Open Graph was on screen in one of the cases. */
    let graphEvents = { from: 0, count: 0 };
    const activeTab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
    /** Waits for the cursor's line: a file can be the active editor before the cursor is on its line (#1197). */
    const cursorOn = (line: RegExp, what: string) =>
      until(() => {
        const editor = vscode.window.activeTextEditor;
        return editor !== undefined && line.test(editor.document.lineAt(editor.selection.active.line).text);
      }, what);
    /** Back to the tab, with no box picked: opening a file leaves an editor over it, and VS Code may rebuild a page it shows again. */
    const backToTab = async (shows = "Compared with") => {
      for (const group of vscode.window.tabGroups.all) await vscode.window.tabGroups.close(group.tabs.filter((tab) => !(tab.input instanceof vscode.TabInputWebview)));
      await attach();
      await evaluate(`document.querySelector('[data-overview-item][aria-pressed="true"]')?.click()`);
      await says(shows, "[data-changes-panel]");
    };
    /** The Changes row, once it says this beside its name. */
    const sidebarRow = async (description: string) => {
      type Row = { description: string; tooltip: string; canPick: boolean };
      let row: Row | undefined;
      for (const end = Date.now() + 30_000; row?.description !== description && Date.now() < end; await sleep(200)) {
        row = (await vscode.commands.executeCommand<{ bundles: { changes: Row }[] }>("databricksBundleInspector.test.sidebar"))!.bundles[0]?.changes;
      }
      assert.equal(row?.description, description);
      return row!;
    };
    /** Picks a branch in VS Code's own list, which `open` brings up. Gives the names in it. */
    const pickInList = async (name: string, open: () => Promise<unknown>, done: () => Promise<unknown>) => {
      const window = vscode.window as { showQuickPick: unknown };
      const original = window.showQuickPick;
      const listed: string[] = [];
      window.showQuickPick = async (items: Promise<vscode.QuickPickItem[]>) => {
        const list = await items;
        listed.push(...list.map(({ label }) => label));
        return list.find(({ label }) => label === name);
      };
      try {
        await open();
        await done();
      } finally {
        window.showQuickPick = original;
      }
      return listed.sort();
    };
    const file = (name: string) => path.join(root, ...name.split("/"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
    /** Changes a file and saves it in VS Code, without an editor over the tab. */
    const edit = async (name: string, before: string, after: string) => {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file(name)));
      // Git on Windows checks the files out with its own line endings.
      const [from, to] = [before, after].map((part) => (document.eol === vscode.EndOfLine.CRLF ? part.replaceAll("\n", "\r\n") : part)) as [string, string];
      const at = document.getText().indexOf(from);
      assert.ok(at >= 0, `${from} is in ${name}`);
      const change = new vscode.WorkspaceEdit();
      change.replace(document.uri, new vscode.Range(document.positionAt(at), document.positionAt(at + from.length)), to);
      await vscode.workspace.applyEdit(change);
      assert.ok(await document.save());
    };

    before(async function () {
      if (!databricksCliAvailable()) this.skip();
      root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:bundle-changes");
      browser = await connectBrowser(process.env.E2E_CDP_PORT);
    });
    after(async () => {
      await sizer?.release().catch(() => undefined);
      browser?.close();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    });

    it("opens nothing by itself, and has a row in the sidebar that names the branch", async () => {
      const row = await sidebarRow("vs trunk");
      assert.deepEqual(row, { description: "vs trunk", tooltip: "Compares this bundle with where your branch left trunk. Click to see what changed.", canPick: true });
      assert.equal(vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs).some(({ input }) => input instanceof vscode.TabInputWebview && input.viewType.includes("bundleChanges")), false);
      await vscode.commands.executeCommand("workbench.view.extension.databricksBundleInspector");
      await sleep(800);
      await screenshot("sidebar");
      // Even with only the branch it is compared with to pick.
      assert.deepEqual(await buttonsOnRow(), ["Compare with Another Branch or Tag"]);
      assert.deepEqual(await menuOnRow(), ["Compare with Another Branch or Tag"]);
    });

    it("the row opens the tab, which draws what changed on the bundle", async () => {
      await vscode.commands.executeCommand("databricksBundleInspector.sidebar.openChanges", { kind: "changes", root });
      await attach();
      sizer = await panelSizer(browser, () => evaluate("({ width: innerWidth, height: innerHeight })") as Promise<PanelSize>);
      await sizer.set({ width: 1280, height: STANDARD_PANEL.height });
      await comparedWith("where your branch left trunk");
      assert.equal(activeTab()?.label, "Bundle Changes");
      const changed = (await evaluate(`[...document.querySelectorAll("[data-change-badge]")].map((badge) => badge.closest("[data-overview-item]")?.dataset.overviewItem).filter(Boolean)`)) as string[];
      assert.ok(changed.includes("resources.jobs.nightly") && changed.includes("resources.schemas.sales"), JSON.stringify(changed));
      assert.match(await text("[data-check-before-deploy]"), /raw_files/, "a volume that goes comes first");
      assert.equal(await text('[data-overview-item="resources.jobs.nightly.job_clusters.main"] [data-change-via]'), "via node_type", "nobody edited the cluster, only its variable");
      await screenshot("tab");
      // Longer names, put in by hand: the marks stay inside the box, and the type is readable or not there.
      for (const name of ["finance_tables_5", "finance_tables_for_the_whole_year"]) {
        const { over, badge, note } = (await evaluate(`(() => {
          const box = document.querySelector(${JSON.stringify(box("volumes.raw_files"))});
          box.querySelector("del").firstChild.data = ${JSON.stringify(name)};
          const badge = box.querySelector("[data-change-tag]") && box.querySelector("[data-change-badge]");
          const words = box.querySelector("[data-box-note]");
          const shown = words.getBoundingClientRect().top < words.parentElement.getBoundingClientRect().bottom;
          return { badge: badge !== null, over: badge.getBoundingClientRect().right - box.getBoundingClientRect().right, note: shown ? words.clientWidth : null };
        })()`)) as { over: number; badge: boolean; note: number | null };
        assert.ok(badge, "the box has both marks");
        await screenshot(`long-name-${name.length}`);
        assert.ok(over < 0, `the marks of ${name} end ${over}px past the box`);
        assert.ok(note === null || note >= 32, `the type of ${name} has ${note}px`);
      }
      await evaluate(`document.querySelector(${JSON.stringify(box("volumes.raw_files"))}).querySelector("del").firstChild.data = "raw_files"`);
    });

    it("each changed line says what happened to it while a real pointer is on it, and never another line's word", async () => {
      // On the line itself, off its sign and off the boxes. Where two lines meet, neither is meant.
      const spots = (await evaluate(`(() => {
        const at = (line, part) => line.getPointAtLength(line.getTotalLength() * part).matrixTransform(line.getScreenCTM());
        const changed = [...document.querySelectorAll("[data-overview-link]")].filter((line) => /warning|added|gone/.test(line.getAttribute("stroke")));
        const canvas = document.querySelector("[data-overview-canvas]");
        return changed.map((line) => {
          const kind = /added/.test(line.getAttribute("stroke")) ? "Added" : /gone/.test(line.getAttribute("stroke")) ? "Removed" : "Still uses the old name sales";
          for (let part = 0.5; part > 0.05; part -= 0.03) {
            for (const { x, y } of [at(line, part), at(line, 1 - part)]) {
              const isFree = canvas.contains(document.elementFromPoint(x, y)) && !document.elementFromPoint(x, y).closest("[data-overview-item], [data-line]");
              if (isFree) return { key: line.dataset.overviewLink, kind, x, y };
            }
          }
          return { key: line.dataset.overviewLink, kind };
        });
      })()`)) as { key: string; kind: string; x?: number; y?: number }[];
      assert.deepEqual([...new Set(spots.map(({ kind }) => kind))].sort(), ["Removed", "Still uses the old name sales"], JSON.stringify(spots));
      const inColumn = spots.find(({ key }) => key === "resources.volumes.exports->resources.schemas.sales");
      assert.ok(inColumn, "the yellow line along the edge of the column");
      for (const { key, kind, x, y } of spots) {
        assert.ok(x !== undefined && y !== undefined, `${key} can be reached`);
        await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, frame.sessionId);
        await until(async () => (await evaluate(`document.querySelector("[data-line-word] text")?.textContent`)) === kind, `${key} says ${kind}`);
        await screenshot(`line-hover-${key.replace(/resources\.\w+\.|\W+/g, "-")}`);
        const cut = await evaluate(`[...document.querySelectorAll("[data-line-word] rect, [data-line-change] rect")].filter((word) => word.getBoundingClientRect().right > document.querySelector("[data-overview-canvas]").getBoundingClientRect().right).length`);
        assert.equal(cut, 0, "the whole word is in view");
        const covered = await evaluate(`(() => {
          const word = document.querySelector("[data-line-word]");
          const { left, right, y, height } = word.querySelector("rect").getBoundingClientRect();
          // The pointer goes through it, so it is made solid to ask what is on top.
          word.style.pointerEvents = "all";
          const on = [left + 6, (left + right) / 2, right - 6].map((x) => word.contains(document.elementFromPoint(x, y + height / 2)));
          word.style.pointerEvents = "";
          return on.includes(false);
        })()`);
        assert.equal(covered, false, "nothing covers the word");
      }
      await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 }, frame.sessionId);
    });

    it("the target menu shows what one target has, and the panel says which one is on show", async () => {
      await pick("Target", "prod");
      await until(async () => (await targetShown()) === "prod", "the changes of prod");
      await says("Target: prod", "[data-changes-panel]");
      await screenshot("target-prod");
      // Many targets in one label, put in by hand: this bundle has two.
      const sideways = await evaluate(`(() => {
        const panel = document.querySelector("[data-changes-panel]");
        const label = panel.querySelector("[data-only-in]");
        const words = label.textContent;
        label.textContent = "differs in preprod, prod, prod_eu, prod_us, staging, test, uat";
        const over = panel.scrollWidth - panel.clientWidth;
        label.textContent = words;
        return over;
      })()`);
      assert.equal(sideways, 0, "a label with many targets wraps");
      await pick("Target", "");
      await until(async () => (await targetShown()) === null, "the structural preview");
      await says("Structural preview", "[data-changes-panel]");
    });

    it("a job opens in the tab, with what changed on its tasks, and a removed task still in its place", async () => {
      await click('[data-overview-open="resources.jobs.nightly"]');
      const task = (name: string) => `.react-flow__node[data-id="resources.jobs.nightly.tasks.${name}"]`;
      await until(async () => (await evaluate(`document.querySelector('${task("load")} [data-change-badge]') !== null`)) as boolean, "the mark on the changed task");
      await screenshot("job");
      await click(task("load"));
      await says("parameter country changed", "[data-change-section]");
      await click(task("export_csv"));
      await says("export_csv", "[data-change-section]");
      assert.equal(await evaluate(`document.querySelector('${task("export_csv")} del')?.textContent`), "export_csv");
      await screenshot("removed-task");
      await click('header button[aria-label="Back to bundle overview"]');
      await until(async () => (await evaluate(`document.querySelector(${JSON.stringify(box("jobs.nightly"))}) !== null`)) as boolean, "the overview again");
    });

    it("in a narrow panel the list goes below the boxes, and nothing is cut off at the side", async () => {
      await evaluate(`document.querySelector('[data-overview-item][aria-pressed="true"]')?.click()`);
      await sizer.set({ width: 420, height: STANDARD_PANEL.height });
      await until(async () => (await evaluate(`document.querySelector("[data-changes-panel]").getBoundingClientRect().left < 5`)) as boolean, "the list below the boxes");
      await screenshot("narrow");
      const cut = await evaluate(`[document.documentElement, document.querySelector("[data-changes-panel]")].map((part) => part.scrollWidth - part.clientWidth)`);
      assert.deepEqual(cut, [0, 0]);
      await sizer.set({ width: 1280, height: STANDARD_PANEL.height });
    });

    it("the side panel's edge can be dragged, and both tabs keep the size (#1271)", async () => {
      const mouse = (type: string, x: number, y: number, clickCount = 0) =>
        browser.call("Input.dispatchMouseEvent", { type, x, y, clickCount, button: type === "mouseMoved" && clickCount === 0 ? "none" : "left", buttons: type === "mouseReleased" || clickCount === 0 ? 0 : 1 }, frame.sessionId);
      const edgeAt = async (side: "width" | "height") => {
        const at = (await evaluate(`(() => {
          const { left, top, width, height } = document.querySelector('[data-panel-edge="${side}"]').getBoundingClientRect();
          // Off the middle: where two edges of the tab meet, either would do.
          const [x, y] = [left + width / 3, top + height / 3];
          return { x, y, isOnTop: document.elementFromPoint(x, y)?.closest("[data-panel-edge]")?.dataset.panelEdge === "${side}" };
        })()`)) as { x: number; y: number; isOnTop: boolean };
        assert.ok(at.isOnTop, `nothing covers the edge: ${JSON.stringify(at)}`);
        return at;
      };
      const drag = async (side: "width" | "height", by: number) => {
        const { x, y } = await edgeAt(side);
        await mouse("mouseMoved", x, y);
        await mouse("mousePressed", x, y, 1);
        for (const part of [0.3, 0.7, 1]) await mouse("mouseMoved", x + (side === "width" ? by * part : 0), y + (side === "height" ? by * part : 0), 1);
        await mouse("mouseReleased", x + (side === "width" ? by : 0), y + (side === "height" ? by : 0), 1);
      };
      const panel = () =>
        evaluate(`(() => {
          const aside = document.querySelector("aside");
          const { width, height } = aside.getBoundingClientRect();
          const lines = [...document.querySelectorAll("[data-overview-link]")];
          const boxes = [...document.querySelectorAll("[data-overview-item]")].map((box) => box.getBoundingClientRect());
          const joins = ({ x }) => boxes.some(({ left, right }) => Math.abs(left - x) < 2 || Math.abs(right - x) < 2);
          return {
            width: Math.round(width),
            height: Math.round(height),
            sideways: Math.max(document.scrollingElement.scrollWidth - innerWidth, aside.scrollWidth - aside.clientWidth),
            narrowestBox: Math.round(Math.min(...boxes.map((box) => box.width))),
            loose: lines.filter((line) => !joins(line.getPointAtLength(0).matrixTransform(line.getScreenCTM()))).length,
          };
        })()`) as Promise<{ width: number; height: number; sideways: number; narrowestBox: number; loose: number }>;
      const has = async (side: "width" | "height", size: number, when: string) => {
        // The lines are drawn again a moment after the boxes moved.
        let now = await panel();
        for (const end = Date.now() + 5_000; (now[side] !== size || now.loose > 0) && Date.now() < end; await sleep(50)) now = await panel();
        assert.deepEqual({ [side]: now[side], loose: now.loose, sideways: now.sideways }, { [side]: size, loose: 0, sideways: 0 }, `the panel ${when}, with every line at its box`);
      };

      await has("width", 320, "at first");
      await drag("width", -160);
      await has("width", 480, "once dragged");
      await screenshot("panel-dragged");
      await drag("width", -900);
      await has("width", 576, "at its widest");
      assert.ok((await panel()).narrowestBox >= 256, `the boxes keep their room: ${JSON.stringify(await panel())}`);
      await screenshot("panel-widest");
      // In a smaller tab it gives way, a click on its edge changes nothing, and in the wide one it is back.
      await sizer.set({ width: 1040, height: STANDARD_PANEL.height });
      await has("width", 336, "in a smaller tab");
      await drag("width", 0);
      await drag("width", -50);
      await sizer.set({ width: 1280, height: STANDARD_PANEL.height });
      await has("width", 576, "in the wide tab again");
      await drag("width", 900);
      await has("width", 280, "at its narrowest");
      const { x, y } = await edgeAt("width");
      for (const count of [1, 2]) for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, x, y, count);
      await has("width", 320, "after a double-click");
      assert.equal(await evaluate("getSelection().toString()"), "", "none of it selects text");
      await evaluate(`document.querySelector('[data-panel-edge="width"]').focus()`);
      for (const key of ["ArrowLeft", "ArrowLeft", "ArrowRight"]) for (const type of ["rawKeyDown", "keyUp"]) await browser.call("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: key === "ArrowLeft" ? 37 : 39 }, frame.sessionId);
      await has("width", 340, "after the arrow keys");

      // Under the boxes it has a height of its own, and all of the width.
      await sizer.set({ width: 700, height: STANDARD_PANEL.height });
      await until(async () => (await panel()).width === 700, "the panel below the boxes");
      const { height } = await panel();
      await drag("height", -100);
      await has("height", height + 100, "once dragged up");
      await screenshot("panel-higher");
      await drag("height", 600);
      await has("height", 120, "at its lowest");
      await sizer.set({ width: 1280, height: STANDARD_PANEL.height });
      await has("width", 340, "beside the boxes again");

      // The details of a task: another panel, the same width, and the graph follows it.
      await click('[data-overview-open="resources.jobs.nightly"]');
      const load = '.react-flow__node[data-id="resources.jobs.nightly.tasks.load"]';
      await click(load);
      await has("width", 340, "for a task");
      const offMiddle = async () =>
        Number(await evaluate(`(() => { const [task, graph] = ['${load}', ".react-flow"].map((part) => document.querySelector(part).getBoundingClientRect()); return Math.round(Math.abs(task.left + task.width / 2 - graph.left - graph.width / 2)); })()`));
      await until(async () => (await offMiddle()) <= 2, "the task in the middle");
      await drag("width", -200);
      await has("width", 540, "for a task once dragged");
      await until(async () => (await offMiddle()) <= 2, "the task in the middle of what is left");
      await screenshot("panel-task");
      // The user moves the graph: from then on it stays where it was put.
      const pane = (await evaluate(`(() => { const { left, top } = document.querySelector(".react-flow__pane").getBoundingClientRect(); return { x: left + 30, y: top + 60 }; })()`)) as { x: number; y: number };
      await mouse("mouseMoved", pane.x, pane.y);
      await mouse("mousePressed", pane.x, pane.y, 1);
      for (const part of [40, 90, 130]) await mouse("mouseMoved", pane.x + part, pane.y, 1);
      await mouse("mouseReleased", pane.x + 130, pane.y, 1);
      const taskAt = () => evaluate(`Math.round(document.querySelector('${load}').getBoundingClientRect().left)`);
      await sleep(500);
      const moved = await taskAt();
      assert.ok((await offMiddle()) > 60, "the graph was moved");
      assert.equal(await evaluate(`document.querySelector("aside") !== null`), true, "the task is still selected");
      await drag("width", 100);
      await has("width", 440, "for a task dragged back");
      await sleep(600);
      assert.equal(await taskAt(), moved, "the graph stays where the user moved it");
      await click('header button[aria-label="Back to bundle overview"]');

      // The other tab has it too, both ways, and so does a tab that is opened later.
      const inTab = async (command: string, isTab: string, ...args: unknown[]) => {
        await vscode.commands.executeCommand(command, ...args);
        let found: Frame | undefined;
        for (const end = Date.now() + 30_000; !found && Date.now() < end; await sleep(200)) found = await findFrame(browser, isTab);
        assert.ok(found, `${command} is on screen`);
        frame = found;
      };
      const graph = () => inTab("databricksBundleInspector.inspectBundle", "document.querySelector('[data-bundle-settings-panel]') !== null", vscode.Uri.file(file("databricks.yml")));
      // A tab just opened says that it compares, and has no panel until it has.
      const changes = () => inTab("databricksBundleInspector.sidebar.openChanges", `${TAB} && document.querySelector("aside") !== null`, { kind: "changes", root });
      const before = (await telemetryEvents()).length;
      await graph();
      await has("width", 440, "in Open Graph");
      await screenshot("panel-graph");
      await drag("width", 40);
      await has("width", 400, "dragged in Open Graph");
      await changes();
      await has("width", 400, "in Bundle Changes");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await changes();
      await has("width", 400, "in a new tab");
      const again = await edgeAt("width");
      for (const count of [1, 2]) for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, again.x, again.y, count);
      await has("width", 320, "after a double-click in the new tab");
      // Open Graph reports its check, as always. A drag reports nothing.
      const sent = (await telemetryEvents()).slice(before);
      graphEvents = { from: before, count: sent.length };
      assert.deepEqual(sent.filter((event) => !["inspect_bundle", "resource_in_bundle", "bundle_progress"].includes(event)), []);
    });

    it("a changed line opens where it is set now, and a removed one in the old version, read-only", async () => {
      await click(box("schemas.sales"));
      await says("sales_v2", "[data-change-section]");
      await click("[data-change-section] [data-change-line]");
      await until(() => vscode.window.activeTextEditor?.document.uri.scheme === "file", "the file");
      await cursorOn(/^ +schema(_name)?: sales$/, "the cursor on a line that still has the old name");

      await backToTab();
      await click(box("volumes.raw_files"));
      await click("[data-change-section] [data-change-line]");
      await until(() => vscode.window.activeTextEditor?.document.uri.scheme === "dbi-old-version", "the old file");
      const old = vscode.window.activeTextEditor!;
      await cursorOn(/^ +raw_files:$/, "the cursor on the removed volume");
      assert.equal(old.document.languageId, "yaml");
      assert.equal(activeTab()?.label, "data.yml (old version)");
      assert.equal(vscode.workspace.fs.isWritableFileSystem("dbi-old-version"), false);
      await screenshot("old-version");
      await backToTab();
    });

    it("a changed file opens as a diff before any box is picked", async () => {
      await says("resources/jobs.yml", "[data-changed-files]");
      await screenshot("changed-files");
      await click('[data-changed-files] [data-open-diff="resources/jobs.yml"]');
      await until(() => activeTab()?.input instanceof vscode.TabInputTextDiff, "the diff");
      assert.equal(activeTab()!.label, "jobs.yml (old version ↔ now)");
      await backToTab();
    });

    it("Open diff shows both versions side by side, a notebook as a notebook", async () => {
      await click(box("jobs.nightly"));
      await until(async () => (await text("[data-change-section]")) !== "", "what changed in the job");
      await screenshot("open-diff-of-a-box");
      await click('[data-open-diff="resources/jobs.yml"]');
      await until(() => activeTab()?.input instanceof vscode.TabInputTextDiff, "the diff");
      const { original, modified } = activeTab()!.input as vscode.TabInputTextDiff;
      assert.deepEqual([original.scheme, modified.scheme], ["dbi-old-version", "file"]);
      assert.equal(activeTab()!.label, "jobs.yml (old version ↔ now)");
      await sleep(800);
      await screenshot("diff");
      await backToTab();
      // The notebook of a task: on its job, on the task, and once in the list of files.
      await click(box("jobs.weekly_summary"));
      await says("src/summary.ipynb changed", "[data-change-section]");
      assert.equal(await evaluate(`document.querySelector("[data-change-section] [data-line-count]").getAttribute("aria-label")`), "1 line added, 1 removed");
      await screenshot("changed-notebook");
      await click('[data-change-section] [data-open-diff="src/summary.ipynb"]');
      await until(() => activeTab()?.input instanceof vscode.TabInputNotebookDiff, "the notebook diff");
      await sleep(800);
      await screenshot("notebook-diff");
      await backToTab();
      await click('[data-overview-open="resources.jobs.weekly_summary"]');
      const summary = '.react-flow__node[data-id="resources.jobs.weekly_summary.tasks.summary"]';
      await until(async () => (await evaluate(`document.querySelector('${summary} [data-change-badge]') !== null`)) as boolean, "the mark on the task");
      assert.equal(await evaluate('document.querySelectorAll(".react-flow__node [data-change-badge]").length'), 1, "the other task has no mark");
      await click(summary);
      await says("src/summary.ipynb changed", "[data-change-section]");
      await screenshot("changed-notebook-task");
      await click('header button[aria-label="Back to bundle overview"]');
      await until(async () => (await evaluate(`document.querySelector(${JSON.stringify(box("jobs.nightly"))}) !== null`)) as boolean, "the overview again");
      await backToTab();

      // Gone together with its task: no change of its own, and still there to look at.
      await says("src/export_csv.py", "[data-changed-files]");
      await click('[data-changed-files] [data-open-diff="src/export_csv.py"]');
      await until(() => vscode.window.activeTextEditor?.document.uri.scheme === "dbi-old-version", "the removed file");
      assert.equal(activeTab()?.label, "export_csv.py (old version)");
      await backToTab();
    });

    it("a save compares again and keeps the view, and an error keeps the last comparison", async () => {
      await edit("resources/data.yml", "sales_v2", "sales_v3");
      await says("sales_v3");
      await edit("resources/data.yml", "schemas:", "schemas: [");
      await says("Still showing the last comparison.");
      await says("sales_v3", "[data-changes-panel]");
      await screenshot("error-row");
      await click('[data-compare-state="cannotCompare"] button');
      await until(() => vscode.window.activeTextEditor?.document.fileName === file("resources/data.yml"), "the file with the error");
      await backToTab();
      await edit("resources/data.yml", "schemas: [", "schemas:");
      await until(async () => !(await text()).includes("Still showing"), "the comparison to work again");
      await comparedWith("where your branch left trunk");
    });

    it("with no Git on the PATH, it uses the one VS Code found (#1334)", async function () {
      // There VS Code runs `git` from the PATH itself, unless its git.path setting names one.
      if (process.platform === "linux") this.skip();
      const pathBefore = process.env.PATH;
      process.env.PATH = path.join(os.tmpdir(), "no-such-folder");
      try {
        await edit("resources/data.yml", "sales_v3", "sales_v4");
        await says("sales_v4", "[data-changes-panel]");
        await comparedWith("where your branch left trunk");
      } finally {
        process.env.PATH = pathBefore;
        // Also after a failure: the tests below start from this text.
        await edit("resources/data.yml", "sales_v4", "sales_v3");
      }
      await says("sales_v3", "[data-changes-panel]");
    });

    it("a change to the bundle's own settings opens its line and what uses it, and says when a deploy may create a second copy", async () => {
      const setting = (name: string) => `[data-bundle-setting="${name}"]`;
      const variable = setting("variable node_type");
      assert.match(await text(variable), /i3\.xlarge → i4i\.xlarge[^]*Used by 1 resource/);
      await click(`${variable} [data-change-line]`);
      await cursorOn(/default: i4i\.xlarge/, "the variable's value in the editor");
      await backToTab();
      await click('[data-change-kind="settings"]');
      assert.equal(await evaluate('document.querySelectorAll("[data-changes-panel] [data-changed-resource]").length'), 0, "no change of another kind is listed");
      await screenshot("settings-kind");
      await click(`${variable} [data-used-by] button`);
      await says("From the variable node_type", "[data-change-section]");
      await click("[data-overview-back-to-bundle]");
      await click('[data-change-kind="all"]');
      const [before, after] = ["bundle:\n  name: shop\n", "bundle:\n  name: shop\n\nworkspace:\n  root_path: /Shared/shop\n"];
      await edit("databricks.yml", before, after);
      await says("A deploy may create a second copy.", setting("workspace.root_path"));
      await evaluate(`document.querySelector('${setting("workspace.root_path")}').scrollIntoView({ block: "center" })`);
      await screenshot("second-copy");
      await edit("databricks.yml", after, before);
      await until(async () => (await evaluate(`document.querySelector('${setting("workspace.root_path")}') === null`)) as boolean, "the setting to be as it was");
    });

    it("with more than ten resources, each is one line that opens its box, and the list stays open", async () => {
      const schemas = Array.from({ length: 14 }, (_, index) => `    extra_${index}:\n      catalog_name: shop\n      name: extra_${index}\n`).join("");
      const code = Array.from({ length: 9 }, (_, index) => file(`src/more_${index}.py`));
      for (const name of code) writeFileSync(name, "print(1)\n");
      await edit("resources/data.yml", "schemas:\n", `schemas:\n${schemas}`);
      await until(async () => (await evaluate('document.querySelector("[data-short-list]") !== null')) as boolean, "the short list");
      const codeFiles = () => evaluate('document.querySelectorAll("[data-not-compared] [data-changed-file]").length');
      await says("9 code files changed that no resource names. Code that runs may still use them:", "[data-not-compared]");
      assert.equal(await codeFiles(), 5);
      await click("[data-not-compared] [data-more]");
      await until(async () => ((await codeFiles()) as number) === 9, "every code file");
      await screenshot("every-code-file");
      await click("[data-not-compared] [data-more]");
      await until(async () => (await codeFiles()) === 5, "the first code files");
      const lines = () => evaluate('document.querySelectorAll("[data-short-list] [data-changed-resource]").length');
      assert.equal(await lines(), 10);
      await click("[data-more-lines]");
      await until(async () => ((await lines()) as number) > 14, "every line");
      await screenshot("short-list");
      const all = await lines();
      await click('[data-short-list] [data-changed-resource="resources.jobs.nightly"]');
      await until(async () => (await text("[data-change-section]")).includes("country"), "what changed in the job");
      const back = "[data-overview-back-to-bundle]";
      const sizeOf = async (selector: string) => Number.parseFloat((await evaluate(`getComputedStyle(document.querySelector('${selector}')).fontSize`)) as string);
      assert.equal(await evaluate(`document.querySelector('${back}').title`), "Back to all changes");
      assert.ok((await sizeOf(back)) > (await sizeOf("[data-change-section] [data-change-line]")), "the way back is larger than the links below it");
      await screenshot("way-back");
      await click(back);
      await until(async () => (await lines()) === all, "the list as it was");
      assert.equal(await sizeOf("[data-go-to-target]"), await sizeOf("[data-more]"), "Show in prod is as large as and 3 more");
      for (const name of code) rmSync(name);
      await edit("resources/data.yml", `schemas:\n${schemas}`, "schemas:\n");
      await until(async () => (await evaluate('document.querySelector("[data-short-list]") === null')) as boolean, "every change written out again");
    });

    it("a commit made elsewhere is seen: nothing is left to compare with the last commit", async () => {
      await pick("Compare with", "lastCommit");
      await comparedWith("your last commit");
      await says("sales_v3", "[data-changes-panel]");
      git("add", "-A");
      git("commit", "-qm", "work");
      await says("No settings changed", "[data-changes-panel]");
      await screenshot("nothing-changed");
    });

    it("one edited variable is one warning that names every resource, and stays open while one is looked at", async () => {
      const schemas = Array.from({ length: 12 }, (_, index) => `    extra_${index}:\n      catalog_name: \${var.catalog}\n      name: extra_${index}\n`).join("");
      await edit("databricks.yml", "variables:\n", "variables:\n  catalog:\n    default: shop\n");
      await edit("resources/data.yml", "schemas:\n", `schemas:\n${schemas}`);
      git("commit", "-qam", "schemas");
      await says("No settings changed", "[data-changes-panel]");
      await edit("databricks.yml", "default: shop", "default: store");
      await says("The next deploy may delete and recreate 12 schemas. Everything in them may be lost.", "[data-joined-check]");
      const names = () => evaluate('document.querySelectorAll("[data-joined-check] [data-changed-resource]").length');
      assert.equal(await names(), 10);
      assert.equal(await evaluate('document.querySelectorAll("[data-changes-panel] [data-change-card]").length'), 0);
      await screenshot("joined-warning");
      await click("[data-more-names]");
      await until(async () => (await names()) === 12, "every name");
      await click('[data-joined-check] [data-changed-resource="resources.schemas.extra_11"]');
      await until(async () => (await text("[data-change-section]")).includes("delete and recreate this schema"), "the warning on the schema's own box");
      await click(box("schemas.extra_11"));
      await until(async () => (await names()) === 12, "every name again");
      await edit("resources/data.yml", `schemas:\n${schemas}`, "schemas:\n");
      await edit("databricks.yml", "variables:\n  catalog:\n    default: store\n", "variables:\n");
      git("commit", "-qam", "no schemas");
      await says("No settings changed", "[data-changes-panel]");
    });

    it("another branch is picked from VS Code's own list, by its name", async () => {
      git("branch", "other", "trunk");
      const sharedWithOther = () => comparedWith("the last commit shared with other");
      assert.deepEqual(await pickInList("other", () => pick("Compare with", "another"), sharedWithOther), ["other", "trunk"]);
      await says("sales_v3", "[data-changes-panel]");
      await sidebarRow("vs other");
      await pick("Compare with", "start");
      await comparedWith("where your branch left trunk");
      await sidebarRow("vs trunk");
      // The menu in the tab has it by name now, and the row in the sidebar has a button for the same list.
      await pick("Compare with", "offered:other");
      await sharedWithOther();
      const compareWith = async () => vscode.commands.executeCommand("databricksBundleInspector.sidebar.compareWith", { kind: "changes", root });
      await pickInList("trunk", compareWith, () => comparedWith("where your branch left trunk"));
      assert.equal((await sidebarRow("vs trunk")).canPick, true);
    });

    it("what is ahead on the picked branch is shown in the tab, read-only, and nothing is switched for it", async () => {
      git("checkout", "-q", "trunk");
      // It was picked on feature, so the two trade places.
      await comparedWith("the last commit shared with feature");
      await pick("Compare with", "start");
      await comparedWith("your last commit");
      await pick("Compare with", "offered:feature");
      await comparedWith("the last commit shared with feature");
      await says("No settings changed on trunk.", "[data-changes-panel]");
      assert.match(await text("[data-is-ahead]"), /^feature is \d+ commits? ahead for this bundle\.\s+Show what's ahead ›$/);
      await sidebarRow("vs feature");
      await screenshot("nothing-here-but-ahead");
      const files = git("status", "--porcelain");

      await click("[data-show-ahead]");
      await until(async () => (await text("[data-ahead-strip]")).replace(/\s+/g, " ").includes("Ahead on feature, not on trunk yet"), "whose changes these are");
      await comparedWith("the last commit shared with trunk");
      await says("sales_v3", "[data-changes-panel]");
      await screenshot("ahead");
      await click(box("schemas.sales"));
      await click('[data-change-section] [data-change-line="new"]');
      await cursorOn(/schema: sales$/, "the first line that still uses the old name, as feature has it");
      const { document } = vscode.window.activeTextEditor!;
      assert.deepEqual([document.uri.scheme, activeTab()?.label, document.getText().includes("sales_v3")], ["dbi-old-version", "data.yml (feature)", true]);
      assert.ok(!readFileSync(file("resources/data.yml"), "utf8").includes("sales_v3"), "the file on disk is trunk's");
      await screenshot("ahead-file");
      await backToTab("Looking at");
      assert.deepEqual([git("branch", "--show-current"), git("status", "--porcelain")], ["trunk", files]);

      // A save here changes nothing on that branch.
      await edit("resources/data.yml", "schemas:\n", "schemas:\n  # Saved.\n");
      await sleep(1_500);
      assert.equal((await lastSent()).state, "compared");
      await says("sales_v3", "[data-changes-panel]");
      git("checkout", "-q", "--", ".");

      await click("[data-back-to-own]");
      await says("No settings changed on trunk.", "[data-changes-panel]");
      await comparedWith("the last commit shared with feature");
      assert.equal(await evaluate('document.querySelector("[data-ahead-strip]") === null'), true);
      // The row in the sidebar leads to your own changes too.
      await click("[data-show-ahead]");
      await says("sales_v3", "[data-changes-panel]");
      await vscode.commands.executeCommand("databricksBundleInspector.sidebar.openChanges", { kind: "changes", root });
      await says("No settings changed on trunk.", "[data-changes-panel]");
    });

    it("with a tag checked out, or a commit, the panel says so and still leads to a branch", async () => {
      const youAreOn = (name: string) => until(async () => (await text("[data-you-are-on]")) === name, `You are on ${name}`);
      git("tag", "v1.0.2", "trunk");
      git("checkout", "-q", "v1.0.2");
      await youAreOn("v1.0.2");
      await comparedWith("the last commit shared with feature");
      await says("no branch", "[data-changes-panel]");
      await says("No settings changed on v1.0.2.", "[data-changes-panel]");
      await screenshot("on-a-tag");
      await click("[data-show-ahead]");
      await until(async () => (await text("[data-ahead-strip]")).replace(/\s+/g, " ").includes("Ahead on feature, not on v1.0.2 yet"), "whose changes these are");
      await says("sales_v3", "[data-changes-panel]");
      await screenshot("ahead-of-a-tag");
      await click("[data-back-to-own]");
      await says("No settings changed on v1.0.2.", "[data-changes-panel]");

      // A name that fills the line is cut, and what stands beside it stays in the panel.
      const long = `release-${"x".repeat(92)}`;
      git("tag", long, "trunk");
      git("checkout", "-q", "trunk");
      git("checkout", "-q", long);
      await youAreOn(long);
      const past = await evaluate(`(() => {
        const button = document.querySelector("[data-you-are-on]");
        return button.nextElementSibling.getBoundingClientRect().right - button.closest("dl").getBoundingClientRect().right;
      })()`);
      assert.ok(past <= 0.5, `"no branch" ends ${past}px past the panel's text`);
      await screenshot("on-a-long-tag");

      git("checkout", "-q", "trunk");
      git("tag", "-d", "v1.0.2", long);
      await youAreOn("trunk");
      git("checkout", "-q", "--detach");
      await youAreOn(git("rev-parse", "--short=7", "HEAD"));
      await screenshot("on-a-commit");
      git("checkout", "-q", "trunk");
      await youAreOn("trunk");
      await says("No settings changed on trunk.", "[data-changes-panel]");
    });

    it("a tag is picked as a branch is, shows what is ahead on it, and checked out itself trades places", async () => {
      const long = `release-${"x".repeat(92)}`;
      git("tag", "v1.0.0", "trunk");
      git("tag", "-a", "v1.1.0", "-m", "Release", "feature");
      git("tag", long, "feature");
      const sharedWith = (name: string) => () => comparedWith(`the last commit shared with ${name}`);
      const openList = () => click("[data-compared-with]");
      assert.deepEqual(await pickInList("v1.1.0", openList, sharedWith("v1.1.0")), ["feature", "other", long, "v1.0.0", "v1.1.0"]);
      await says("No settings changed on trunk.", "[data-changes-panel]");
      assert.match(await text("[data-is-ahead]"), /^v1\.1\.0 is \d+ commits? ahead for this bundle\.\s+Show what's ahead ›$/);
      const hasTagIcon = (selector: string) => evaluate(`document.querySelector('${selector} .lucide-tag') !== null`);
      assert.deepEqual([await hasTagIcon("[data-compared-with]"), await hasTagIcon("[data-is-ahead]"), await hasTagIcon("[data-you-are-on]")], [true, true, false]);
      await sidebarRow("vs v1.1.0");
      await screenshot("against-a-tag");
      await click("[data-show-ahead]");
      await until(async () => (await text("[data-ahead-strip]")).replace(/\s+/g, " ").includes("Ahead on v1.1.0, not on trunk yet"), "whose changes these are");
      await says("sales_v3", "[data-changes-panel]");
      await screenshot("ahead-on-a-tag");
      await click("[data-back-to-own]");
      await says("No settings changed on trunk.", "[data-changes-panel]");

      git("checkout", "-q", "v1.1.0");
      await sharedWith("trunk")();
      await says("sales_v3", "[data-changes-panel]");
      assert.deepEqual([await text("[data-you-are-on]"), await text("[data-compared-with]"), await hasTagIcon("[data-compared-with]")], ["v1.1.0", "trunk", false]);
      await sidebarRow("vs trunk");
      git("checkout", "-q", "trunk");
      await sharedWith("v1.1.0")();
      await sidebarRow("vs v1.1.0");

      // A tag on the commit you are on has nothing to show, and one with a long name stays in the panel.
      await pickInList("v1.0.0", openList, sharedWith("v1.0.0"));
      await says("No settings changed.", "[data-changes-panel]");
      await pickInList(long, openList, sharedWith(long));
      await says("No settings changed on trunk.", "[data-changes-panel]");
      const past = await evaluate(`(() => {
        const panel = document.querySelector("[data-compared-with]").closest("dl").getBoundingClientRect().right;
        return Math.max(...[...document.querySelectorAll("[data-compared-with], [data-is-ahead] *")].map((item) => item.getBoundingClientRect().right - panel));
      })()`);
      assert.ok((past as number) <= 0.5, `the tag's name ends ${past}px past the panel's text`);
      await screenshot("against-a-long-tag");

      // One that is deleted while it is compared is called a tag.
      git("tag", "-d", long);
      await says(`Tag ${long} was not found.`);
      await pick("Compare with", "offered:feature");
      await sharedWith("feature")();
      git("tag", "-d", "v1.0.0", "v1.1.0");
      await says("No settings changed on trunk.", "[data-changes-panel]");
    });

    it("the branch you are on opens VS Code's own list, and after a switch to the picked branch the two trade places", async () => {
      await inWindow(async (sessionId) => {
        const inPage = async (expression: string) => (await browser.call("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;
        const list = `[...document.querySelectorAll(".quick-input-widget")].find((item) => item.checkVisibility())`;
        const listed = `[...(${list}?.querySelectorAll(".monaco-list-row .label-name") ?? [])].map((item) => item.textContent.trim())`;
        // VS Code closes its list when the tab takes the focus, which the row in the sidebar gave it a
        // moment ago: a slow machine does so after the list opened. Then it is clicked again.
        const hasFeature = async () => ((await inPage(listed)) as string[]).some((name) => name.endsWith("feature"));
        let isListed = false;
        for (let clicks = 0; !isListed && clicks < 4; clicks += 1) {
          await click("[data-you-are-on]");
          for (const end = Date.now() + 5_000; !isListed && Date.now() < end; await sleep(100)) isListed = (await hasFeature()) && (await sleep(500), await hasFeature());
        }
        const said = `[...document.querySelectorAll(".notification-list-item-message")].map((item) => item.textContent)`;
        assert.ok(isListed, `VS Code's list of branches has feature: ${JSON.stringify({ listed: await inPage(listed), isOpen: await inPage(`${list} !== undefined`), said: await inPage(said) })}`);
        const { data } = await browser.call("Page.captureScreenshot", { format: "png" }, sessionId);
        writeFileSync(path.join(shots, "switch-list.png"), Buffer.from(data, "base64"));
        await browser.call("Input.insertText", { text: "feature" }, sessionId);
        await until(async () => ((await inPage(listed)) as string[])[0]?.endsWith("feature") === true, "feature first in it");
        for (const type of ["keyDown", "keyUp"]) await browser.call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sessionId);
      });
      await until(() => git("branch", "--show-current") === "feature", "the switch");
      await comparedWith("where your branch left trunk");
      await says("sales_v3", "[data-changes-panel]");
      assert.deepEqual([await text("[data-you-are-on]"), await text("[data-compared-with]")], ["feature", "trunk"]);
      assert.equal(await evaluate('document.querySelector("[data-is-ahead]") === null'), true);
      await sidebarRow("vs trunk");
      await screenshot("switched");

      git("checkout", "-q", "other");
      await comparedWith("the last commit shared with feature");
      assert.deepEqual([await text("[data-you-are-on]"), await text("[data-compared-with]")], ["other", "feature"]);
      await sidebarRow("vs feature");
      git("checkout", "-q", "feature");
      await comparedWith("the last commit shared with other");
      await says("sales_v3", "[data-changes-panel]");
      await sidebarRow("vs other");
      git("checkout", "-q", "other");
      await comparedWith("the last commit shared with feature");
      // The other name opens the list of branches to compare with.
      await pickInList("trunk", () => click("[data-compared-with]"), () => comparedWith("where your branch left trunk"));
      await sidebarRow("vs trunk");
      await pick("Compare with", "start");
      git("checkout", "-q", "feature");
      await says("sales_v3", "[data-changes-panel]");
    });

    it("on the branch the others are made from, the last commit is what it is compared with", async () => {
      git("checkout", "-q", "trunk");
      await comparedWith("your last commit");
      await says("No settings changed", "[data-changes-panel]");
      await screenshot("on-trunk");
      git("checkout", "-q", "feature");
      await comparedWith("where your branch left trunk");
      await says("sales_v3", "[data-changes-panel]");
    });

    it("without a main or master, and no record of where the branch is from, it asks for one and keeps it", async () => {
      git("reflog", "expire", "--expire=now", "--all");
      await pick("Compare with", "start");
      await says("Pick a branch to compare with.");
      await says("This repository has no main or master branch.");
      assert.equal(await evaluate(`document.querySelector("[data-changes-panel]") === null`), true, "the comparison with a branch that is no longer known is gone");
      assert.equal(await evaluate(`document.querySelector('select[aria-label="Compare with"]').selectedOptions[0].textContent`), "Pick a branch");
      await sidebarRow("pick a branch");
      assert.deepEqual(await buttonsOnRow(), ["Compare with Another Branch or Tag"]);
      await screenshot("pick-a-branch");
      await click('[data-compare-with-branch="trunk"]');
      await comparedWith("the last commit shared with trunk");
      await says("sales_v3", "[data-changes-panel]");
      await sidebarRow("vs trunk");
      // Closed and opened again, it is still that one.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("databricksBundleInspector.sidebar.openChanges", { kind: "changes", root });
      await attach();
      await comparedWith("the last commit shared with trunk");
      await screenshot("remembered");
    });

    it("Copy changes copies what is in view, or the report on the whole bundle, as Markdown", async () => {
      const previous = await vscode.env.clipboard.readText();
      const copy = async (item: string, start: string) => {
        await vscode.env.clipboard.writeText("");
        await click('header button[aria-label="Copy changes"]');
        await until(async () => (await evaluate(`document.querySelectorAll('header [role="menuitem"]').length`)) === 2, "the menu");
        await screenshot(`copy-${item}`);
        await click(`header [role="menuitem"]:nth-child(${item === "summary" ? 1 : 2})`);
        await until(async () => (await vscode.env.clipboard.readText()).startsWith(start), `the copied ${item}`);
        assert.equal(await evaluate(`document.querySelectorAll('header [role="menuitem"]').length`), 0, "the menu closes");
        return vscode.env.clipboard.readText();
      };
      try {
        const summary = await copy("summary", "**Changes in ");
        assert.match(summary, /~~\S+~~ → sales_v3 \(`[\w./]+:\d+`\)/);
        const report = await copy("report", "## Bundle changes: ");
        assert.match(report, /sales_v3 \(`[\w./]+:\d+`\)/);
        assert.match(report, /Databricks Bundle Inspector \d+\.\d+\.\d+, Databricks CLI v\d/);
      } finally {
        await vscode.env.clipboard.writeText(previous);
      }
    });

    it("is drawn in every kind of theme", async () => {
      const settings = vscode.workspace.getConfiguration("workbench");
      await vscode.commands.executeCommand("notifications.clearAll");
      try {
        for (const theme of ["Default Light Modern", "Default High Contrast", "Default High Contrast Light"]) {
          await settings.update("colorTheme", theme, vscode.ConfigurationTarget.Global);
          await sleep(1_500);
          assert.ok(((await evaluate(`document.querySelectorAll("[data-change-badge]").length`)) as number) > 0, theme);
          await screenshot(theme.toLowerCase().replaceAll(" ", "-"));
        }
      } finally {
        await settings.update("colorTheme", undefined, vscode.ConfigurationTarget.Global);
      }
    });

    it("opens from the Command Palette, and says so when the folder has no Git repository", async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("databricksBundleInspector.openChanges");
      await attach();
      await says("sales_v3", "[data-changes-panel]");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      // Without this file Git sees no repository here.
      renameSync(file(".git/HEAD"), file(".git/HEAD-away"));
      try {
        await vscode.commands.executeCommand("databricksBundleInspector.openChanges");
        await attach();
        await says("Git couldn't read this folder.");
        await says("Comparing needs Git, and the bundle in a Git repository.");
        assert.equal(await evaluate(`document.querySelector("[data-changes-panel]") === null`), true, "nothing is said to be unchanged");
        await screenshot("no-git");
      } finally {
        renameSync(file(".git/HEAD-away"), file(".git/HEAD"));
      }
    });

    it("writes nothing in the repository, and reports nothing", async () => {
      const events = await telemetryEvents();
      // Without the case that had Open Graph on screen.
      events.splice(graphEvents.from, graphEvents.count);
      assert.deepEqual(events.filter((event) => !["extension_activated", "bundle_progress", "sidebar_opened"].includes(event)), []);
      assert.equal(git("status", "--porcelain"), "");
      assert.match(readFileSync(file("resources/data.yml"), "utf8"), /sales_v3/);
    });
  });
}
