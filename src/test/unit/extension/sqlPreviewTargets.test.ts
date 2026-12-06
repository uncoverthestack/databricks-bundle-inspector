import { describe, expect, it } from "@jest/globals";
import type { BundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { openSqlPreview, SqlPreviewContentProvider, SqlPreviewHoverProvider, SqlPreviewIndex } from "../../../extension/sqlPreview.js";

// Values each graph would hold, as the CLI merges them for a target. The merge rules were
// run live (CLI v1.30.0, 2026-12-04): the target_* cases in scripts/stress-sql-parameters.cases.json.
const FILE = "/b/sql/q.sql";

function graph(tasks: Array<{ name: string; parameters: Record<string, string>; jobParameters?: Record<string, string>; variable?: string }>): BundleGraph {
  return {
    nodes: tasks.map((t) => ({
      displayName: t.name,
      taskData: {
        fileReferences: [{ referenceType: "sql", resolvedPath: FILE }],
        taskParameterReferences: Object.entries(t.parameters).map(([name, value]) => ({ name, value })),
        jobParameterReferences: Object.entries(t.jobParameters ?? {}).map(([name, value]) => ({ name, default: value })),
        variableReferences: t.variable ? [{ yamlPath: `tasks.${t.name}.sql_task.parameters.${t.variable}` }] : [],
        nestedTask: undefined,
      },
    })),
  } as unknown as BundleGraph;
}

function hover(index: SqlPreviewIndex, line: string): string {
  const document = { uri: { scheme: "file", toString: () => `file://${FILE}` }, fileName: FILE, lineAt: () => ({ text: line }) };
  const result = new SqlPreviewHoverProvider(index).provideHover(document as never, { line: 0, character: line.indexOf("{{") } as never);
  return (result?.contents as unknown as { value: string }).value;
}

describe("SQL hover and the target picked in the graph", () => {
  const outside = graph([{ name: "q", parameters: { schema: "sales" } }]);
  const staging = graph([{ name: "q", parameters: { schema: "staging_sales" } }, { name: "Q", parameters: { schema: "copy" } }]);

  it("uses values outside any target when the graph shows none", () => {
    const index = new SqlPreviewIndex();
    index.set("/b", outside);
    const text = hover(index, "FROM {{schema}}.t");
    expect(text).toContain("Databricks will run this line as:");
    expect(text).toContain("'sales'");
    expect(text).toContain("outside any target; a target can change them");
  });

  it("follows the target picked in the graph, with every task the target has", () => {
    const index = new SqlPreviewIndex();
    index.set("/b", outside);
    index.setPicked("/b", { target: "staging", graph: staging });
    const text = hover(index, "FROM {{schema}}.t");
    expect(text).toContain("(target staging)");
    expect(text).toContain("'staging_sales'");
    expect(text).toContain("'copy'");
    expect(text).not.toContain("'sales'");
    expect(text).not.toContain("a target can change them");
  });

  it("says when the picked target fell back for a sign-in", () => {
    const index = new SqlPreviewIndex();
    index.set("/b", outside);
    index.setPicked("/b", { target: "staging", fellBackCode: "login_expired" });
    const text = hover(index, "FROM {{schema}}.t");
    expect(text).toContain("staging needs a sign-in");
    expect(text).toContain("'sales'");
    expect(text).not.toContain("(target staging)");
  });

  it("says when the picked target fell back for another reason", () => {
    const index = new SqlPreviewIndex();
    index.set("/b", outside);
    index.setPicked("/b", { target: "staging", fellBackCode: "timeout" });
    expect(hover(index, "FROM {{schema}}.t")).toContain("staging couldn't be checked");
  });

  it("goes back to values outside any target when the graph closes or shows another bundle", () => {
    const index = new SqlPreviewIndex();
    index.set("/b", outside);
    index.setPicked("/b", { target: "staging", graph: staging });
    index.setPicked("", undefined);
    expect(hover(index, "FROM {{schema}}.t")).toContain("'sales'");
    index.setPicked("/other", { target: "staging", graph: staging });
    expect(hover(index, "FROM {{schema}}.t")).not.toContain("(target staging)");
  });

  it("keeps the job parameter over the target's task value", () => {
    const index = new SqlPreviewIndex();
    index.set("/b", outside);
    index.setPicked("/b", { target: "staging", graph: graph([{ name: "q", parameters: { schema: "staging_sales" }, jobParameters: { schema: "finance" } }]) });
    const text = hover(index, "FROM {{schema}}.t");
    expect(text).toContain("'finance'");
    expect(text).toContain("Run now can change job parameters");
  });

  it("notes --var and BUNDLE_VAR_ only when a value on the line comes from a variable", () => {
    const index = new SqlPreviewIndex();
    index.set("/b", outside);
    index.setPicked("/b", { target: "staging", graph: graph([{ name: "q", parameters: { cat: "stg_cat", schema: "s" }, variable: "cat" }]) });
    expect(hover(index, "FROM {{cat}}.t")).toContain("--var or BUNDLE\\_VAR\\_");
    expect(hover(index, "FROM {{schema}}.t")).not.toContain("--var");
  });
});

describe("SQL hover cases and the whole-file preview", () => {
  const index = () => {
    const i = new SqlPreviewIndex();
    i.set("/b", graph([{ name: "q", parameters: { d: "{{job.start_time.iso_date}}", v: "${var.cat}", r: "x" } }]));
    return i;
  };

  it("says a tab inside the braces isn't filled, and a reference in the file stays", () => {
    expect(hover(index(), "SELECT {{\tr}}")).toContain("only spaces are allowed");
    expect(hover(index(), "SELECT {{job.id}}")).toContain("Not filled in SQL files");
  });

  it("shows run-time values and variables as placeholders, with their notes", () => {
    const text = hover(index(), "SELECT {{d}}, {{v}}, {{missing}}");
    expect(text).toContain("‹job start time›");
    expect(text).toContain("Filled in when the job runs");
    expect(text).toContain("‹variable cat›");
    expect(text).toContain("depends on the target");
    expect(text).toContain("not passed, stays as written");
  });

  it("gives no hover outside a placeholder or in a file no task runs", () => {
    const provider = new SqlPreviewHoverProvider(index());
    const doc = (fileName: string) => ({ uri: { scheme: "file" }, fileName, lineAt: () => ({ text: "SELECT {{r}}" }) });
    expect(provider.provideHover(doc(FILE) as never, { line: 0, character: 0 } as never)).toBeUndefined();
    expect(provider.provideHover(doc("/b/other.sql") as never, { line: 0, character: 8 } as never)).toBeUndefined();
  });

  it("shows one line per for-each item written in the bundle", () => {
    const i = new SqlPreviewIndex();
    const inner = { fileReferences: [{ referenceType: "sql", resolvedPath: FILE }], taskParameterReferences: [{ name: "r", value: "{{input}}" }], jobParameterReferences: [], variableReferences: [] };
    i.set("/b", { nodes: [{ displayName: "loop", taskData: { fileReferences: [], taskParameterReferences: [], jobParameterReferences: [], variableReferences: [], nestedTask: inner, forEachInputs: '["eu", "us"]' } }] } as unknown as BundleGraph);
    const text = hover(i, "WHERE r = {{r}}");
    expect(text).toContain("item 1:");
    expect(text).toContain("'eu'");
    expect(text).toContain("item 2:");
    expect(text).toContain("'us'");
  });

  it("fills the whole file for the preview, and asks which task when several run it", async () => {
    const vscode = await import("vscode");
    (vscode.workspace as Record<string, unknown>).openTextDocument = async () => ({ getText: () => "SELECT {{r}};\n-- {{r}}" });
    const i = new SqlPreviewIndex();
    i.set("/b", graph([{ name: "a", parameters: { r: "one" } }, { name: "b", parameters: { r: "two" } }]));
    const provider = new SqlPreviewContentProvider(i);
    expect(await provider.provideTextDocumentContent({ fragment: encodeURIComponent(FILE), query: "1" } as never)).toBe("SELECT 'two';\n-- 'two'");

    const opened: unknown[][] = [];
    (vscode.commands as Record<string, unknown>).executeCommand = async (...args: unknown[]) => { opened.push(args); };
    (vscode.window as Record<string, unknown>).showQuickPick = async (items: Array<{ label: string }>) => items[1];
    await openSqlPreview(i, `file://${FILE}`);
    expect(opened[0]?.[0]).toBe("vscode.diff");
    expect(opened[0]?.[3]).toBe("q.sql ↔ as run by b (preview)");

    (vscode.window as Record<string, unknown>).showQuickPick = async () => undefined;
    await openSqlPreview(i, `file://${FILE}`);
    expect(opened).toHaveLength(1);
    provider.dispose();
  });

  it("refreshes open preview tabs when the bundle graph, target, or SQL file changes", async () => {
    const vscode = await import("vscode");
    const previewUri = { scheme: "dbi-sql-preview", fragment: encodeURIComponent(FILE), query: "0" };
    (vscode.workspace as unknown as { textDocuments: unknown[] }).textDocuments = [{ uri: previewUri }];
    const i = new SqlPreviewIndex();
    const provider = new SqlPreviewContentProvider(i);
    const fired: unknown[] = [];
    const sub = provider.onDidChange((uri) => fired.push(uri));

    i.set("/b", graph([{ name: "q", parameters: { schema: "sales" } }]));
    i.setPicked("/b", { target: "staging", graph: graph([{ name: "q", parameters: { schema: "staging_sales" } }]) });
    provider.refresh(FILE);
    i.forget("/b");

    expect(fired).toEqual([previewUri, previewUri, previewUri, previewUri]);
    sub.dispose();
    provider.dispose();
    (vscode.workspace as unknown as { textDocuments: unknown[] }).textDocuments = [];
  });

  it("shows hover for a picked target even when no outside-target graph exists yet", () => {
    const i = new SqlPreviewIndex();
    i.setPicked("/b", { target: "staging", graph: graph([{ name: "q", parameters: { schema: "staging_sales" } }]) });
    const text = hover(i, "SELECT {{schema}}");
    expect(text).toContain("(target staging)");
    expect(text).toContain("'staging_sales'");
  });

  it("shows task 2's value when task 1 leaves a reference name unpassed and task 2 shadows it", () => {
    const i = new SqlPreviewIndex();
    i.set("/b", graph([
      { name: "first", parameters: {} },
      { name: "second", parameters: { "job.id": "custom" } },
    ]));
    const text = hover(i, "SELECT {{job.id}}");
    expect(text).toContain("second");
    expect(text).toContain("'custom'");
    expect(text).toContain("not filled in SQL files, stays as written");
  });
});
