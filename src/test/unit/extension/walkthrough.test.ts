import { describe, expect, test } from "@jest/globals";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { minimatch } from "minimatch";

const root = path.resolve(__dirname, "../../../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const manifest = JSON.parse(read("package.json")) as {
  activationEvents?: string[];
  contributes: {
    commands: Array<{ command: string }>;
    walkthroughs?: Array<{
      id: string;
      featuredFor?: string[];
      steps: Array<{ id: string; title: string; description: string; media: { markdown?: string }; completionEvents?: string[] }>;
    }>;
  };
};
const walkthrough = manifest.contributes.walkthroughs?.[0];
const steps = walkthrough?.steps ?? [];
const step = (id: string) => steps.find((candidate) => candidate.id === id)!;
const page = (id: string) => read(step(id).media.markdown!);
/** The command each step's button runs. */
const buttonCommand = (description: string) => /\]\(command:([\w.]+)\)/.exec(description)?.[1];
/** Built into VS Code, so not in this extension's own list. */
const BUILT_IN = new Set(["workbench.actions.view.problems"]);
const extensionSource = read("src/extension.ts");

/** Whether `vsce` packages the file: kept unless an ignore line matches, or a `!` line matches it again. */
function packaged(file: string): boolean {
  const lines = read(".vscodeignore").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  const ignore = lines.filter((line) => !line.startsWith("!"));
  const negate = lines.filter((line) => line.startsWith("!")).map((line) => line.slice(1));
  const matches = (pattern: string) => minimatch(file, pattern, { dot: true });
  return !ignore.some(matches) || negate.some(matches);
}

/** Every source file of the extension, tests left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "test" ? [] : sourceFiles(full);
    return /\.(ts|tsx|js|jsx)$/.test(name) ? [full] : [];
  });
}

describe("the Get Started walkthrough (#982)", () => {
  test("three steps: open the graph, see problems, check a target", () => {
    expect(steps.map((entry) => entry.title)).toEqual(["Open the graph", "See problems", "Check against a target"]);
  });

  test.each(steps.map((entry) => [entry.id, entry] as const))("%s: one button, which runs a command that exists", (_id, entry) => {
    expect(entry.description.match(/\]\(command:/g)).toHaveLength(1);
    const command = buttonCommand(entry.description)!;
    const own = manifest.contributes.commands.map((item) => item.command);
    expect(own.includes(command) || BUILT_IN.has(command)).toBe(true);
  });

  test("each step is ticked when what it asks for happens, not when its button is clicked", () => {
    // The graph opens from the sidebar and the status bar too, and the button can find no bundle.
    expect(step("openGraph").completionEvents).toEqual(["onContext:databricksBundleInspector.graphOpened"]);
    // Ctrl+Shift+M runs the same command as the button.
    expect(step("seeProblems").completionEvents).toEqual(["onCommand:workbench.actions.view.problems"]);
    // Only a real target, not the structural preview it falls back to.
    expect(step("checkTarget").completionEvents).toEqual(["onContext:databricksBundleInspector.targetChecked"]);
    for (const key of ["graphOpened", "targetChecked"]) {
      expect(extensionSource).toContain(`"setContext", "databricksBundleInspector.${key}", true`);
    }
  });

  test.each(steps.map((entry) => [entry.id, entry] as const))("%s: its page is a file that ships with the extension", (_id, entry) => {
    const file = entry.media.markdown!;
    expect(existsSync(path.join(root, file))).toBe(true);
    expect(packaged(file)).toBe(true);
  });

  test("the packaging check catches a page that .vscodeignore leaves out", () => {
    expect(packaged("docs/usage.md")).toBe(false);
    expect(packaged("src/extension.ts")).toBe(false);
    expect(packaged("README.md")).toBe(true);
  });

  test("featured on the Welcome page in the same folders the extension starts in", () => {
    const starts = (manifest.activationEvents ?? []).filter((event) => event.startsWith("workspaceContains:"));
    expect(walkthrough?.featuredFor).toEqual(starts.map((event) => event.slice("workspaceContains:".length)));
  });

  test("the extension itself never opens it, and nothing starts the extension for it", () => {
    // VS Code opens a new extension's walkthrough once on install (workbench.welcomePage.walkthroughs.openOnInstall); the extension adds nothing to that.
    expect((manifest.activationEvents ?? []).filter((event) => event.startsWith("onWalkthrough"))).toEqual([]);
    for (const file of sourceFiles(path.join(root, "src"))) {
      expect([file, readFileSync(file, "utf8").includes("openWalkthrough")]).toEqual([file, false]);
    }
  });

  // What the pages say about the extension, pinned to the code that makes it true.
  describe("the pages say only what the extension does", () => {
    test("bundles are checked when a folder opens and again on save", () => {
      expect(page("seeProblems")).toContain("checked when a folder opens and again when you save");
      expect(manifest.activationEvents).toContain("workspaceContains:**/databricks.yml");
      expect(extensionSource).toContain("onDidSaveTextDocument");
    });

    test("some findings have a quick fix", () => {
      expect(page("seeProblems")).toContain("quick fix");
      expect(extensionSource).toContain("registerCodeActionsProvider");
    });

    test("the target dropdown's first choice is the structural preview", () => {
      expect(page("checkTarget")).toContain("pick it in the dropdown at the top of the graph");
      expect(page("checkTarget")).toContain("structural preview");
      expect(read("src/webview/components/AppHeader.jsx")).toContain('<option value="">structural preview</option>');
    });
  });

  test("its steps and pages use no em dash", () => {
    for (const entry of steps) {
      expect(`${entry.title} ${entry.description} ${read(entry.media.markdown!)}`).not.toMatch(/—/);
    }
  });
});
