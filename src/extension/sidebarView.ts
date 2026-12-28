import * as vscode from "vscode";
import type { RowStart } from "./branchStarts.js";
import {
  bundleRow,
  changesRow,
  cliRow,
  graphRow,
  graphRowOffersSignIn,
  moreRow,
  notCheckedRow,
  problemsRow,
  profileRow,
  targetsRow,
  type ProblemsRow,
  type SettingRow,
  type SidebarBundle,
  type SidebarCli,
  type SidebarStatus,
} from "./sidebar.js";

export const BUNDLES_VIEW = "databricksBundleInspector.bundles";
export const SETTINGS_VIEW = "databricksBundleInspector.settings";
export const OPEN_TARGET_COMMAND = "databricksBundleInspector.sidebar.openTarget";
export const CHOOSE_CLI_COMMAND = "databricksBundleInspector.chooseCli";

export const OPEN_PROBLEMS_COMMAND = "databricksBundleInspector.sidebar.openProblems";
export const OPEN_NOT_CHECKED_COMMAND = "databricksBundleInspector.sidebar.openNotChecked";
export const INSPECT_COMMAND = "databricksBundleInspector.sidebar.inspect";
export const CHANGES_COMMAND = "databricksBundleInspector.sidebar.openChanges";
export const COMPARE_WITH_COMMAND = "databricksBundleInspector.sidebar.compareWith";
export const SHOW_MORE_COMMAND = "databricksBundleInspector.sidebar.showMore";
export const SIGN_IN_COMMAND = "databricksBundleInspector.sidebar.openSignInTerminal";

/** A row of the Bundles view. Rows are things (a bundle, its graph, its problems, its targets); actions are icons on them. */
export type BundlesElement =
  | { kind: "bundle"; root: string }
  | { kind: "graph"; root: string }
  | { kind: "changes"; root: string }
  | { kind: "problems"; root: string }
  | { kind: "notChecked"; root: string }
  | { kind: "targets"; root: string }
  | { kind: "target"; root: string; target: string };

/** The last row, when the list leaves bundles out. It belongs to no bundle. */
type MoreElement = { kind: "more" };
const MORE: MoreElement = { kind: "more" };

type RowKind = Exclude<BundlesElement["kind"], "target">;

/** VS Code's own icons and theme colours, so a status looks as it does in the Problems and Testing views. */
function statusIcon(status: SidebarStatus): vscode.ThemeIcon {
  switch (status) {
    case "checking":
      return new vscode.ThemeIcon("loading~spin");
    case "pending":
      return new vscode.ThemeIcon("circle-large-outline");
    case "passed":
      return new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed"));
    case "failed":
    case "errors":
      return new vscode.ThemeIcon("error", new vscode.ThemeColor("problemsErrorIcon.foreground"));
    case "problems":
    case "cli_missing":
      return new vscode.ThemeIcon("warning", new vscode.ThemeColor("problemsWarningIcon.foreground"));
  }
}

function problemsIcon(status: ProblemsRow["status"]): vscode.ThemeIcon {
  if (status === "errors") return new vscode.ThemeIcon("error", new vscode.ThemeColor("problemsErrorIcon.foreground"));
  if (status === "problems") return new vscode.ThemeIcon("warning", new vscode.ThemeColor("problemsWarningIcon.foreground"));
  if (status === "notes") return new vscode.ThemeIcon("info", new vscode.ThemeColor("problemsInfoIcon.foreground"));
  if (status === "none") return new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"));
  return new vscode.ThemeIcon("circle-large-outline");
}

export class BundlesTreeProvider implements vscode.TreeDataProvider<BundlesElement | MoreElement> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  // The same object for the same row, so `reveal` finds a row the view already shows.
  private readonly elements = new Map<string, BundlesElement>();
  // The bundles as they were when the view last asked for its top rows. Every row of one
  // render reads this, so a render works them out once, not once per row.
  private snapshot: { list: SidebarBundle[]; byRoot: Map<string, SidebarBundle> } | undefined;

  /**
   * `inspectIcon`: the extension's logo, the same icon as the editor title's Inspect button.
   * `branchStart`: what a bundle's changes are counted from, asked only for a bundle that is open
   * in the view. Nothing outside a Git repository.
   * `notShown`: how many bundles were found but are not in the list.
   */
  constructor(
    private readonly bundles: () => SidebarBundle[],
    private readonly inspectIcon: { light: vscode.Uri; dark: vscode.Uri },
    private readonly branchStart: (root: string) => RowStart | undefined,
    private readonly notShown: () => number = () => 0,
  ) {}

  refresh(): void {
    this.snapshot = undefined;
    this.changed.fire();
  }

  dispose(): void {
    this.changed.dispose();
  }

  private current(): { list: SidebarBundle[]; byRoot: Map<string, SidebarBundle> } {
    if (!this.snapshot) {
      const list = this.bundles();
      this.snapshot = { list, byRoot: new Map(list.map((bundle) => [bundle.root, bundle])) };
    }
    return this.snapshot;
  }

  element(kind: RowKind, root: string): BundlesElement;
  element(kind: "target", root: string, target: string): BundlesElement;
  element(kind: BundlesElement["kind"], root: string, target?: string): BundlesElement {
    const id = elementId(kind, root, target);
    const existing = this.elements.get(id);
    if (existing) return existing;
    const created: BundlesElement = kind === "target" ? { kind, root, target: target ?? "" } : { kind, root };
    this.elements.set(id, created);
    return created;
  }

  getChildren(element?: BundlesElement | MoreElement): (BundlesElement | MoreElement)[] {
    if (!element) {
      // A render starts here: read the bundles afresh.
      this.snapshot = undefined;
      const rows = this.current().list.map((bundle) => this.element("bundle", bundle.root));
      return this.notShown() > 0 ? [...rows, MORE] : rows;
    }
    if (element.kind === "bundle") {
      const bundle = this.find(element.root);
      return [
        this.element("graph", element.root),
        ...(this.branchStart(element.root) ? [this.element("changes", element.root)] : []),
        this.element("problems", element.root),
        // Only when something wasn't checked (#979).
        ...(bundle && notCheckedRow(bundle) ? [this.element("notChecked", element.root)] : []),
        this.element("targets", element.root),
      ];
    }
    if (element.kind === "targets") {
      const bundle = this.find(element.root);
      return bundle ? targetsRow(bundle).targets.map((item) => this.element("target", element.root, item.target)) : [];
    }
    return [];
  }

  getParent(element: BundlesElement | MoreElement): BundlesElement | undefined {
    if (element.kind === "more") return undefined;
    if (element.kind === "target") return this.element("targets", element.root);
    if (element.kind === "bundle") return undefined;
    return this.element("bundle", element.root);
  }

  getTreeItem(element: BundlesElement | MoreElement): vscode.TreeItem {
    if (element.kind === "more") return this.moreItem();
    const bundle = this.find(element.root);
    if (!bundle) return new vscode.TreeItem("");
    const id = elementId(element.kind, element.root, element.kind === "target" ? element.target : undefined);
    // The ids stay the same across refreshes, so VS Code keeps what is selected and expanded.
    const item = (label: string, state = vscode.TreeItemCollapsibleState.None) => {
      const created = new vscode.TreeItem(label, state);
      created.id = id;
      created.contextValue = element.kind;
      return created;
    };

    switch (element.kind) {
      case "bundle": {
        const row = bundleRow(bundle);
        // A sole bundle starts open, so its graph and problems are in view. VS Code then
        // remembers what the user opens or closes.
        const only = this.current().list.length === 1;
        const created = item(row.label, only ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        // Its right-click menu has no Reveal in Explorer View: there is nothing to select (#1257).
        if (bundle.outsideFolders) created.contextValue = "bundle.outside";
        created.description = row.description;
        created.tooltip = row.tooltip;
        created.iconPath = statusIcon(row.status);
        return created;
      }
      case "graph": {
        const row = graphRow(bundle);
        const created = item("Open Graph");
        // The key icon shows only while signing in can fix the target the graph fell back from.
        if (graphRowOffersSignIn(bundle)) created.contextValue = "graph.signIn";
        created.description = row.description;
        created.tooltip = row.tooltip;
        created.iconPath = this.inspectIcon;
        // The graph opens as a file opens from the Explorer.
        created.command = { command: INSPECT_COMMAND, title: "Open Graph", arguments: [element] };
        return created;
      }
      case "changes": {
        const row = changesRow(this.branchStart(element.root) ?? {});
        const created = item("Changes");
        // The branch button shows once Git has named a branch to compare with.
        if (row.canPick) created.contextValue = "changes.pick";
        created.description = row.description;
        created.tooltip = row.tooltip;
        created.iconPath = new vscode.ThemeIcon("git-compare");
        created.command = { command: CHANGES_COMMAND, title: "Open Bundle Changes", arguments: [element] };
        return created;
      }
      case "problems": {
        const row = problemsRow(bundle);
        const created = item("Problems");
        created.description = row.description;
        created.tooltip = row.tooltip;
        created.iconPath = problemsIcon(row.status);
        if (row.canOpen) {
          created.command = { command: OPEN_PROBLEMS_COMMAND, title: "Open the First Problem", arguments: [element] };
        }
        return created;
      }
      case "notChecked": {
        const row = notCheckedRow(bundle);
        const created = item("Not checked");
        created.description = row?.description ?? "";
        created.tooltip = row?.tooltip ?? "";
        // No severity colour: this is about the inspector, not a fault in the bundle.
        created.iconPath = new vscode.ThemeIcon("eye-closed");
        created.command = { command: OPEN_NOT_CHECKED_COMMAND, title: "Show What Wasn't Checked", arguments: [element] };
        return created;
      }
      case "targets": {
        const row = targetsRow(bundle);
        const created = item(
          "Target definitions",
          row.targets.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
        );
        created.description = row.description;
        created.tooltip = row.tooltip;
        created.iconPath = new vscode.ThemeIcon("target");
        return created;
      }
      case "target": {
        const target = targetsRow(bundle).targets.find((candidate) => candidate.target === element.target);
        const created = item(element.target);
        created.description = target?.description ?? "";
        created.tooltip = `Open ${element.target} where the bundle defines it`;
        created.iconPath = new vscode.ThemeIcon("go-to-file");
        created.command = { command: OPEN_TARGET_COMMAND, title: "Open Target", arguments: [element.root, element.target] };
        return created;
      }
    }
  }

  private moreItem(): vscode.TreeItem {
    const row = moreRow(this.notShown());
    const item = new vscode.TreeItem(row?.label ?? "");
    // A new id each time, so the selection does not follow the row to the new end of the list.
    item.id = `more:${this.current().list.length}`;
    item.contextValue = "more";
    item.description = row?.description ?? "";
    item.tooltip = row?.tooltip ?? "";
    item.iconPath = new vscode.ThemeIcon("add");
    item.command = { command: SHOW_MORE_COMMAND, title: "Show More Bundles" };
    return item;
  }

  private find(root: string): SidebarBundle | undefined {
    return this.current().byRoot.get(root);
  }
}

export type SettingsElement = "cli" | "profile";

export class SettingsTreeProvider implements vscode.TreeDataProvider<SettingsElement> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly state: () => { cli: SidebarCli; profile: string | undefined }) {}

  refresh(): void {
    this.changed.fire();
  }

  dispose(): void {
    this.changed.dispose();
  }

  getChildren(element?: SettingsElement): SettingsElement[] {
    return element ? [] : ["cli", "profile"];
  }

  getTreeItem(element: SettingsElement): vscode.TreeItem {
    const { cli, profile } = this.state();
    // A setting opens its choices, as a file opens from the Explorer.
    if (element === "cli") {
      return settingItem(cliRow(cli), "terminal", cli && !cli.ok ? "cli.missing" : "cli", CHOOSE_CLI_COMMAND);
    }
    return settingItem(profileRow(profile), "account", "profile", "databricksBundleInspector.chooseProfile");
  }
}

/** The argument a setting row passes to its command, so the command knows where it was run from. */
export const SIDEBAR_ORIGIN = "sidebar";

function settingItem(row: SettingRow, icon: string, contextValue: string, command: string): vscode.TreeItem {
  const item = new vscode.TreeItem(row.label);
  // Tells the command it came from the sidebar, not the Command Palette.
  item.command = { command, title: row.label, arguments: [SIDEBAR_ORIGIN] };
  item.description = row.description;
  item.tooltip = row.tooltip;
  item.iconPath = row.warning
    ? new vscode.ThemeIcon("warning", new vscode.ThemeColor("problemsWarningIcon.foreground"))
    : new vscode.ThemeIcon(icon);
  item.contextValue = contextValue;
  return item;
}

function elementId(kind: BundlesElement["kind"], root: string, target: string | undefined): string {
  return kind === "target" ? `${kind}:${root}:${target ?? ""}` : `${kind}:${root}`;
}
