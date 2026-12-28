import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import { connectBrowser, panelSizer, STANDARD_PANEL, type Browser, type PanelSize, type PanelSizer } from "./browser.js";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

const CLUSTER = "resources.clusters.shared_etl";
const SCOPE = "resources.secret_scopes.app_secrets";

/** What the overview shows: its boxes, which are faded, its lines, and the open details. */
const READ = `(() => {
  const boxes = [...document.querySelectorAll("[data-overview-item]")].map((box) => ({
    id: box.dataset.overviewItem,
    pressed: box.getAttribute("aria-pressed") === "true",
    faded: box.dataset.dimmed === "true",
    icon: box.querySelector("[data-type-dot]")?.dataset.typeIcon ?? "dot",
    iconSize: Math.round(box.querySelector("[data-type-dot]")?.getBoundingClientRect().width ?? 0),
  }));
  return {
    boxes,
    links: [...document.querySelectorAll("[data-overview-link]")].map((link) => link.dataset.overviewLink),
    unchecked: [...document.querySelectorAll("[data-overview-group][data-unchecked]")].map((group) => group.dataset.overviewGroup),
    details: document.querySelector("[data-overview-details]")?.dataset.overviewDetails ?? null,
  };
})()`;

/**
 * A bundle with no job and no pipeline opens on the bundle overview. Checked in the real
 * panel because the lines are measured from the boxes on screen.
 */
export function overviewSuite() {
  describe("bundle overview", function () {
    this.timeout(120_000);
    let browser: Browser;
    let sessionId = "";
    let contextId = 0;
    let sizer: PanelSizer;
    const shots = path.resolve(__dirname, "../overview");

    const evaluate = async (expression: string) => {
      const result = await browser.call("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true }, sessionId);
      assert.ok(!result.exceptionDetails, `overview script must run: ${JSON.stringify(result.exceptionDetails)}`);
      return result.result?.value;
    };
    const evaluateWithArgs = (code: string, values: unknown[]) => browser.callFunction(code, values, sessionId, contextId);
    type Logged = { event: string; properties: Record<string, unknown> };
    const logged = async () =>
      (await vscode.commands.executeCommand<Logged[]>("databricksBundleInspector.test.telemetryEvents"))!;
    const selections = async () => (await logged()).filter((entry) => entry.event === "resource_selected");
    const read = () => evaluate(READ) as Promise<{
      boxes: { id: string; pressed: boolean; faded: boolean; icon: string; iconSize: number }[];
      links: string[];
      unchecked: string[];
      details: string | null;
    }>;
    /** Types into the header's search box as a person would, and leaves focus there. */
    const typeSearch = (text: string) => evaluateWithArgs(`function(text) {
      const input = document.querySelector('header input[aria-label="Find a resource"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    }`, [text]);
    const fadedIds = async () => (await read()).boxes.filter((box) => box.faded).map((box) => box.id);
    const panelSize = () => evaluate("({ width: innerWidth, height: innerHeight })") as Promise<PanelSize>;
    const click = (id: string) =>
      evaluateWithArgs(`function(id) { [...document.querySelectorAll("[data-overview-item]")].find(box => box.dataset.overviewItem === id).click(); }`, [id]);

    /** Opens the panel and attaches to the frame that renders the overview. */
    const openOverview = async () => {
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      const config = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, "databricks.yml")));
      await vscode.window.showTextDocument(config);
      await vscode.commands.executeCommand("databricksBundleInspector.inspectBundle");
      await waitFor(async () => {
        const { targetInfos } = await browser.call("Target.getTargets");
        for (const target of targetInfos.filter((item: any) => item.type === "iframe" && item.url.startsWith("vscode-webview://"))) {
          const attached = await browser.call("Target.attachToTarget", { targetId: target.targetId, flatten: true });
          const { frameTree } = await browser.call("Page.getFrameTree", {}, attached.sessionId);
          const frames: any[] = [];
          const visit = (node: any) => { frames.push(node.frame); for (const child of node.childFrames ?? []) visit(child); };
          visit(frameTree);
          for (const frame of frames) {
            const world = await browser.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: "dbi-overview-test" }, attached.sessionId);
            sessionId = attached.sessionId;
            contextId = world.executionContextId;
            // Not a hidden copy: a frame that is not on screen has the browser's default 300x150.
            if (await evaluate(`document.querySelectorAll("[data-overview-item]").length > 0 && !(innerWidth === 300 && innerHeight === 150)`)) return true;
          }
          await browser.call("Target.detachFromTarget", { sessionId: attached.sessionId });
        }
        return false;
      }, "the rendered overview");
    };

    const screenshot = async (name: string) => {
      const { targetInfos } = await browser.call("Target.getTargets");
      const page = targetInfos.find((item: any) => item.type === "page" && item.url.includes("workbench"));
      if (!page) return;
      const { sessionId: pageSession } = await browser.call("Target.attachToTarget", { targetId: page.targetId, flatten: true });
      const { data } = await browser.call("Page.captureScreenshot", { format: "png" }, pageSession);
      mkdirSync(shots, { recursive: true });
      writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, "base64"));
      await browser.call("Target.detachFromTarget", { sessionId: pageSession });
    };

    /**
     * Brings the panel back to the front and attaches to the page on screen. A test that
     * opens the YAML leaves a text editor over the panel, and VS Code may rebuild the
     * panel's page when it shows it again.
     */
    const showPanel = async () => {
      for (const group of vscode.window.tabGroups.all) {
        const texts = group.tabs.filter((tab) => tab.input instanceof vscode.TabInputText);
        if (texts.length > 0) await vscode.window.tabGroups.close(texts);
      }
      await openOverview();
    };

    before(async function () {
      assert.ok(process.env.E2E_CDP_PORT, "run with npm run test:e2e:overview");
      browser = await connectBrowser(process.env.E2E_CDP_PORT);
      await openOverview();
      // Every test runs at one panel size, whatever window this machine opened. Tests that
      // need another size set it, and go back to this one.
      sizer = await panelSizer(browser, panelSize);
      await sizer.set(STANDARD_PANEL);
    });

    after(async () => {
      await sizer?.release().catch(() => undefined);
      browser?.close();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    });

    it("browser arguments containing JavaScript stay literal (#794)", async () => {
      const value = "\"'); globalThis.__dbiInjected794 = true; // </script> \\ \u2028";
      const result = await evaluateWithArgs(`function(value) {
        return { value, injected: globalThis.__dbiInjected794 === true };
      }`, [value]);
      assert.deepEqual(result, { value, injected: false });
    });

    it("Copy review is a menu: the bundle's short summary, or the full report with unsupported resources too", async () => {
      const previous = await vscode.env.clipboard.readText();
      try {
        await vscode.env.clipboard.writeText("before-copy-410");
        const choose = async (name: string) => {
          await evaluate(`document.querySelector('header button[aria-label="Copy review"]').click()`);
          await waitFor(async () => await evaluate(`document.querySelectorAll('[role="menuitem"]').length`) === 2, "the Copy review menu");
          if (name === "Short summary") await screenshot("overview-copy-menu");
          await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.startsWith(${JSON.stringify(name)})).click()`);
        };
        await choose("Short summary");
        await waitFor(async () => (await vscode.env.clipboard.readText()).includes("Holds: "), "the copied short summary");
        const summary = await vscode.env.clipboard.readText();
        assert.match(summary, /^### Issues/m);
        assert.doesNotMatch(summary, /### Inventory|```mermaid|Selected job/);

        await choose("Full report");
        await waitFor(async () => (await vscode.env.clipboard.readText()).includes("### Inventory"), "the copied bundle inventory");
        const report = await vscode.env.clipboard.readText();
        const displayed = await vscode.commands.executeCommand<{ bundleRoot: string; checkedAt: string }>(
          "databricksBundleInspector.test.displayedInspection",
        );
        assert.ok(displayed);
        assert.ok(report.includes(`| Checked | ${displayed.checkedAt} |`), "report uses the displayed inspection's checked time");
        assert.equal(await evaluate(`document.querySelectorAll('[role="menuitem"]').length`), 0, "the menu closes");
        assert.match(report, /6 resources, 0 variables/);
        assert.match(report, /#### SQL warehouses/);
        assert.match(report, /#### Volumes/);
        assert.match(report, /not checked yet/);
        assert.match(report, /databricks.yml:\d+/);
        assert.match(report, /\| Databricks CLI \| \d+\.\d+\.\d+ \|/);
        assert.match(report, /<details>/);
        assert.match(report, /```mermaid/);
        assert.doesNotMatch(report, /Selected job|Parameter flow/);
      } finally {
        await vscode.env.clipboard.writeText(previous);
      }
    });

    // Early, so the tests after it measure the side panel without the card. Can go with the card.
    it("the thank-you card fits a wide and a narrow panel, and closing it is final (#1132)", async function () {
      if (new Date() >= new Date(2027, 0, 11)) this.skip();
      const box = (selector: string) =>
        evaluate(`(() => { const el = document.querySelector('${selector}'); if (!el) return null; const { top, bottom, left, right, height } = el.getBoundingClientRect(); return { top, bottom, left, right, height, cut: el.scrollWidth > el.clientWidth }; })()`) as Promise<{ top: number; bottom: number; left: number; right: number; height: number; cut: boolean } | null>;
      const card = () => box("[data-thanks-card]");
      try {
        await sizer.set({ width: 1280, height: STANDARD_PANEL.height });
        await sleep(300);
        await waitFor(async () => Boolean(await card()), "the thank-you card");
        // The test window's own notifications would cover the card in the pictures.
        await vscode.commands.executeCommand("notifications.clearAll");
        await screenshot("thanks-wide");
        const [wide, side, settings] = [(await card())!, (await box("[data-bundle-settings-panel]"))!, (await box("[data-bundle-settings-body]"))!];
        const places = JSON.stringify({ wide, side, settings });
        assert.ok(wide.top >= settings.bottom && wide.bottom <= side.bottom && side.bottom - wide.bottom <= 24, `at the bottom of the side panel, under the settings: ${places}`);
        assert.equal(wide.cut, false, `nothing cut: ${places}`);

        await sizer.set({ width: 420, height: STANDARD_PANEL.height });
        await sleep(300);
        await screenshot("thanks-narrow");
        const line = (await card())!;
        assert.ok(line.height <= 36 && !line.cut, `one line in a narrow panel: ${JSON.stringify(line)}`);

        const events = (await logged()).length;
        await evaluate(`document.querySelector("[data-thanks-card] button").click()`);
        await waitFor(async () => (await card()) === null, "the card closed");
        assert.equal((await logged()).length, events, "closing it sends nothing");

        // A new panel asks the extension again.
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await openOverview();
        await sleep(500);
        assert.equal(await card(), null, "the card stays closed in a new panel");
      } finally {
        await sizer.set(STANDARD_PANEL);
      }
    });

    it("shows a box for every resource, and the line the bundle has", async () => {
      await waitFor(async () => (await read()).links.length === 2, "the cluster's line to its secret scope and the volume's to its schema");
      const shown = await read();
      assert.deepEqual(shown.boxes.map((box) => box.id).sort(), [
        CLUSTER,
        "resources.experiments.tracking",
        "resources.schemas.sales",
        SCOPE,
        "resources.sql_warehouses.analytics",
        "resources.volumes.raw_files",
      ]);
      // Each type shows its icon in place of a dot (issue 546).
      assert.deepEqual(Object.fromEntries(shown.boxes.map((box) => [box.id, box.icon])), {
        [CLUSTER]: "server",
        "resources.experiments.tracking": "flask-conical",
        "resources.schemas.sales": "folder-tree",
        [SCOPE]: "key",
        "resources.sql_warehouses.analytics": "warehouse",
        "resources.volumes.raw_files": "hard-drive",
      });
      // Icons are 14 px, so a folder tree and a drive can be told apart (issue 556).
      assert.deepEqual([...new Set(shown.boxes.map((box) => box.iconSize))], [14]);
      // The volume names its schema by plain catalog and schema name, which the bundle defines.
      assert.deepEqual(shown.links, [`${CLUSTER}->${SCOPE}`, "resources.volumes.raw_files->resources.schemas.sales"]);
      assert.equal(shown.boxes.some((box) => box.faded), false, "nothing is faded until a box is active");
      assert.equal(shown.details, null);
      // Groups the inspector has no checks or lines for say so. Compute, Secrets and Unity Catalog do not.
      assert.deepEqual(shown.unchecked.sort(), ["machine_learning"]);
      assert.equal((await selections()).length, 0, "rendering the overview sends no resource selection");
      await screenshot("overview");
    });

    it("selecting a box keeps its link lit, fades the rest and shows its details", async () => {
      await click(CLUSTER);
      await waitFor(async () => (await read()).details === CLUSTER, "the cluster's details");
      const shown = await read();
      const state = Object.fromEntries(shown.boxes.map((box) => [box.id, box]));
      assert.equal(state[CLUSTER]!.pressed, true);
      assert.equal(state[CLUSTER]!.faded, false);
      assert.equal(state[SCOPE]!.faded, false, "the linked secret scope stays lit");
      assert.equal(shown.boxes.filter((box) => box.faded).length, 4, "the four unlinked boxes fade");
      await waitFor(async () => (await selections()).length === 1, "the resource selection event");
      assert.deepEqual((await selections())[0]!.properties, { resource_type: "cluster" });
      await screenshot("overview-selected");
    });

    it("the details open the resource's YAML on its own line", async () => {
      await evaluate(`document.querySelector("[data-overview-open-file]").click()`);
      await waitFor(async () => {
        const editor = vscode.window.activeTextEditor;
        return Boolean(editor?.document.fileName.endsWith("databricks.yml")) &&
          editor!.document.lineAt(editor!.selection.active.line).text.trim() === "shared_etl:";
      }, "the cursor on the cluster's key");
      const opened = (await logged()).filter((entry) => entry.event === "file_opened").at(-1);
      assert.deepEqual(opened?.properties, { file_kind: "yml", resource_type: "cluster" });
    });

    it("a compute box's details show its settings, and an Also set field opens its line (issue 417)", async () => {
      assert.equal((await read()).details, CLUSTER, "the cluster is still selected");
      const settings = String(await evaluate(`document.querySelector("[data-overview-details] [data-overview-settings]")?.innerText ?? ""`));
      assert.match(settings, /Worker type\s+i3\.xlarge/, "a setting in Databricks' words");
      await evaluate(`document.querySelector('[data-overview-also-set="spark_env_vars"]').click()`);
      await waitFor(async () => {
        const editor = vscode.window.activeTextEditor;
        return Boolean(editor?.document.fileName.endsWith("databricks.yml")) &&
          editor!.document.lineAt(editor!.selection.active.line).text.trim() === "spark_env_vars:";
      }, "the cursor on the field's key");
      const opened = (await logged()).filter((entry) => entry.event === "file_opened").at(-1);
      assert.deepEqual(opened?.properties, { file_kind: "yml", resource_type: "cluster" });
    });

    it("clicking the box again clears the selection", async () => {
      await click(CLUSTER);
      await waitFor(async () => (await read()).details === null, "the details to close");
      assert.equal((await read()).boxes.some((box) => box.pressed), false);
      await sleep(100);
      assert.equal((await selections()).length, 1, "closing details sends no selection event");
    });

    it("typing in the header's search lights the matching box and fades the rest; Esc clears it", async () => {
      const type = typeSearch;
      await type("shared");
      await waitFor(async () => (await read()).boxes.filter((box) => box.faded).length === 4, "the search to fade the other boxes");
      const shown = Object.fromEntries((await read()).boxes.map((box) => [box.id, box]));
      assert.equal(shown[CLUSTER]!.faded, false, "the match stays lit");
      assert.equal(shown[SCOPE]!.faded, false, "what the match links to stays lit");
      await evaluate(`document.querySelector('header input[aria-label="Find a resource"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await waitFor(async () => (await read()).boxes.every((box) => !box.faded), "Esc to clear the search");
    });

    it("with no problems, Issues is dimmed, does nothing, and says why when reached", async () => {
      await showPanel();
      const issues = `document.querySelector('[data-graph-mode="issues"]')`;
      const note = `document.querySelector("[data-nothing-to-filter]")`;
      assert.equal(await evaluate(`${issues}.getAttribute("aria-disabled")`), "true", "Issues is marked unavailable");
      assert.equal(await evaluate(`${note}.hidden`), true, "the note waits until Issues is reached");
      await evaluate(`${issues}.click()`);
      await sleep(300);
      assert.equal((await read()).boxes.length, 6, "pressing it changes nothing");
      // A real pointer over Issues shows the note, and moving away hides it.
      const spot = await evaluate(`(() => { const r = ${issues}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: spot.x, y: spot.y }, sessionId);
      await waitFor(async () => (await evaluate(`${note}.hidden`)) === false, "the note on hover");
      assert.equal(await evaluate(`${note}.textContent`), "No problems found in this bundle.");
      await screenshot("overview-issues-nothing-to-filter");
      await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: spot.y + 200 }, sessionId);
      await waitFor(async () => (await evaluate(`${note}.hidden`)) === true, "the note gone when the pointer leaves");
      // Reachable by keyboard, so the note is not mouse-only. The test window is often not
      // the focused window on the machine, and a page only gets focus events when it is,
      // so pretend it is for this check.
      await browser.call("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
      try {
        await evaluate(`${issues}.focus()`);
        await waitFor(async () => (await evaluate(`${note}.hidden`)) === false, "the note on focus");
        await evaluate(`${issues}.blur()`);
        await waitFor(async () => (await evaluate(`${note}.hidden`)) === true, "the note gone on blur");
      } finally {
        await browser.call("Emulation.setFocusEmulationEnabled", { enabled: false }, sessionId);
      }
    });

    it("a narrow panel stacks the columns, draws no lines and never scrolls sideways", async () => {
      await showPanel();
      const measured: any[] = [];
      try {
        for (const width of [350, 420, 600]) {
          await sizer.set({ width, height: STANDARD_PANEL.height });
          await sleep(300);
          measured.push(await evaluate(`(() => {
            const columns = [...document.querySelectorAll("[data-overview-canvas] > section")].map((column) => column.getBoundingClientRect());
            const boxes = [...document.querySelectorAll("[data-overview-item]")].map((box) => box.getBoundingClientRect());
            const header = document.querySelector("header");
            return {
              width: innerWidth,
              stacked: columns.length === 2 && columns[1].top >= columns[0].bottom,
              lines: document.querySelectorAll("[data-overview-link]").length,
              sideways: document.scrollingElement.scrollWidth > innerWidth || [...document.querySelectorAll("[data-overview-canvas]")].some((el) => el.scrollWidth > el.clientWidth + 1),
              boxesInside: boxes.every((box) => box.left >= 0 && box.right <= innerWidth),
              narrowestBox: Math.round(Math.min(...boxes.map((box) => box.width))),
              headerFits: header.scrollWidth <= header.clientWidth + 1,
            };
          })()`));
          await screenshot(`overview-narrow-${width}`);
        }
      } finally {
        await sizer.set(STANDARD_PANEL);
      }
      assert.deepEqual(measured.map((shown) => shown.width), [350, 420, 600], "the panel reached each width");
      for (const shown of measured) {
        assert.deepEqual(
          { stacked: shown.stacked, lines: shown.lines, sideways: shown.sideways, boxesInside: shown.boxesInside, headerFits: shown.headerFits },
          { stacked: true, lines: 0, sideways: false, boxesInside: true, headerFits: true },
          `at ${shown.width}px: ${JSON.stringify(shown)}`,
        );
        assert.ok(shown.narrowestBox >= 200, `boxes stay readable at ${shown.width}px: ${JSON.stringify(shown)}`);
      }
    });

    it("the header gives up space in order and never cuts the target (issues 551, 553)", async () => {
      await showPanel();
      const measure = () => evaluate(`(() => {
        const header = document.querySelector("header");
        const target = header.querySelector("select[aria-label='Target']");
        // The target's text is cut when it is narrower than an unconstrained copy of itself.
        const copy = target.cloneNode(true);
        copy.style.cssText = "position:absolute;visibility:hidden;width:auto;min-width:0;max-width:none";
        document.body.appendChild(copy);
        const natural = copy.offsetWidth;
        copy.remove();
        const place = header.querySelector("[data-header-place]").getBoundingClientRect();
        const tools = header.querySelector("[data-header-tools]").getBoundingClientRect();
        const search = header.querySelector("[data-search-open]");
        const words = header.querySelector("button[aria-label='Copy review'] span");
        return {
          width: innerWidth,
          targetWhole: target.offsetWidth >= natural,
          rows: tools.top >= place.bottom ? 2 : 1,
          searchOpen: search.dataset.searchOpen === "true",
          copyWords: getComputedStyle(words).display !== "none",
          sideways: document.scrollingElement.scrollWidth > innerWidth || header.scrollWidth > header.clientWidth + 1,
        };
      })()`);
      const measured: any[] = [];
      let focused: any;
      try {
        for (const width of [1100, 790, 360]) {
          await sizer.set({ width, height: STANDARD_PANEL.height });
          await sleep(300);
          measured.push(await measure());
          await screenshot(`header-${width}`);
        }
        // A click on the search icon opens the box.
        await sizer.set({ width: 790, height: STANDARD_PANEL.height });
        await sleep(300);
        // VS Code 1.150 can move focus back to the webview's page a moment after focus() (#966),
        // and a window without focus sends no focus event: focus it again until the box opens (#1052).
        await browser.call("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
        const searchInput = `document.querySelector("header [data-search-open] input")`;
        try {
          await waitFor(async () => {
            await evaluate(`(() => { const input = ${searchInput}; if (document.activeElement !== input) input.focus(); })()`);
            await sleep(100);
            focused = await measure();
            return focused.searchOpen === true;
          }, "the search box open after focus");
        } catch {
          // The assertion below reports what was measured.
        }
        await evaluate(`${searchInput}.blur()`);
      } finally {
        await browser.call("Emulation.setFocusEmulationEnabled", { enabled: false }, sessionId).catch(() => undefined);
        await sizer.set(STANDARD_PANEL);
      }
      assert.deepEqual(
        measured.map(({ width, targetWhole, rows, searchOpen, copyWords, sideways }) => ({ width, targetWhole, rows, searchOpen, copyWords, sideways })),
        [
          { width: 1100, targetWhole: true, rows: 1, searchOpen: false, copyWords: true, sideways: false },
          { width: 790, targetWhole: true, rows: 1, searchOpen: false, copyWords: false, sideways: false },
          { width: 360, targetWhole: true, rows: 2, searchOpen: false, copyWords: false, sideways: false },
        ],
        JSON.stringify(measured),
      );
      assert.equal(focused.searchOpen, true, `the search opens when clicked: ${JSON.stringify(focused)}`);
    });

    it("in a short panel, the details never push the overview out of view", async () => {
      await showPanel();
      await click(CLUSTER);
      await waitFor(async () => (await read()).details === CLUSTER, "the cluster's details");
      // A panel 200px tall, as with the Problems panel open below a small editor, and under
      // 1024px wide, so the details sit below the boxes and not beside them.
      const short = { width: 700, height: 200 };
      let shown: any;
      try {
        await sizer.set(short);
        await sleep(300);
        shown = await evaluate(`(() => {
          const scroller = document.querySelector("[data-overview-scroller]");
          const details = document.querySelector("[data-overview-details]").getBoundingClientRect();
          return { height: innerHeight, overview: scroller.clientHeight, detailsBottom: Math.round(details.bottom), detailsHeight: Math.round(details.height) };
        })()`);
        await screenshot("overview-short-selected");
      } finally {
        await click(CLUSTER);
        await sizer.set(STANDARD_PANEL);
      }
      assert.ok(Math.abs(shown.height - short.height) <= 2, `the panel reached ${short.height}px tall: ${JSON.stringify(shown)}`);
      assert.ok(shown.overview >= 40, `part of the overview stays in view: ${JSON.stringify(shown)}`);
      assert.ok(shown.detailsBottom <= shown.height + 1, `the details stay inside the panel: ${JSON.stringify(shown)}`);
    });

    it("searching a type lights its boxes, and a search beats an existing selection (issue 395)", async () => {
      await showPanel();
      await typeSearch("cluster");
      await waitFor(async () => !(await fadedIds()).includes(CLUSTER), "the cluster lit by searching its type");
      assert.ok((await fadedIds()).length > 0, "the other boxes fade");
      await typeSearch("");
      await waitFor(async () => (await fadedIds()).length === 0, "the search cleared");
      // With the secret scope selected, searching for the warehouse lights the warehouse.
      await click(SCOPE);
      await waitFor(async () => (await read()).details === SCOPE, "the scope selected");
      await typeSearch("analytics");
      await waitFor(async () => !(await fadedIds()).includes("resources.sql_warehouses.analytics"), "the warehouse lit despite the selection");
      assert.equal((await read()).boxes.find((box) => box.id === SCOPE)?.pressed, true, "the selection stays marked");
      await typeSearch("");
      await click(SCOPE);
      await waitFor(async () => (await read()).details === null, "the selection cleared");
    });

    it("in a wide, short panel the details sit beside the boxes and the overview stays in view (issue 395)", async () => {
      await showPanel();
      await click(CLUSTER);
      await waitFor(async () => (await read()).details === CLUSTER, "the cluster's details");
      let shown: any;
      try {
        await sizer.set({ width: 1280, height: 200 });
        await sleep(300);
        shown = await evaluate(`(() => {
          const scroller = document.querySelector("[data-overview-scroller]").getBoundingClientRect();
          const details = document.querySelector("[data-overview-details]").getBoundingClientRect();
          return { overview: Math.round(scroller.height), beside: details.left >= scroller.right - 1, detailsBottom: Math.round(details.bottom), height: innerHeight };
        })()`);
      } finally {
        await click(CLUSTER);
        await sizer.set(STANDARD_PANEL);
      }
      assert.deepEqual({ beside: shown.beside, inside: shown.detailsBottom <= shown.height + 1 }, { beside: true, inside: true }, JSON.stringify(shown));
      assert.ok(shown.overview >= 100, `the overview keeps its height: ${JSON.stringify(shown)}`);
    });

    it("a search result picked from the list comes into view (issue 395)", async () => {
      await showPanel();
      const scroller = `document.querySelector("[data-overview-scroller]")`;
      try {
        await sizer.set({ width: 700, height: 260 });
        await sleep(300);
        await evaluate(`${scroller}.scrollTop = 0`);
        // The lowest box, out of view at the top of a short panel.
        const lowest = await evaluate(`[...document.querySelectorAll("[data-overview-item]")].sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0].dataset.overviewItem`);
        const label = await evaluateWithArgs(`function(id) { return [...document.querySelectorAll("[data-overview-item]")].find(box => box.dataset.overviewItem === id).querySelector(".truncate").textContent; }`, [lowest]);
        const inView = () => evaluateWithArgs(`function(id) {
          const box = [...document.querySelectorAll("[data-overview-item]")].find(box => box.dataset.overviewItem === id).getBoundingClientRect();
          const view = document.querySelector("[data-overview-scroller]").getBoundingClientRect();
          return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
        }`, [lowest]);
        assert.equal(await inView(), false, "the box starts out of view, or this proves nothing");
        const beforeSelections = (await selections()).length;
        await typeSearch(label);
        await waitFor(async () => await evaluateWithArgs(`function(label) { return [...document.querySelectorAll("header button")].some(button => button.textContent.includes(label)); }`, [label]), "the search list");
        // The result shows the same icon as its box (issue 546).
        const boxIcon = await evaluateWithArgs(`function(id) { return [...document.querySelectorAll("[data-overview-item]")].find(box => box.dataset.overviewItem === id).querySelector("[data-type-icon]")?.dataset.typeIcon ?? null; }`, [lowest]);
        assert.ok(boxIcon, "the box has an icon, or this proves nothing");
        assert.equal(
          await evaluateWithArgs(`function(label) { return [...document.querySelectorAll("header button")].find(button => button.textContent.includes(label))?.querySelector("[data-type-icon]")?.dataset.typeIcon ?? null; }`, [label]),
          boxIcon,
        );
        await evaluateWithArgs(`function(label) { [...document.querySelectorAll("header button")].find(button => button.textContent.includes(label)).click(); }`, [label]);
        await waitFor(async () => (await read()).details === lowest, "the picked box selected");
        await waitFor(async () => (await selections()).length === beforeSelections + 1, "search resource telemetry");
        const graph = await vscode.commands.executeCommand<any>("databricksBundleInspector.test.graphData");
        const selectedNode = graph.graph.nodes.find((node: any) => node.id === lowest);
        const kind = ({ jobs: "job", pipelines: "pipeline", sql_warehouses: "warehouse", clusters: "cluster", secret_scopes: "secret_scope" } as Record<string, string>)[selectedNode.resourceGroup] ?? selectedNode.resourceGroup;
        assert.deepEqual((await selections()).at(-1)!.properties, { resource_type: kind });
        await waitFor(async () => (await inView()) === true, "the picked box in view");
      } finally {
        await typeSearch("");
        await evaluate(`document.querySelector("[data-overview-details] [aria-label='Close details']")?.click()`);
        await sizer.set(STANDARD_PANEL);
      }
    });

    it("removing the resource that has focus leaves the other boxes lit (issue 395)", async () => {
      await showPanel();
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      const file = vscode.Uri.file(path.join(root, "databricks.yml"));
      const original = Buffer.from(await vscode.workspace.fs.readFile(file)).toString("utf8");
      const VOLUME = "resources.volumes.raw_files";
      await browser.call("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
      try {
        // Force a focus event even when a previous, unfocused frame kept this as its
        // active element. Calling focus() twice on the same element emits no event.
        await evaluate(`document.activeElement?.blur()`);
        // VS Code 1.150 moves focus back to the webview's page a moment after the blur above,
        // which can land after this focus() (#966). Focus the box again until it keeps it.
        const focusVolume = `(() => { const box = document.querySelector('[data-overview-item="${VOLUME}"]'); if (document.activeElement !== box) box.focus(); })()`;
        await waitFor(async () => {
          await evaluate(focusVolume);
          return (await fadedIds()).length > 0;
        }, "the focused volume lighting its links");
        // Line by line, keeping the file's own line endings: Windows checks it out with \r\n.
        const eol = original.includes("\r\n") ? "\r\n" : "\n";
        const lines = original.split(/\r?\n/);
        const start = lines.findIndex((line) => line === "  volumes:");
        let end = start + 1;
        while (start >= 0 && end < lines.length && /^ {4}/.test(lines[end]!)) end++;
        const withoutVolume = start < 0 ? original : [...lines.slice(0, start), ...lines.slice(end)].join(eol);
        assert.notEqual(withoutVolume, original, "the fixture still has its volume");
        await vscode.workspace.fs.writeFile(file, Buffer.from(withoutVolume, "utf8"));
        await waitFor(async () => !(await read()).boxes.some((box) => box.id === VOLUME), "the volume gone after the save");
        await sleep(300);
        assert.deepEqual(await fadedIds(), [], "no box fades for a resource that is gone");
      } finally {
        try {
          await browser.call("Emulation.setFocusEmulationEnabled", { enabled: false }, sessionId);
        } finally {
          await vscode.workspace.fs.writeFile(file, Buffer.from(original, "utf8"));
        }
        await waitFor(async () => (await read()).boxes.some((box) => box.id === VOLUME), "the volume back");
      }
    });

    it("resource links count selections, but reopening the panel and closing details do not", async () => {
      await showPanel();
      await evaluate(`document.querySelector("[data-overview-details] [aria-label='Close details']")?.click()`);
      await waitFor(async () => (await read()).details === null, "no selection");
      const before = (await selections()).length;
      await click(CLUSTER);
      await waitFor(async () => (await selections()).length === before + 1, "cluster selected");
      const linked = await evaluate(`(() => {
        const buttons = [...document.querySelectorAll("[data-overview-details] button")];
        const target = buttons.find((button) => button.title === "app_secrets");
        target?.click();
        return Boolean(target);
      })()`);
      assert.equal(linked, true, "the cluster links to its secret scope");
      await waitFor(async () => (await read()).details === SCOPE && (await selections()).length === before + 2, "linked scope selected");
      assert.deepEqual((await selections()).at(-1)!.properties, { resource_type: "secret_scope" });
      await showPanel();
      await sleep(100);
      assert.equal((await selections()).length, before + 2, "restoring the panel sends no selection");
      await click(SCOPE);
      await waitFor(async () => (await read()).details === null, "scope details closed");
      await sleep(100);
      assert.equal((await selections()).length, before + 2, "closing details sends no selection");
    });

    it("the details say what was checked, and only a type with no checks says it isn't (#1195)", async () => {
      const details = async (id: string) => {
        await click(id);
        await waitFor(async () => (await read()).details === id, `the details of ${id}`);
        const text = String(await evaluate(`document.querySelector("[data-overview-details]").innerText`));
        await click(id);
        await waitFor(async () => (await read()).details === null, "the details to close");
        return text;
      };
      const schema = await details("resources.schemas.sales");
      assert.match(schema, /Defined in this bundle\. Only its name is checked\./);
      assert.doesNotMatch(schema, /Not checked yet/);
      const experiment = await details("resources.experiments.tracking");
      assert.match(experiment, /Defined in this bundle\.\n/);
      assert.match(experiment, /Not checked yet\. The inspector shows this resource but has no checks for its type yet\./);
    });

    it("long file and resource names in the details never scroll them sideways (issue 395)", async () => {
      await showPanel();
      await click(CLUSTER);
      await waitFor(async () => (await read()).details === CLUSTER, "the cluster's details");
      let shown: any;
      try {
        await sizer.set({ width: 350, height: STANDARD_PANEL.height });
        await sleep(300);
        // A valid 160-character file name, put in the link the details show.
        shown = await evaluate(`(() => {
          const link = document.querySelector("[data-overview-open-file]");
          link.textContent = "${"a".repeat(150)}.yml:12";
          // And a very long resource name in the Uses list, found by a random-action stress run.
          const used = document.querySelector("[data-overview-details] button:not([data-overview-open-file]):not([aria-label]):not([data-overview-details-open]):not([data-overview-back-to-bundle]) span");
          if (used) used.textContent = "${"n".repeat(150)}";
          const details = document.querySelector("[data-overview-details]");
          return { width: innerWidth, details: details.scrollWidth, room: details.clientWidth, page: document.scrollingElement.scrollWidth, usesRow: Boolean(used) };
        })()`);
      } finally {
        await click(CLUSTER);
        await sizer.set(STANDARD_PANEL);
      }
      assert.equal(shown.usesRow, true, "the cluster's details list what it uses, or the long name went nowhere");
      assert.ok(shown.details <= shown.room + 1 && shown.page <= shown.width + 1, `no sideways scroll: ${JSON.stringify(shown)}`);
    });

    it("problem cards name what is missing, wrap a long task key, and open the rest in place (#1050)", async () => {
      await showPanel();
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      const file = vscode.Uri.file(path.join(root, "databricks.yml"));
      const original = Buffer.from(await vscode.workspace.fs.readFile(file)).toString("utf8");
      const eol = original.includes("\r\n") ? "\r\n" : "\n";
      const JOB = "resources.jobs.long_names";
      // A valid 100-character task key, and four missing notebooks: three cards, one left for Issues.
      const longKey = `t${"k".repeat(99)}`;
      const job = [
        "  jobs:",
        "    long_names:",
        "      name: long_names",
        "      tasks:",
        ...[longKey, "second", "third", "fourth"].flatMap((key) => [
          `        - task_key: ${key}`,
          "          notebook_task:",
          `            notebook_path: ./src/missing_${key === longKey ? "first" : key}`,
        ]),
      ];
      const lines = original.split(/\r?\n/);
      const at = lines.findIndex((line) => line === "resources:");
      assert.ok(at >= 0, "the fixture has a resources block");
      let shown: any;
      try {
        await vscode.workspace.fs.writeFile(file, Buffer.from([...lines.slice(0, at + 1), ...job, ...lines.slice(at + 1)].join(eol), "utf8"));
        await waitFor(async () => (await read()).boxes.some((box) => box.id === JOB), "the job's box after the save");
        await click(JOB);
        await waitFor(async () => Number(await evaluate(`document.querySelectorAll("[data-overview-problem]").length`)) === 3, "three problem cards");
        // Each card names its own missing notebook: the title alone is the same for all of them.
        const cards = (await evaluate(`[...document.querySelectorAll("[data-overview-problem]")].map((el) => el.textContent)`)) as string[];
        assert.deepEqual(cards.map((card) => /missing_(?:first|second|third|fourth)/.exec(card)?.[0]), ["missing_first", "missing_second", "missing_third"], `each card names its notebook: ${JSON.stringify(cards)}`);
        await sizer.set({ width: 350, height: STANDARD_PANEL.height });
        await sleep(300);
        shown = await evaluate(`(() => {
          const details = document.querySelector("[data-overview-details]");
          return { width: innerWidth, details: details.scrollWidth, room: details.clientWidth, page: document.scrollingElement.scrollWidth, text: details.textContent };
        })()`);
        await screenshot("problem-cards-350");
        await sizer.set(STANDARD_PANEL);
        assert.ok(shown.text.includes(longKey), "the long task key is on a card");
        assert.ok(shown.details <= shown.room + 1 && shown.page <= shown.width + 1, `no sideways scroll: ${JSON.stringify({ ...shown, text: undefined })}`);
        // The fourth problem opens in the details, and the view stays on All with no list open.
        const more = `document.querySelector("[data-overview-more-problems]")`;
        const cardCount = async () => Number(await evaluate(`document.querySelectorAll("[data-overview-problem]").length`));
        assert.equal(await evaluate(`${more}?.textContent`), "Show 1 more");
        const boxesBefore = (await read()).boxes.length;
        await evaluate(`${more}.click()`);
        await waitFor(async () => (await cardCount()) === 4, "the fourth card");
        assert.ok(String(await evaluate(`[...document.querySelectorAll("[data-overview-problem]")].at(-1).textContent`)).includes("missing_fourth"), "the fourth card names its notebook");
        assert.equal(await evaluate(`${more}.textContent + "|" + ${more}.getAttribute("aria-expanded")`), "Show fewer|true");
        await evaluate(`${more}.scrollIntoView()`);
        await sleep(300);
        await screenshot("problem-cards-all");
        assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Close Bundle Issues"]'))`), false, "no Issues list opens");
        assert.equal((await read()).boxes.length, boxesBefore, "the view stays on All: no box folds away");
        await evaluate(`${more}.click()`);
        await waitFor(async () => (await cardCount()) === 3, "back to three cards");
      } finally {
        await sizer.set(STANDARD_PANEL);
        await vscode.workspace.fs.writeFile(file, Buffer.from(original, "utf8"));
      }
      // With no problem left, the panel goes back to All on its own.
      await waitFor(async () => !(await read()).boxes.some((box) => box.id === JOB), "the job gone");
      await waitFor(async () => (await read()).boxes.length === 6, "every resource's box back");
      await evaluate(`document.querySelector("[data-overview-details] [aria-label='Close details']")?.click()`);
    });

    it("the bundle settings card shows when no box is selected, and a box's details link back to it (#903)", async () => {
      await showPanel();
      const card = "[data-bundle-settings-panel]";
      const back = "[data-overview-back-to-bundle]";
      const has = (selector: string) => evaluate(`Boolean(document.querySelector('${selector}'))`);
      try {
        // Wide enough for the card to sit beside the boxes, open; below 1024px it folds to a line.
        await sizer.set({ width: 1280, height: STANDARD_PANEL.height });
        await sleep(300);
        await waitFor(async () => (await read()).details === null && (await has(card)), "the bundle settings card");
        await screenshot("overview-bundle-card-wide");
        const cardText = String(await evaluate(`document.querySelector('${card}')?.innerText ?? ""`));
        assert.match(cardText, /overview_check/, "the card names the bundle");
        assert.match(cardText, /Presets\s+overview_/i, "a one-row section shows its value on its line");
        assert.match(cardText, /Pick a target to see its values\./, "the card says no target is picked");
        assert.equal(await has("[data-overview-bundle]"), false, "no box stands for the bundle");

        // A typed name (an artifact's) is shown whole, as written, on its own line.
        const artifactName = await evaluate(`(() => { const el = document.querySelector('[data-bundle-section="Artifact overview_kitchen_sink_wheel"] [data-bundle-section-name]'); return el && { text: el.innerText, cut: el.scrollWidth > el.clientWidth }; })()`) as { text: string; cut: boolean } | null;
        assert.deepEqual(artifactName, { text: "overview_kitchen_sink_wheel", cut: false }, "the artifact name is shown whole");

        // A long label never squeezes its value to a letter per line.
        await evaluate(`document.querySelector('[data-bundle-section="Permissions"] button').click()`);
        await waitFor(async () => Boolean(await evaluate(`document.querySelector('[data-bundle-section="Permissions"] dd')`)), "the permissions opened");
        const values = await evaluate(`[...document.querySelectorAll('[data-bundle-section="Permissions"] dd')].map((dd) => { const range = document.createRange(); range.selectNodeContents(dd); return { text: dd.textContent, width: Math.round(dd.getBoundingClientRect().width), lines: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size }; })`) as { text: string; width: number; lines: number }[];
        assert.equal(values.length, 2, `both permissions listed: ${JSON.stringify(values)}`);
        for (const value of values) assert.ok(value.width >= 60 && value.lines === 1, `"${value.text}" keeps one line: ${JSON.stringify(values)}`);
        await evaluate(`document.querySelector('[data-bundle-section="Permissions"] button').click()`);

        await click(CLUSTER);
        await waitFor(async () => (await read()).details === CLUSTER && !(await has(card)), "the cluster's details in place of the card");
        assert.match(String(await evaluate(`document.querySelector('${back}')?.textContent ?? ""`)), /overview_check/, "the back link names the bundle");
        await evaluate(`document.querySelector('${back}').click()`);
        await waitFor(async () => (await read()).details === null && (await has(card)), "the card again after going back");

        // A click on the background goes back too; a click on a heading does not.
        await click(CLUSTER);
        await waitFor(async () => (await read()).details === CLUSTER, "the cluster selected again");
        await evaluate(`document.querySelector("[data-overview-group] h3").click()`);
        await sleep(200);
        assert.equal((await read()).details, CLUSTER, "a click on a group heading keeps the selection");
        await evaluate(`document.querySelector("[data-overview-canvas]").click()`);
        await waitFor(async () => (await read()).details === null && (await has(card)), "the card after a click on the background");

        await sizer.set({ width: 420, height: STANDARD_PANEL.height });
        await sleep(300);
        const narrow = () =>
          evaluate(`(() => {
            const panel = document.querySelector('${card}');
            const body = panel.querySelector("[data-bundle-settings-body]");
            const scroller = document.querySelector("[data-overview-scroller]").getBoundingClientRect();
            return {
              width: innerWidth,
              page: document.scrollingElement.scrollWidth,
              bodyShown: body.getBoundingClientRect().height > 0,
              panelHeight: Math.round(panel.getBoundingClientRect().height),
              panelScroll: panel.scrollWidth,
              panelRoom: panel.clientWidth,
              stacked: panel.getBoundingClientRect().top >= scroller.bottom - 1,
            };
          })()`);
        const folded = await narrow();
        assert.equal(folded.bodyShown, false, `the card is one line in a narrow panel: ${JSON.stringify(folded)}`);
        assert.ok(folded.panelHeight <= 60, `one line high: ${JSON.stringify(folded)}`);
        assert.equal(folded.stacked, true, `the card sits below the boxes: ${JSON.stringify(folded)}`);
        await evaluate(`document.querySelector("[data-bundle-settings-toggle]").click()`);
        await waitFor(async () => (await narrow()).bodyShown, "the card opened in a narrow panel");
        await screenshot("overview-bundle-card-narrow");
        const opened = await narrow();
        assert.ok(opened.page <= opened.width + 1, `no sideways page scroll at 420px: ${JSON.stringify(opened)}`);
        assert.ok(opened.panelScroll <= opened.panelRoom + 1, `the card does not scroll sideways at 420px: ${JSON.stringify(opened)}`);
      } finally {
        if (await has(back)) await evaluate(`document.querySelector('${back}').click()`);
        await sizer.set(STANDARD_PANEL);
      }
    });

    // Last, since it leaves the Get Started page over the panel.
    it("the Get Started walkthrough shows its three steps, and its Open graph button opens the graph (#982)", async () => {
      // With only the Get Started page open, no file says which bundle: the button must still find it.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const graphTabOpen = () => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) =>
        tab.input instanceof vscode.TabInputWebview && tab.label === "Databricks Bundle Inspector"));
      await waitFor(async () => !graphTabOpen(), "the graph closed");

      // Opening the bundle file never brings up the walkthrough: only a person opens it.
      const welcomeTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.label === "Welcome");
      const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, "databricks.yml"))));
      await sleep(2000);
      assert.deepEqual(welcomeTabs().map((tab) => tab.label), [], "no Welcome tab after opening databricks.yml");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      await vscode.commands.executeCommand("workbench.action.openWalkthrough", "UncoverTheStack.databricks-bundle-inspector#getStarted", false);
      // The control for the check above: the same lookup finds the walkthrough once it is open.
      await waitFor(async () => welcomeTabs().length === 1, "the walkthrough's Welcome tab");
      const { targetInfos } = await browser.call("Target.getTargets");
      const page = targetInfos.find((item: any) => item.type === "page" && item.url.includes("workbench"));
      assert.ok(page, "the VS Code window");
      const { sessionId: pageSession } = await browser.call("Target.attachToTarget", { targetId: page.targetId, flatten: true });
      try {
        const run = async (expression: string) => (await browser.call("Runtime.evaluate", { expression, returnByValue: true }, pageSession)).result?.value;
        const text = async () => (await run(`document.querySelector(".gettingStartedContainer")?.innerText ?? ""`)) as string;
        await waitFor(async () => (await text()).includes("Check against a target"), "the walkthrough's steps");
        const shown = await text();
        for (const expected of ["Get started with Databricks Bundle Inspector", "Open the graph", "See problems", "Check against a target", "Open graph"]) {
          assert.ok(shown.includes(expected), `${expected} in: ${shown}`);
        }
        assert.equal(vscode.window.activeTextEditor, undefined, "no text editor in front of the button");

        // One screenshot per step, without the chat pane or the test window's own notification.
        await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
        await vscode.commands.executeCommand("notifications.clearAll");
        const openStep = async (title: string) => {
          const opened = await run(`(() => {
            const step = [...document.querySelectorAll(".getting-started-step")].find((element) => element.innerText.trim().startsWith(${JSON.stringify(title)}));
            step?.click();
            return Boolean(step);
          })()`);
          assert.equal(opened, true, `the step ${title}`);
          await sleep(700);
        };
        for (const [title, name] of [["See problems", "walkthrough-problems"], ["Check against a target", "walkthrough-target"], ["Open the graph", "walkthrough"]] as const) {
          await openStep(title);
          await screenshot(name);
        }

        // The first step's button, as a person clicks it.
        const clicked = await run(`(() => {
          const button = [...document.querySelectorAll(".gettingStartedContainer button, .gettingStartedContainer a")]
            .find((element) => element.textContent.trim() === "Open graph" && element.getClientRects().length > 0);
          button?.click();
          return Boolean(button);
        })()`);
        assert.equal(clicked, true, "the Open graph button on screen");
      } finally {
        await browser.call("Target.detachFromTarget", { sessionId: pageSession });
      }
      await waitFor(async () => graphTabOpen(), "the graph opened from the walkthrough's button");
    });
  });
}
