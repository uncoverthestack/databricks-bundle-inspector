import { describe, expect, test } from "@jest/globals";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../../..");
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  activationEvents?: string[];
  contributes: {
    commands: Array<{ command: string }>;
    walkthroughs?: Array<{
      id: string;
      steps: Array<{ id: string; title: string; description: string; media: { markdown?: string }; completionEvents?: string[] }>;
    }>;
  };
};
const walkthrough = manifest.contributes.walkthroughs?.[0];
const steps = walkthrough?.steps ?? [];
/** The command each step's button runs. */
const buttonCommand = (description: string) => /\]\(command:([\w.]+)\)/.exec(description)?.[1];
/** Built into VS Code, so not in this extension's own list. */
const BUILT_IN = new Set(["workbench.actions.view.problems"]);

describe("the Get Started walkthrough (#982)", () => {
  test("three steps: open the graph, see problems, check a target", () => {
    expect(steps.map((step) => step.title)).toEqual(["Open the graph", "See problems", "Check against a target"]);
  });

  test.each(steps.map((step) => [step.id, step] as const))("%s: one button, which runs a command that exists", (_id, step) => {
    expect(step.description.match(/\]\(command:/g)).toHaveLength(1);
    const command = buttonCommand(step.description)!;
    const own = manifest.contributes.commands.map((entry) => entry.command);
    expect(own.includes(command) || BUILT_IN.has(command)).toBe(true);
    // The step is ticked when its button's command runs.
    expect(step.completionEvents).toEqual([`onCommand:${command}`]);
  });

  test.each(steps.map((step) => [step.id, step] as const))("%s: its page is a file that ships with the extension", (_id, step) => {
    const file = step.media.markdown!;
    expect(existsSync(path.join(root, file))).toBe(true);
    // .vscodeignore leaves out docs/ and src/; a page there would be missing once installed.
    const ignored = readFileSync(path.join(root, ".vscodeignore"), "utf8").split("\n").map((line) => line.trim());
    expect(ignored.some((pattern) => pattern === `${file.split("/")[0]}/**` || pattern === file)).toBe(false);
  });

  test("it never opens by itself: nothing starts the extension for it, and no step opens it", () => {
    expect((manifest.activationEvents ?? []).filter((event) => event.startsWith("onWalkthrough"))).toEqual([]);
    const source = readFileSync(path.join(root, "src/extension.ts"), "utf8");
    expect(source).not.toContain("workbench.action.openWalkthrough");
  });

  test("its steps and pages use no em dash", () => {
    for (const step of steps) {
      const page = readFileSync(path.join(root, step.media.markdown!), "utf8");
      expect(`${step.title} ${step.description} ${page}`).not.toMatch(/—/);
    }
  });
});
