import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { parseYamlLocations } from "../../../bundle/sourceLocations.js";
import { findResourceKeyProblems, rejectedResourceKey } from "../../../bundle/resourceKeys.js";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import type { ValidationIssue } from "../../../bundle/validateBundle.js";

// What the CLI prints for each case is in the fixture's README (issue 511).
const sourceFile = (text: string, file = "/b/databricks.yml") => ({ file, doc: parse(text, { merge: true }), text, locations: parseYamlLocations(file, text) });

function check(text: string, cliOutput: unknown = parse(text, { merge: true })) {
  return findResourceKeyProblems(cliOutput, [sourceFile(text)]).map((finding) => ({
    id: `${finding.group}.${finding.key}`,
    line: finding.location?.line,
    title: finding.title,
  }));
}

describe("resource keys with a dot", () => {
  test("a dotted key is an error at its line; a plain key is not", () => {
    const text = "resources:\n  jobs:\n    nightly:\n      name: n\n    nightly.load:\n      name: l\n  schemas:\n    s.x:\n      name: s\n";
    expect(check(text)).toEqual([
      { id: "jobs.nightly.load", line: 5, title: 'The resource key "nightly.load" has a dot, which deploy doesn\'t accept, so deploy may fail.' },
      { id: "schemas.s.x", line: 8, title: 'The resource key "s.x" has a dot, which deploy doesn\'t accept, so deploy may fail.' },
    ]);
  });

  test("the fix names the key with _ in place of each dot", () => {
    const [finding] = findResourceKeyProblems(parse("resources:\n  jobs:\n    a.b.c:\n      name: n\n"), []);
    expect(finding!.fixHint).toContain('Rename it to "a_b_c"');
    expect(finding!.fixHint).toContain("${resources.jobs.a.b.c...}");
    expect(finding!.location).toBeUndefined();
  });

  test.each([
    // #577: before v1.33.0 a bundle deployed before gets its files uploaded before the crash.
    ["v1.32.0", "Otherwise deploy crashes, and jobs deployed before may run the new code with their old settings."],
    ["v0.299.2", "Otherwise deploy crashes, and jobs deployed before may run the new code with their old settings."],
    // From v1.33.0 validate stops on the key, so nothing is uploaded.
    ["v1.33.0", "Otherwise validate and deploy stop on this key."],
    ["Databricks CLI v1.34.1", "Otherwise validate and deploy stop on this key."],
    [undefined, "Otherwise validate and deploy stop on this key."],
  ])("the fix says what CLI %s does with the key", (cliVersion, outcome) => {
    const [finding] = findResourceKeyProblems(parse("resources:\n  jobs:\n    a.b:\n      name: n\n"), [], cliVersion);
    expect(finding!.fixHint).toBe(`Rename it to "a_b" and update any \${resources.jobs.a.b...} references. ${outcome}`);
  });

  test("a key only in a target is found at the target's line, once", () => {
    const text = "targets:\n  dev:\n    resources:\n      pipelines:\n        p.q:\n          name: p\n  prod:\n    resources:\n      pipelines:\n        p.q:\n          name: p\n";
    expect(check(text)).toEqual([expect.objectContaining({ id: "pipelines.p.q", line: 5 })]);
  });

  test("a real target's output, merged into resources, is found at the target's line", () => {
    const text = "targets:\n  prod:\n    resources:\n      pipelines:\n        p.q:\n          name: p\n";
    expect(check(text, { resources: { pipelines: { "p.q": { name: "p" } } } })).toEqual([expect.objectContaining({ id: "pipelines.p.q", line: 5 })]);
  });

  test("a real target's output points at that target's line when other targets have the key too", () => {
    const text = "targets:\n  dev:\n    resources:\n      jobs:\n        a.b:\n          name: d\n  prod:\n    resources:\n      jobs:\n        a.b:\n          name: p\n";
    const output = (target: string) => ({ bundle: { target }, resources: { jobs: { "a.b": { name: "x" } } } });
    expect(check(text, output("prod"))).toEqual([expect.objectContaining({ id: "jobs.a.b", line: 10 })]);
    expect(check(text, output("dev"))).toEqual([expect.objectContaining({ id: "jobs.a.b", line: 5 })]);
  });

  test("the suggested name is one the bundle doesn't use yet", () => {
    // Keys are unique across every resource type and script, so "a_b" and "a_b_2" are both taken.
    const bundle = {
      resources: { jobs: { "a.b": { name: "x" }, a_b: { name: "y" } }, pipelines: { a_b_2: { name: "p" }, "c.d": { name: "q" } } },
      scripts: { c_d: { content: "echo" } },
    };
    const hints = findResourceKeyProblems(bundle, []).map((finding) => finding.fixHint);
    expect(hints[0]).toContain('Rename it to "a_b_3"');
    expect(hints[1]).toContain('Rename it to "c_d_2"');
  });

  test("two dotted keys that would share a suggestion get different ones", () => {
    const hints = findResourceKeyProblems({ resources: { jobs: { "x.y_z": {}, "x_y.z": {} } } }, []).map((finding) => finding.fixHint);
    expect(hints.map((hint) => hint.match(/Rename it to "([^"]+)"/)?.[1])).toEqual(["x_y_z", "x_y_z_2"]);
  });

  test("near miss (resource_key_has_dot): dots elsewhere are fine: in a name, a task key's value, or a field", () => {
    expect(check("resources:\n  jobs:\n    nightly:\n      name: a.b\n      tags:\n        team.name: x\n")).toEqual([]);
  });
});

describe('resource keys with "[" (#1091)', () => {
  test('a key with "[" is an error at its line, and the title names each character', () => {
    const text = "resources:\n  jobs:\n    ok:\n      name: n\n    a[0]:\n      name: b\n  volumes:\n    v.x[1]:\n      name: v\n";
    expect(check(text)).toEqual([
      { id: "jobs.a[0]", line: 5, title: 'The resource key "a[0]" has a "[", which deploy doesn\'t accept, so deploy may fail.' },
      { id: "volumes.v.x[1]", line: 8, title: 'The resource key "v.x[1]" has a dot and a "[", which deploy doesn\'t accept, so deploy may fail.' },
    ]);
  });

  test("the suggested name drops the brackets and is not taken", () => {
    const hints = findResourceKeyProblems({ resources: { jobs: { "a[0]": {}, a_0: {}, "b[x]y": {} } } }, []).map((finding) => finding.fixHint);
    expect(hints[0]).toContain('Rename it to "a_0_2"');
    expect(hints[1]).toContain('Rename it to "b_xy"');
  });

  test("with a real target, the suggestion skips names other targets use, so it can't merge two jobs", () => {
    const text = 'resources:\n  jobs:\n    "load[0]":\n      name: Main job\ntargets:\n  dev: {}\n  prod:\n    resources:\n      jobs:\n        load_0:\n          name: Separate production job\n';
    // The dev target's output has only dev's resources: prod's load_0 is only in the YAML.
    const devOutput = { bundle: { target: "dev" }, resources: { jobs: { "load[0]": { name: "Main job" } } } };
    const [finding] = findResourceKeyProblems(devOutput, [sourceFile(text)]);
    expect(finding!.fixHint).toContain('Rename it to "load_0_2"');
  });

  test("a name hidden by a YAML merge the CLI resolves differently still counts as taken", () => {
    const text =
      'bundle:\n  name: stress\nresources:\n  jobs:\n    "load[0]":\n      name: Main job\ntargets:\n  dev: {}\n  <<:\n    - prod:\n        resources:\n          jobs:\n            other:\n              name: Other job\n    - prod:\n        resources:\n          jobs:\n            load_0:\n              name: Production job\n';
    const devOutput = { bundle: { target: "dev" }, resources: { jobs: { "load[0]": { name: "Main job" } } } };
    const [finding] = findResourceKeyProblems(devOutput, [sourceFile(text)]);
    expect(finding!.fixHint).toContain('Rename it to "load_0_2"');
  });

  test('the suggestion has no "*", which validate rejects from CLI v1.32.0', () => {
    const hints = findResourceKeyProblems({ resources: { jobs: { "load[*]": {}, "a.*": {} } } }, []).map((finding) => finding.fixHint);
    expect(hints[0]).toContain('Rename it to "load"');
    expect(hints[1]).toContain('Rename it to "a"');
  });

  test('near miss: "]", "*" and "[" outside the key are not this finding', () => {
    // The CLI fix (databricks/cli#8109) rejects only "." and "["; "*" is its own validate error from v1.32.0.
    expect(check("resources:\n  jobs:\n    a]b:\n      name: x[0]\n    c*d:\n      name: y\n")).toEqual([]);
  });
});

describe("the CLI's own error for the key, from v1.33.0 (#577)", () => {
  test.each([
    ['resource key "a.b" must not contain "." or "["', "a.b"],
    ['resource key "a[0]" must not contain "." or "["', "a[0]"],
    ['resource key "say \\"hi\\".x" must not contain "." or "["', 'say "hi".x'],
    // Its rule for "*", and any other message, are not this one.
    ['resource key "a*" must not contain "*"', undefined],
    ['reference does not exist: ${var.x}', undefined],
    // An escape only Go has: the CLI's line is kept rather than guessed at.
    ['resource key "a\\x00.b" must not contain "." or "["', undefined],
  ])("%s", (message, key) => {
    expect(rejectedResourceKey(message)).toBe(key);
  });
});

describe("the fixture, as the inspector reads it", () => {
  const bundleRoot = path.resolve(__dirname, "../../fixtures/resource-key-dot");

  /** The fixture's findings, with these errors from the CLI. */
  async function findings(cliErrors: string[] = [], target?: string) {
    // The structural preview prints the YAML as written, so it stands in for the CLI output.
    const config = parse(readFileSync(path.join(bundleRoot, "databricks.yml"), "utf8").replace(/\r\n/g, "\n"), { merge: true }) as ParsedBundleConfig;
    const graph = await extractBundleGraph(config, bundleRoot);
    const reported: ValidationIssue[] = cliErrors.length === 0 ? [] : [
      { code: "PARTIAL_VALIDATION", message: "x", diagnostics: cliErrors.map((message) => ({ severity: "error" as const, message })) },
    ];
    return buildInspectorIssues(graph, config, reported, bundleRoot, target);
  }

  test("each dotted key is an error in the issue list, including the job whose graph ID clashes", async () => {
    const issues = (await findings()).filter((issue) => issue.kind === "resource_key_has_dot");
    expect(issues.map((issue) => [issue.resourceId, issue.severity, path.basename(issue.file ?? ""), issue.line])).toEqual([
      ["resources.jobs.a.tasks.b", "error", "databricks.yml", 15],
      ["resources.pipelines.p.q", "error", "databricks.yml", 33],
    ]);
  });

  test("one mistake is listed once: the CLI's line is left out only for a key the inspector names (#577)", async () => {
    const rejected = (key: string) => `resource key "${key}" must not contain "." or "["`;
    const issues = await findings([rejected("a.tasks.b"), rejected("not.found")], "prod");
    expect(issues.filter((issue) => issue.kind === "resource_key_has_dot").map((issue) => issue.resourceId)).toContain("resources.jobs.a.tasks.b");
    expect(issues.filter((issue) => issue.kind === "cli_diagnostic").map((issue) => issue.title)).toEqual([rejected("not.found")]);
  });
});
