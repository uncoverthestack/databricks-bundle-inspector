import { describe, expect, it } from "@jest/globals";
import type { BundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { SqlPreviewHoverProvider, SqlPreviewIndex } from "../../../extension/sqlPreview.js";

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
