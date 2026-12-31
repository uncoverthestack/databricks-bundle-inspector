import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { locateFix } from "../../../bundle/quickFix.js";

// Bundle values in the wrong brackets (#1296), on the CLI's own output for the structural preview.
const root = path.resolve(__dirname, "../../fixtures/reference-brackets");
const lines = readFileSync(path.join(root, "databricks.yml"), "utf8").split(/\r?\n/);
const recorded = () => JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;

async function findings(edit: (bundle: ParsedBundleConfig) => void = () => undefined) {
  const bundle = recorded();
  edit(bundle);
  return buildInspectorIssues(await extractBundleGraph(bundle, root, { cliVersion: "v1.33.0" }), bundle, [], root);
}
const unfilled = async (...args: Parameters<typeof findings>) => (await findings(...args)).filter(({ kind }) => kind === "bundle_reference_not_filled_in");

/** The line as the quick fix leaves it. */
function fixed({ line, column, fix }: { line?: number; column?: number; fix?: { oldText: string; newText: string } }): string | undefined {
  const text = lines[line! - 1]!;
  const span = fix && locateFix(text, fix.oldText, column!);
  return span && `${text.slice(0, span.start)}${fix.newText}${text.slice(span.end)}`.trim();
}

describe("bundle values in brackets the CLI doesn't fill in (#1296)", () => {
  test("each one is a warning on its own line, and the fix writes it the way the bundle fills it in", async () => {
    const found = await unfilled();
    expect(found.sort((a, b) => a.line! - b.line!).map((issue) => [lines[issue.line! - 1]!.trim(), fixed(issue)])).toEqual([
      ['default: "{{var.region}}-1"', 'default: "${var.region}-1"'],
      ['name: "wrong {{ bundle.target }} ${{ bundle.name }}"', 'name: "wrong ${bundle.target} ${bundle.name}"'],
      ['description: "${ var.region }"', 'description: "${var.region}"'],
      ['node: "{{var.cluster.node_type_id}}"', 'node: "${var.cluster.node_type_id}"'],
      ['several: "${var.region} {{var.region}} ${var.region }"', 'several: "${var.region} ${var.region} ${var.region}"'],
      ['shared: &shared "{{var.region}}"', 'shared: &shared "${var.region}"'],
      ["notebook_path: ${ var.folder }/load.py", "notebook_path: ${var.folder}/load.py"],
      ['region: "${{var.region}}"', 'region: "${var.region}"'],
      ['area: "${var.region }"', 'area: "${var.region}"'],
      ['team: "{{ var.region }}"', 'team: "${var.region}"'],
      ['only: "{{var.region}}"', 'only: "${var.region}"'],
    ]);
    expect(new Set(found.map(({ severity }) => severity))).toEqual(new Set(["warning"]));
  });

  test("it says what is wrong and what to write, on its task", async () => {
    const issue = (await unfilled()).find(({ yamlPath }) => yamlPath?.endsWith("base_parameters.region"));
    expect(issue).toMatchObject({
      taskId: "resources.jobs.wrong.tasks.load",
      title: "${{var.region}} may stay as text, so this setting may get the wrong value.",
      fixHint: "Write ${var.region} instead. The Databricks CLI fills in only ${...}, with no spaces inside, and leaves ${{var.region}} as text.",
    });
  });

  test("a mistake another finding is about is listed once, with this fix", async () => {
    const all = await findings();
    const at = (text: string) => all.filter(({ line }) => lines[line! - 1]?.includes(text)).map((issue) => [issue.kind, fixed(issue)]);
    expect(at("raw_{{var.region}}")).toEqual([["invalid_schema_name", 'name: "raw_${var.region}"']]);
    expect(at("{{var.folder}}/gone")).toEqual([["missing_file", 'file_path: "./${var.folder}/gone.lvdash.json"']]);
    // Not also an undeclared variable called "region ".
    expect(at("area: ").filter(([kind]) => kind !== "unused_parameter")).toEqual([["bundle_reference_not_filled_in", 'area: "${var.region}"']]);
    // Not "pick a target to check it": a target doesn't fill it in either.
    expect(at("${ var.folder }/load.py")).toEqual([["bundle_reference_not_filled_in", "notebook_path: ${var.folder}/load.py"]]);
  });

  test("near miss (bundle_reference_not_filled_in): a job's own values, unknown names, escaped text, a shell script and a description stay quiet", async () => {
    const quiet = [lines.findIndex((line) => line.includes("    right:")) + 1, lines.findIndex((line) => line.startsWith("targets:")) + 1];
    expect((await unfilled()).filter(({ line }) => line! > quiet[0]! && line! < quiet[1]!)).toEqual([]);
    // A variable the bundle doesn't declare may be part of someone's own template.
    expect(await unfilled((bundle) => { bundle.variables = {}; })).toHaveLength(1);
  });

  test("near miss (bundle_reference_not_filled_in): one that every target replaces in its own version of the task (#1453)", async () => {
    const bundle = recorded();
    const regionIn = async () => (await extractBundleGraph(bundle, root, { cliVersion: "v1.33.0" })).unfilledReferences?.filter(({ yamlPath }) => yamlPath.endsWith("base_parameters.region")).length;
    expect(await regionIn()).toBe(1);
    const override = { resources: { jobs: { wrong: { tasks: [{ task_key: "load", notebook_task: { base_parameters: { region: "eu" } } }] } } } };
    bundle.targets = { dev: override, prod: {} };
    expect(await regionIn()).toBe(1);
    bundle.targets = { dev: override, prod: override };
    expect(await regionIn()).toBe(0);
  });

  test("Python that may change the settings before a deploy: not known until a target is picked", async () => {
    const mutators = (bundle: ParsedBundleConfig) => { Object.assign(bundle, { python: { mutators: ["resources:edit"] } }); };
    expect(await unfilled(mutators)).toEqual([]);
    // With a target the CLI's output is what that Python left.
    const picked = await unfilled((bundle) => { mutators(bundle); delete bundle.targets; bundle.bundle!.target = "dev"; });
    expect(picked.map(({ line }) => lines[line! - 1]!.trim())).toContain('region: "${{var.region}}"');
  });
});
