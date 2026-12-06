import { afterEach, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { includeIssues } from "../../../bundle/issues.js";
import { locateFix } from "../../../bundle/quickFix.js";

const JOB_FILE = "resources:\n  jobs:\n    a_job:\n      name: a\n";

const roots: string[] = [];

function makeBundle(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "include-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

// `include` is what `databricks bundle validate -o json` returns: the expanded file list,
// and no key at all when databricks.yml has no include.
function config(include?: string[]): ParsedBundleConfig {
  return { bundle: { name: "test" }, ...(include ? { include } : {}) } as ParsedBundleConfig;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("include pattern that matches nothing", () => {
  test("suggests the folder that was probably meant, at the line of the entry", () => {
    const root = makeBundle({
      "databricks.yml": "bundle:\n  name: test\ninclude:\n  - resource/*.yml\n",
      "resources/a.yml": JOB_FILE,
    });
    const [issue] = includeIssues(config(), root).filter((i) => i.kind === "include_matches_nothing");
    expect(issue).toMatchObject({
      severity: "warning",
      file: path.join(root, "databricks.yml"),
      line: 4,
    });
    expect(issue?.title).toBe(
      'No files match the include pattern "resource/*.yml", so nothing from it is loaded. Did you mean "resources/*.yml"?',
    );
  });

  test.each([
    ["databricks.yml", "include:\n  - resource/*.yml\n"],
    ["databricks.yaml", "include:\n  - resource/*.yml\n"],
    ["databricks.yml", "include:\n  - \"resource/*.yml\"  # jobs\n"],
    // Windows line endings: the line and the entry are the same.
    ["databricks.yml", "bundle:\r\n  name: test\r\ninclude:\r\n  - resource/*.yml\r\n"],
  ])("offers a fix that replaces exactly the entry in %s: %j", (name, text) => {
    const root = makeBundle({ [name]: text, "resources/a.yml": JOB_FILE });
    const [issue] = includeIssues(config(), root).filter((i) => i.kind === "include_matches_nothing");
    expect(issue?.fix).toEqual({ oldText: "resource/*.yml", newText: "resources/*.yml", title: 'Change to "resources/*.yml"' });
    expect(issue?.file).toBe(path.join(root, name));
    // As the editor gives it: without the line ending.
    const line = text.split(/\r?\n/)[issue!.line! - 1]!;
    const span = locateFix(line, issue!.fix!.oldText, issue!.column!);
    expect(line.slice(0, span!.start) + issue!.fix!.newText + line.slice(span!.end)).toBe(
      line.replace("resource/", "resources/"),
    );
  });

  test("suggests the other YAML extension", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - 'resources/*.yml'\n",
      "resources/a.yaml": JOB_FILE,
    });
    const [issue] = includeIssues(config(), root).filter((i) => i.kind === "include_matches_nothing");
    expect(issue?.title).toContain('Did you mean "resources/*.yaml"?');
  });

  test("says nothing about a pattern with no likely fix, like a template default", () => {
    // Bundles whose resources are written in Python keep `resources/*.yml` while the folder
    // holds only .py files, and Databricks' own default-minimal template has the pattern
    // with no resources folder at all. Both are fine.
    const python = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n  - resources/*/*.yml\n",
      "resources/__init__.py": "",
      "resources/my_job.py": "",
    });
    const minimal = makeBundle({ "databricks.yml": "include:\n  - resources/*.yml\n" });
    expect(includeIssues(config(), python)).toEqual([]);
    expect(includeIssues(config(), minimal)).toEqual([]);
  });

  test("says nothing when the pattern matches a file", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n",
      "resources/a.yml": JOB_FILE,
    });
    expect(includeIssues(config(["resources/a.yml"]), root)).toEqual([]);
  });

  test("leaves an entry without wildcards to the CLI, which reports it itself", () => {
    const root = makeBundle({ "databricks.yml": "include:\n  - resources/missing.yml\n" });
    expect(includeIssues(config(), root)).toEqual([]);
  });
});

describe("resource file that include does not load", () => {
  test("flags a file in a sub-folder when the pattern only covers one level", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n",
      "resources/top.yml": JOB_FILE,
      "resources/jobs/nested.yml": "# jobs\n\nresources:\n  jobs:\n    n:\n      name: n\n",
    });
    const issues = includeIssues(config(["resources/top.yml"]), root);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: "resource_not_included",
      severity: "warning",
      file: path.join(root, "resources/jobs/nested.yml"),
      line: 3,
    });
    expect(issues[0]?.title).toBe(
      '"resources/jobs/nested.yml" defines resources, but no include entry loads it, so they won\'t be deployed.',
    );
  });

  test("flags a file in a sub-folder when the pattern matches no file at all", () => {
    // The CLI output has no include list when nothing matches, as in the docs' own example.
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n",
      "resources/jobs/job.yml": JOB_FILE,
    });
    const issues = includeIssues(config(), root).filter((i) => i.kind === "resource_not_included");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.file).toBe(path.join(root, "resources/jobs/job.yml"));
  });

  test("a misspelled pattern is one finding: the files its suggested fix loads aren't listed again", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - resource/*.yml\n",
      "resources/job.yml": JOB_FILE,
      "resources/jobs/nested.yml": JOB_FILE,
    });
    const issues = includeIssues(config(), root);
    expect(issues.map((i) => [i.kind, path.relative(root, i.file!)])).toEqual([
      ["include_matches_nothing", "databricks.yml"],
      // The suggestion "resources/*.yml" wouldn't load this one either.
      ["resource_not_included", path.join("resources", "jobs", "nested.yml")],
    ]);
  });

  test("stays quiet when an entry without the CLI's list still matches a file", () => {
    // Defensive: a matching entry means the missing list isn't "nothing loaded".
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n  - other/*.yml\n",
      "resources/a.yml": JOB_FILE,
      "other/jobs/b.yml": JOB_FILE,
    });
    expect(includeIssues(config(), root).filter((i) => i.kind === "resource_not_included")).toEqual([]);
  });

  test("adds the ** caveat to the hint when an entry uses it", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/**/*.yml\n",
      "resources/top.yml": JOB_FILE,
      "resources/jobs/nested.yml": JOB_FILE,
    });
    const [issue] = includeIssues(config(["resources/jobs/nested.yml"]), root);
    expect(issue?.file).toBe(path.join(root, "resources/top.yml"));
    expect(issue?.fixHint).toContain('treats "**" like "*"');
  });

  test("flags resource files when databricks.yml has no include at all", () => {
    const root = makeBundle({
      "databricks.yml": "bundle:\n  name: test\n",
      "resources/job.yml": JOB_FILE,
    });
    expect(includeIssues(config(), root).map((i) => i.id)).toEqual(["include:not-included:resources/job.yml"]);
  });

  test("says nothing when the CLI's list has every resource file", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n",
      "resources/a.yml": JOB_FILE,
    });
    expect(includeIssues(config(["resources/a.yml"]), root)).toEqual([]);
  });

  test("reads the CLI's list when it uses Windows separators", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n",
      "resources/a.yml": JOB_FILE,
    });
    expect(includeIssues(config(["resources\\a.yml"]), root)).toEqual([]);
  });

  test("treats a different folder casing in the CLI's list as the same file", () => {
    // On Windows and macOS the CLI keeps the casing of the pattern in its list, so a pattern
    // written `Resources/*.yml` lists `Resources/a.yml` for the folder `resources`. The
    // pattern here is spelled to match on every file system; only the CLI's list differs.
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n",
      "resources/a.yml": JOB_FILE,
    });
    expect(includeIssues(config(["Resources/a.yml"]), root)).toEqual([]);
  });

  test("treats capitals on disk as the same file as the CLI's list", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - Resources/*.yml\n",
      "Resources/B.yml": JOB_FILE,
    });
    expect(includeIssues(config(["resources/b.yml"]), root)).toEqual([]);
  });

  test("a name that differs only in case is another file where the file system tells them apart (#504)", () => {
    const root = makeBundle({ "databricks.yml": "include:\n  - resources/JOB.yml\n", "resources/JOB.yml": JOB_FILE });
    writeFileSync(path.join(root, "resources/job.yml"), JOB_FILE);
    // Two files on Linux; one file, written twice, on a file system that ignores case.
    const twoFiles = readdirSync(path.join(root, "resources")).length === 2;
    const flagged = includeIssues(config(["resources/JOB.yml"]), root)
      .filter((i) => i.kind === "resource_not_included")
      .map((i) => path.relative(root, i.file ?? ""));
    expect(flagged).toEqual(twoFiles ? [path.join("resources", "job.yml")] : []);
  });

  test("says nothing when the include list is not the CLI's expanded answer", () => {
    const root = makeBundle({
      "databricks.yml": "include:\n  - resources/*.yml\n",
      "resources/a.yml": JOB_FILE,
      "other/b.yml": JOB_FILE,
    });
    // Still holds a pattern, as a hand-written fixture does: nothing can be concluded.
    expect(includeIssues(config(["resources/*.yml"]), root)).toEqual([]);
    // No list at all although databricks.yml has include entries.
    expect(includeIssues(config(), root).filter((i) => i.kind === "resource_not_included")).toEqual([]);
  });

  test("leaves out a file the bundle file names, such as a commented-out include", () => {
    const root = makeBundle({
      "databricks.yml":
        "include:\n  - ./resources/job.yml\n  # TODO: uncomment once the table exists\n  # - ./resources/monitoring.yml\n",
      "resources/job.yml": JOB_FILE,
      "resources/monitoring.yml": JOB_FILE,
      "resources/forgotten.yml": JOB_FILE,
    });
    const flagged = includeIssues(config(["resources/job.yml"]), root).map((i) => i.id);
    expect(flagged).toEqual(["include:not-included:resources/forgotten.yml"]);
  });

  test("recognizes commented-out include entries with quotes, trailing comments, CRLF, and # include blocks (#608)", () => {
    const root = makeBundle({
      "databricks.yml": [
        "include:",
        "  - resources/active.yml",
        "  # - \"./resources/double_quoted.yml\"  # disabled in dev",
        "  # - 'resources/single_quoted.yml' # disabled too",
        "# include:",
        "#   # TODO: enable later",
        "#   - ./resources/commented_block.yml",
        "",
      ].join("\r\n"),
      "resources/active.yml": JOB_FILE,
      "resources/double_quoted.yml": JOB_FILE,
      "resources/single_quoted.yml": JOB_FILE,
      "resources/commented_block.yml": JOB_FILE,
      "resources/forgotten.yml": JOB_FILE,
    });
    const flagged = includeIssues(config(["resources/active.yml"]), root).map((i) => i.id);
    expect(flagged).toEqual(["include:not-included:resources/forgotten.yml"]);
  });

  test("does not treat prose comments, descriptions, names, or non-include comments as commented includes (#608)", () => {
    const root = makeBundle({
      "databricks.yml": [
        "bundle:",
        "  name: resources/in_name.yml",
        "include:",
        "  - resources/active.yml",
        "  # replaced resources/prose_in_include.yml with active.yml",
        "  # - replaced resources/list_prose.yml",
        "resources:",
        "  jobs:",
        "    j:",
        "      name: j",
        "      description: see resources/in_description.yml",
        "      # - resources/under_resources.yml",
        "# resources:",
        "#   jobs:",
        "#     # - resources/under_commented_resources.yml",
      ].join("\n"),
      "resources/active.yml": JOB_FILE,
      "resources/in_name.yml": JOB_FILE,
      "resources/prose_in_include.yml": JOB_FILE,
      "resources/list_prose.yml": JOB_FILE,
      "resources/in_description.yml": JOB_FILE,
      "resources/under_resources.yml": JOB_FILE,
      "resources/under_commented_resources.yml": JOB_FILE,
    });
    const flagged = includeIssues(config(["resources/active.yml"]), root).map((i) => i.id);
    expect(flagged).toEqual([
      "include:not-included:resources/in_description.yml",
      "include:not-included:resources/in_name.yml",
      "include:not-included:resources/list_prose.yml",
      "include:not-included:resources/prose_in_include.yml",
      "include:not-included:resources/under_commented_resources.yml",
      "include:not-included:resources/under_resources.yml",
    ]);
  });

  test("flags unincluded files defining resources under targets.<name>.resources at the indented resources line (#608)", () => {
    const root = makeBundle({
      "databricks.yml": "bundle:\n  name: test\n",
      "resources/target_job.yml": [
        "# target-specific resources",
        "targets:",
        "  dev:",
        "    workspace:",
        "      host: https://example.cloud.databricks.com",
        "    resources:",
        "      jobs:",
        "        dev_job:",
        "          name: dev_job",
      ].join("\n"),
      "resources/empty_then_prod.yml": [
        "resources: {}",
        "targets:",
        "  dev:",
        "    resources: {}",
        "  prod:",
        "    resources:",
        "      pipelines:",
        "        p:",
        "          name: p",
      ].join("\r\n"),
      "resources/empty_target.yml": "targets:\n  dev:\n    resources: {}\n    jobs: {}\n",
      "resources/non_databricks_target.yml": "targets:\n  dev:\n    resources:\n      custom:\n        a: {}\n",
    });
    const issues = includeIssues(config(), root);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      kind: "resource_not_included",
      file: path.join(root, "resources/empty_then_prod.yml"),
      line: 6,
    });
    expect(issues[1]).toMatchObject({
      kind: "resource_not_included",
      file: path.join(root, "resources/target_job.yml"),
      line: 6,
    });
  });

  test("ignores files that are not resources of this bundle", () => {
    const root = makeBundle({
      "databricks.yml": "resources:\n  jobs:\n    inline_job:\n      name: inline\n",
      // Another bundle in a sub-folder.
      "sub/databricks.yml": "bundle:\n  name: sub\n",
      "sub/resources/x.yml": JOB_FILE,
      // A hidden folder, a build folder and a YAML file that is not a bundle resource.
      ".hidden/y.yml": JOB_FILE,
      "node_modules/z/z.yml": JOB_FILE,
      "ci/pipeline.yml": "jobs:\n  build:\n    runs-on: ubuntu-latest\n",
      "empty/e.yml": "resources: {}\n",
      "not-yaml/broken.yml": "resources: [unclosed\n",
    });
    expect(includeIssues(config(), root)).toEqual([]);
  });
});
