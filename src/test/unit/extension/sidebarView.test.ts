import { describe, expect, jest, test } from "@jest/globals";

jest.mock(
  "vscode",
  () => {
    class TreeItem {
      [key: string]: unknown;
      constructor(
        public label: string,
        public collapsibleState?: number,
      ) {}
    }
    class ThemeIcon {
      constructor(
        public id: string,
        public color?: unknown,
      ) {}
    }
    class ThemeColor {
      constructor(public id: string) {}
    }
    class EventEmitter {
      event = () => undefined;
      fire() {}
      dispose() {}
    }
    return { TreeItem, ThemeIcon, ThemeColor, EventEmitter, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 } };
  },
  { virtual: true },
);

import { readFileSync } from "node:fs";
import { BundlesTreeProvider } from "../../../extension/sidebarView.js";
import type { RowStart } from "../../../extension/branchStarts.js";
import { changesRow, type SidebarBundle } from "../../../extension/sidebar.js";

const bundle = (root: string): SidebarBundle => ({
  root,
  name: root.split("/").at(-1)!,
  displayPath: `${root}/databricks.yml`,
  state: "checked",
  count: { problems: 0, notes: 0, graphOnly: 0 },
  contents: undefined,
  cliIssue: undefined,
  checking: false,
  targets: ["dev", "prod"],
});

describe("BundlesTreeProvider", () => {
  // Working out the bundles reads the disk and the Problems panel, and a render asks for
  // every row: once per row made a 150-bundle sidebar take 65 ms on each tab switch.
  test("one render reads the bundles once, however many rows it draws", () => {
    let reads = 0;
    const roots = Array.from({ length: 200 }, (_, i) => `/w/bundle${i}`);
    const tree = new BundlesTreeProvider(
      () => {
        reads++;
        return roots.map(bundle);
      },
      { light: {} as never, dark: {} as never },
      () => ({ start: { branch: "main", leftIt: true, others: [] } }),
    );
    const render = () => {
      const top = tree.getChildren();
      for (const element of top) tree.getTreeItem(element);
      for (const child of tree.getChildren(top[0])) {
        tree.getTreeItem(child);
        for (const target of tree.getChildren(child)) tree.getTreeItem(target);
      }
    };
    render();
    expect(reads).toBe(1);
    tree.refresh();
    render();
    expect(reads).toBe(2);
  });

  test("a render after a refresh shows the bundles as they are now", () => {
    let roots = ["/w/a"];
    const tree = new BundlesTreeProvider(() => roots.map(bundle), { light: {} as never, dark: {} as never }, () => undefined);
    expect(tree.getChildren()).toHaveLength(1);
    roots = ["/w/a", "/w/b"];
    tree.refresh();
    const top = tree.getChildren();
    expect(top.map((element) => "root" in element && element.root)).toEqual(["/w/a", "/w/b"]);
    expect(tree.getTreeItem(top[1]!).label).toBe("b");
  });

  test("a bundle outside the open folders keeps every right-click entry but Reveal in Explorer View (#1257)", () => {
    const bundles = [bundle("/w/a"), { ...bundle("/elsewhere/b"), outsideFolders: true }];
    const tree = new BundlesTreeProvider(() => bundles, { light: {} as never, dark: {} as never }, () => undefined);
    const { contributes } = JSON.parse(readFileSync("package.json", "utf8")) as {
      contributes: { menus: Record<string, Array<{ command: string; when: string }>> };
    };
    const offered = tree.getChildren().map((element) => {
      const { contextValue } = tree.getTreeItem(element);
      const commands = contributes.menus["view/item/context"]!.filter(({ when }) => {
        const [, exact, pattern] = /viewItem (?:== (\S+)|=~ \/(.+)\/)$/.exec(when)!;
        return exact ? contextValue === exact : new RegExp(pattern!).test(contextValue!);
      });
      return new Set(commands.map(({ command }) => command.split(".").at(-1)));
    });
    const kept = ["openBundleFile", "checkAgain", "inspect"];
    expect(offered).toEqual([new Set([...kept, "revealInExplorer"]), new Set(kept)]);
  });

  test("a bundle in a Git repository has a row that opens its changes, and only an open bundle asks for its branch", () => {
    const asked: string[] = [];
    const tree = new BundlesTreeProvider(() => ["/w/a", "/w/b", "/w/plain"].map(bundle), { light: {} as never, dark: {} as never }, (root) => {
      asked.push(root);
      return root === "/w/plain" ? undefined : { start: { branch: "main", ref: "refs/heads/main", leftIt: true, others: [] } };
    });
    const [a, , plain] = tree.getChildren();
    for (const element of tree.getChildren()) tree.getTreeItem(element);
    expect(asked).toEqual([]);
    expect(tree.getChildren(a).map(({ kind }) => kind)).toEqual(["graph", "changes", "problems", "targets"]);
    expect(tree.getChildren(plain).map(({ kind }) => kind)).toEqual(["graph", "problems", "targets"]);
    expect(asked).not.toContain("/w/b");
    const row = tree.getTreeItem(tree.element("changes", "/w/a"));
    expect(row).toMatchObject({
      label: "Changes",
      description: "vs main",
      contextValue: "changes.pick",
      tooltip: "Compares this bundle with where your branch left main. Click to see what changed.",
      command: { command: "databricksBundleInspector.sidebar.openChanges", arguments: [{ kind: "changes", root: "/w/a" }] },
    });
  });

  const develop = { name: "develop", ref: "refs/heads/develop", isOnServer: false };
  test.each<[string, RowStart, string, boolean]>([
    ["vs trunk", { start: { branch: "trunk", ref: "refs/remotes/azure/trunk", leftIt: true, others: [] } }, "Compares this bundle with where your branch left trunk. Click to see what changed.", true],
    ["vs develop", { start: { branch: "main", leftIt: true, others: [] }, picked: develop }, "Compares this bundle with the last commit shared with develop. Click to see what changed.", true],
    // On the picked branch itself it is the one the user came from, as in the tab, or where it started.
    ["vs main", { start: { branch: "main", ref: "refs/heads/main", leftIt: true, others: [] }, picked: develop, onPicked: {} }, "Compares this bundle with where your branch left main. Click to see what changed.", true],
    ["vs feat", { start: { branch: "main", ref: "refs/heads/main", leftIt: true, others: [] }, picked: develop, onPicked: { cameFrom: { name: "feat", ref: "refs/heads/feat", isOnServer: false } } }, "Compares this bundle with the last commit shared with feat. Click to see what changed.", true],
    ["vs main", { start: { branch: "main", ref: "refs/remotes/origin/main", leftIt: true, others: [] }, picked: develop, onPicked: { cameFrom: { name: "main", ref: "refs/heads/main", isOnServer: false } } }, "Compares this bundle with where your branch left main. Click to see what changed.", true],
    ["vs develop", { start: { branch: "develop", ref: "refs/heads/develop", leftIt: true, others: [] }, picked: develop }, "Compares this bundle with where your branch left develop. Click to see what changed.", true],
    ["vs last commit", { start: { leftIt: false, others: [] }, picked: develop, onPicked: {} }, "Compares this bundle with your last commit. Click to see what changed.", true],
    ["vs last commit", { start: { leftIt: false, isLastCommit: true, others: [] } }, "Compares this bundle with your last commit. Click to see what changed.", false],
    // A tag is enough to have something to pick.
    ["vs last commit", { start: { leftIt: false, isLastCommit: true, others: [], hasTags: true } }, "Compares this bundle with your last commit. Click to see what changed.", true],
    ["vs v1.0.1", { start: { current: "main", leftIt: false, isLastCommit: true, others: [], hasTags: true }, picked: { name: "v1.0.1", ref: "refs/tags/v1.0.1" } }, "Compares this bundle with the last commit shared with v1.0.1. Click to see what changed.", true],
    ["pick a branch", { start: { leftIt: false, others: [develop] } }, "This repository has no main or master branch. Click to pick the branch to compare this bundle with.", true],
    // Git hasn't answered yet, or can't.
    ["", {}, "Click to see what changed in this bundle.", false],
  ])("beside Changes it says '%s', and never main by itself", (description, start, tooltip, canPick) => {
    expect(changesRow(start)).toEqual({ description, tooltip, canPick });
  });
});

describe("the last row of a list that leaves bundles out (#1343)", () => {
  const icons = { light: {} as never, dark: {} as never };

  test("comes after the bundles, lists more on a click, and goes when nothing is left out", () => {
    let notShown = 250;
    const tree = new BundlesTreeProvider(() => [bundle("/w/a"), bundle("/w/b")], icons, () => undefined, () => notShown);
    const top = tree.getChildren();
    expect(top.map((element) => element.kind)).toEqual(["bundle", "bundle", "more"]);
    const more = top[2]!;
    expect(tree.getTreeItem(more)).toMatchObject({
      label: "Show 200 more",
      description: "250 not shown",
      contextValue: "more",
      command: { command: "databricksBundleInspector.sidebar.showMore" },
    });
    expect(tree.getChildren(more)).toEqual([]);
    expect(tree.getParent(more)).toBeUndefined();
    notShown = 0;
    tree.refresh();
    expect(tree.getChildren().map((element) => element.kind)).toEqual(["bundle", "bundle"]);
  });
});
