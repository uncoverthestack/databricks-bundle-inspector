import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";

type MenuItem = { command: string; when?: string; group?: string };
const root = path.resolve(__dirname, "../../../..");
const { contributes } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  contributes: { commands: Array<{ command: string; title: string }>; menus: Record<string, MenuItem[]> };
};
const OPEN = "databricksBundleInspector.explorer.inspect";
const REVEAL = "databricksBundleInspector.sidebar.revealInExplorer";
const inMenu = (menu: string, command: string) => contributes.menus[menu]!.filter((item) => item.command === command);
const title = (command: string) => contributes.commands.find((item) => item.command === command)?.title;

describe("right-click between the Explorer and the bundle list (#1252)", () => {
  const [entry] = inMenu("explorer/context", OPEN);
  const pattern = new RegExp(/resourceFilename =~ \/(.+?)\/(?: |$)/.exec(entry?.when ?? "")![1]!);

  test.each(["databricks.yml", "databricks.yaml"])("the Explorer offers Open Graph on %s", (name) => {
    expect(title(OPEN)).toBe("Open Graph");
    expect(pattern.test(name)).toBe(true);
  });

  test.each(["databricks.yml.bak", "my-databricks.yml", "databricksXyml", "job.yml", "README.md"])("not on %s", (name) => {
    expect(pattern.test(name)).toBe(false);
  });

  test("not on a folder, nor on a file that is not on disk, such as one in a Git view", () => {
    expect(entry!.when).toContain("!explorerResourceIsFolder");
    expect(entry!.when).toContain("resourceScheme == file");
  });

  test("a bundle offers VS Code's own Reveal in Explorer View on a right-click only, not as a button or on its other rows", () => {
    expect(title(REVEAL)).toBe("Reveal in Explorer View");
    const items = inMenu("view/item/context", REVEAL);
    expect(items).toHaveLength(1);
    expect(items[0]!.group).not.toMatch(/^inline/);
    expect(items[0]!.when).toMatch(/viewItem == bundle$/);
  });

  test.each([OPEN, REVEAL])("%s needs something clicked, so the Command Palette leaves it out", (command) => {
    expect(inMenu("commandPalette", command)).toEqual([{ command, when: "false" }]);
  });
});
