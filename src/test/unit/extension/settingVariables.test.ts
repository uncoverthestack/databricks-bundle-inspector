import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { findUnresolvedSettingVariables, rejectedVariable, suggestReference } from "../../../bundle/settingVariables.js";

// Misspelled variables outside tasks (#229) and a bare ${var} (#1163), on the CLI's own output for
// the structural preview. settingVariablesCli.integration.test.ts asks the CLI about each rule.
const root = path.resolve(__dirname, "../../fixtures/setting-variables");
const recorded = () => JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

async function findings(cliVersion = "v1.33.0", cliSays: string[] = []) {
  const bundle = recorded();
  const graph = await extractBundleGraph(bundle, root, { cliVersion });
  const diagnostics = cliSays.map((message) => ({ severity: "error" as const, message }));
  return buildInspectorIssues(graph, bundle, diagnostics.length > 0 ? [{ code: "BUNDLE_DIAGNOSTICS", message: "", diagnostics }] : [], root);
}

const unresolved = async (cliVersion?: string) => (await findings(cliVersion)).filter((issue) => issue.kind === "unresolved_variable");
/** The one line of a fixture file that holds a text. */
const lineOf = (file: string, text: string) => {
  const lines = readFileSync(path.join(root, file), "utf8").split(/\r?\n/).flatMap((line, index) => (line.includes(text) ? [index + 1] : []));
  if (lines.length !== 1) throw new Error(`${file} has ${lines.length} lines with ${text}`);
  return `${file}:${lines[0]}`;
};
const placeOf = (issue: { file?: string; line?: number }) => `${path.relative(root, issue.file!).split(path.sep).join("/")}:${issue.line}`;

describe("unresolved variables outside tasks", () => {
  test("each one is an error at its own line, with the targets it fails when that isn't all", async () => {
    const found = Object.fromEntries((await unresolved()).map((issue) => [issue.detail, placeOf(issue)]));
    const yml = "resources/settings.yml";
    expect(found).toEqual({
      viewr: lineOf("databricks.yml", "${var.viewr}"),
      typo_in_default: lineOf("databricks.yml", "${var.typo_in_default}"),
      'typo_in_prod_tag (target "prod")': lineOf("databricks.yml", "${var.typo_in_prod_tag}"),
      'regins is given a value but isn\'t defined (targets "prod", "staging")': lineOf("databricks.yml", "[us-west-2]"),
      'typo_in_anchor (targets "dev", "staging")': lineOf("databricks.yml", "${var.typo_in_anchor}"),
      'ownr (targets "dev", "staging")': lineOf(yml, "${var.ownr}"),
      'owner (its value uses typo_in_prod, which has no value) (target "prod")': lineOf(yml, "${var.owner}"),
      "passes_it_on (its value uses only_here, which has no value)": lineOf(yml, "${var.passes_it_on}"),
      mail: lineOf(yml, "${var.mail}"),
      "cluster.node_type": lineOf(yml, "${var.cluster.node_type}"),
      regon: lineOf(yml, "${var.regon}"),
      "clustr.node_type_id": lineOf(yml, "${var.clustr.node_type_id}"),
      "regions[3]": lineOf(yml, "${var.regions[3]}"),
      "${var} names no variable": lineOf(yml, "${var} in"),
    });
    expect(new Set((await unresolved()).map((issue) => issue.severity))).toEqual(new Set(["error"]));
  });

  test("near miss (unresolved_variable): a declared variable, one with no value, escaped text, a key and a sign-in setting get none", async () => {
    const text = JSON.stringify(await unresolved());
    for (const quiet of ["no_default", "kept_as_text", "key_is_text", "typo_in_profile", '"owner"']) expect(text).not.toContain(quiet);
  });

  test("near miss: a mistake that something uses is listed there, not again at the variable's own value", async () => {
    expect((await unresolved()).filter((issue) => issue.detail?.includes("only_here"))).toHaveLength(1);
  });

  test("a target's value for an undeclared variable: the fix names the declared one it looks like", async () => {
    const hint = (await unresolved()).find((issue) => issue.detail?.startsWith("regins"))?.fixHint;
    expect(hint).toBe("Rename it to regions if you meant that one, or define regins under the bundle's own variables.");
  });

  test("near miss: an undeclared variable that a target sets and a setting uses is listed where it is used", async () => {
    expect((await unresolved()).filter((issue) => issue.detail?.startsWith("mail")).map((issue) => issue.detail)).toEqual(["mail"]);
  });

  test("near miss: a variable that a target sets with a lookup gets none, and a misspelled one beside it does", () => {
    const lookup = { lookup: { warehouse: "main" } };
    const bundle = {
      variables: { bare: { description: "set by each target" }, broken: { default: "${var.gone}" } },
      resources: { dashboards: { a: { warehouse_id: "${var.bare}" }, b: { warehouse_id: "${var.broken}" }, c: { warehouse_id: "${var.baer}" } } },
      targets: { dev: { variables: { bare: lookup, broken: lookup } }, prod: { variables: { bare: "abc", broken: "abc" } } },
    } as never;
    expect(findUnresolvedSettingVariables(bundle, [], undefined).map(({ variable, targets }) => [variable, targets])).toEqual([["baer", []]]);
  });

  test("a CLI older than v1.15.0 doesn't know $${...}, so it reads it as a reference", async () => {
    expect((await unresolved("v1.14.0")).map((issue) => issue.detail)).toContain("kept_as_text");
  });

  test("the resource and YAML path say which setting it is", async () => {
    const tag = (await unresolved()).find((issue) => issue.detail?.startsWith("typo_in_prod_tag"));
    expect(tag).toMatchObject({ resourceId: "resources.jobs.settings", yamlPath: "targets.prod.resources.jobs.settings.tags.only_prod" });
  });

  test("the CLI's own line for the same variable isn't listed too, and any other line is kept", async () => {
    const issues = await findings("v1.33.0", ["reference does not exist: ${var.mail}", "reference does not exist: ${var.elsewhere}", "something else"]);
    expect(issues.filter((issue) => issue.id.startsWith("validation:")).map((issue) => `${issue.title}${issue.detail ?? ""}`)).toEqual([
      expect.stringContaining("${var.elsewhere}"),
      expect.stringContaining("something else"),
    ]);
  });
});

describe("with a target picked", () => {
  // What `bundle validate -t t` prints when it stops at a variable: variables carry `value`, and
  // the CLI has filled some settings in and built others from them.
  const file = { file: "databricks.yml", text: "", locations: undefined };
  const at = (paths: string[]) => new Map(paths.map((name, index) => [name, { file: "databricks.yml", line: index + 1, column: 1 }]));

  test("a setting the CLI filled in partly is found by its reference, and one it built itself isn't listed", () => {
    const found = findUnresolvedSettingVariables(
      { workspace: { root_path: "/Workspace/Users/me/${var.typo}", file_path: "/Workspace/Users/me/${var.typo}/files" } } as never,
      [{ ...file, doc: { workspace: { root_path: "/Workspace/Users/${workspace.current_user.userName}/${var.typo}" } }, locations: at(["workspace.root_path"]) }],
      "t",
    );
    expect(found.map(({ variable, yamlPath }) => [variable, yamlPath])).toEqual([["typo", "workspace.root_path"]]);
  });

  test("a variable's value is found where the target or the bundle writes it", () => {
    const output = { variables: { a: { default: "x", value: "${var.typo}" } } } as never;
    for (const [doc, place] of [
      [{ targets: { t: { variables: { a: "${var.typo}" } } } }, "targets.t.variables.a"],
      [{ targets: { t: { variables: { a: { default: "${var.typo}" } } } } }, "targets.t.variables.a.default"],
      [{ variables: { a: { default: "${var.typo}" } } }, "variables.a.default"],
    ] as const) {
      expect(findUnresolvedSettingVariables(output, [{ ...file, doc, locations: at([place]) }], "t").map((found) => found.yamlPath)).toEqual([place]);
    }
  });

  test("an item the CLI moved in a list is still found", () => {
    const output = { permissions: [{ level: "CAN_VIEW", user_name: "a" }, { level: "CAN_VIEW", user_name: "${var.typo}" }] } as never;
    const doc = { permissions: [{ level: "CAN_VIEW", user_name: "${var.typo}" }] };
    expect(findUnresolvedSettingVariables(output, [{ ...file, doc, locations: at(["permissions[0].user_name"]) }], "t")[0]?.location?.line).toBe(1);
  });
});

describe("suggestReference", () => {
  const bundle = { variables: { cluster: { type: "complex", default: { node_type_id: "x", tags: { owner: "me" } } }, catalog: { default: "main" }, chained: { default: "${var.cluster}" } } } as never;

  test.each([
    ["clustr", "cluster"],
    ["clustr.node_type_id", "cluster.node_type_id"],
    ["cluster.node_typ_id", "cluster.node_type_id"],
    ["cluster.tag.owner", "cluster.tags.owner"],
    ["cluster.tags.ownr", "cluster.tags.owner"],
    // Two mistakes, nothing close, or a value that isn't written out: no guess.
    ["clustr.node_typ_id", undefined],
    ["warehouse", undefined],
    ["chained.node_typ_id", undefined],
    ["catalog.name", undefined],
  ])("%s gives %s", (written, expected) => {
    expect(suggestReference(bundle, written)).toBe(expected);
  });
});

test("rejectedVariable reads only the CLI's message for a variable", () => {
  expect(rejectedVariable("reference does not exist: ${var.a.b}")).toBe("a.b");
  expect(rejectedVariable("reference does not exist: ${workspace.stot_path}")).toBeUndefined();
});
