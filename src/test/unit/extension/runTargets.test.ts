import { beforeAll, describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { buildInspectorIssues, type InspectorIssue } from "../../../bundle/issues.js";
import { checkRunTarget } from "../../../bundle/runTargets.js";

// One task per case; the run results are in the fixture's README (a serverless job run
// on Databricks CLI v1.24.0). Without a target `bundle validate -o json` returns these
// paths unchanged, so the fixture YAML stands in for the CLI output.
const bundleRoot = path.resolve(__dirname, "../../fixtures/run-targets");
const jobs = path.join(bundleRoot, "src/jobs");

function fixtureConfig(): ParsedBundleConfig {
  const job = parse(readFileSync(path.join(bundleRoot, "resources/run_targets.job.yml"), "utf8")) as {
    resources: Record<string, Record<string, unknown>>;
  };
  return { bundle: { name: "run_targets" }, include: ["resources/*.yml"], resources: job.resources } as ParsedBundleConfig;
}

let issues: InspectorIssue[];

beforeAll(async () => {
  const config = fixtureConfig();
  const graph = await enrichGraphWithFileContent(await extractBundleGraph(config, bundleRoot));
  issues = buildInspectorIssues(graph, config, [], bundleRoot).filter(
    (issue) => issue.kind === "run_target_not_found" || (issue.kind === "excluded_from_sync" && issue.id.startsWith("run-target:")),
  );
});

/** Per task: the finding's code and title, or nothing. */
function finding(task: string) {
  const found = issues.filter((issue) => issue.taskName === task);
  return found.map((issue) => [issue.kind, issue.title]);
}

describe("%run and dbutils.notebook.run targets", () => {
  test("a missing target fails the run", () => {
    expect(finding("run_missing")).toEqual([["run_target_not_found", '%run target "./missing_helper" may not exist.']]);
    expect(finding("nbrun_missing")).toEqual([
      ["run_target_not_found", 'dbutils.notebook.run target "./missing_child" may not exist.'],
    ]);
    expect(finding("nbrun_keyword")).toEqual([
      ["run_target_not_found", 'dbutils.notebook.run target "./missing_child" may not exist.'],
    ]);
  });

  test("a quoted path is checked without its quotes", () => {
    expect(finding("run_quoted")).toEqual([]);
    expect(finding("run_quoted_missing")).toEqual([["run_target_not_found", '%run target "./missing_helper" may not exist.']]);
  });

  test("a close name in the same folder is offered", () => {
    expect(finding("run_typo")).toEqual([
      ["run_target_not_found", '%run target "./helper_bn" may not exist. Did you mean "./helper_nb"?'],
    ]);
  });

  test("a plain file or a folder is not a notebook", () => {
    expect(finding("run_plain_file")).toEqual([["run_target_not_found", '%run target "./helper_plain" may be a file, not a notebook.']]);
    expect(finding("nbrun_plain_file")).toEqual([
      ["run_target_not_found", 'dbutils.notebook.run target "./helper_plain" may be a file, not a notebook.'],
    ]);
    expect(finding("run_folder")).toEqual([["run_target_not_found", '%run target "./somefolder" may be a folder, not a notebook.']]);
  });

  test("a notebook that isn't uploaded gets excluded_from_sync", () => {
    expect(finding("run_gitignored")).toEqual([["excluded_from_sync", 'Add "src/jobs/ignored_nb.py" to sync.include: .gitignore stops it from being deployed, so it may be missing at run time.']]);
  });

  test("notebooks that run are not reported: with or without extension, ../, SQL and .ipynb", () => {
    for (const task of ["run_ok", "run_with_ext", "run_parent", "run_sql_nb", "run_ipynb", "nbrun_ok", "nbrun_with_ext", "nbrun_parent"]) {
      expect({ task, found: finding(task) }).toEqual({ task, found: [] });
    }
  });

  test("paths that can't be checked offline, comments and other objects are not reported", () => {
    for (const task of ["run_absolute", "run_bare", "run_commented", "nbrun_dynamic", "nbrun_other_object"]) {
      expect({ task, found: finding(task) }).toEqual({ task, found: [] });
    }
  });

  test("a path out of the bundle folder may be a workspace notebook the bundle doesn't deploy (#768)", () => {
    for (const task of ["run_outside_bundle", "nbrun_outside_bundle", "run_outside_on_disk"]) {
      expect({ task, found: finding(task) }).toEqual({ task, found: [] });
    }
  });

  test("near miss (#768): a missing notebook in the bundle's top folder is still reported", () => {
    expect(finding("run_bundle_top_missing")).toEqual([["run_target_not_found", '%run target "../../missing_top" may not exist.']]);
  });

  test.each([
    ["nested_typo", "helper_typo", '%run target "./nested_utill" may not exist. Did you mean "./nested_util"?'],
    ["nested_two_deep", "helper_typo", '%run target "./nested_utill" may not exist. Did you mean "./nested_util"?'],
    ["nested_caller_folder", "helper_caller_folder", '%run target "./child_nb" may not exist.'],
    ["nested_plain_file", "helper_plain_run", '%run target "./plain" may be a file, not a notebook.'],
  ])("%s: a wrong %%run in a loaded notebook is reported there (#935)", (task, helper, title) => {
    expect(finding(task)).toEqual([["run_target_not_found", title]]);
    const issue = issues.find((found) => found.taskName === task)!;
    expect([issue.file, issue.line]).toEqual([path.join(bundleRoot, `src/lib/${helper}.py`), 2]);
  });

  test("near miss (#935): a loaded notebook's own neighbour, its notebook.run and paths out of the bundle are not reported", () => {
    for (const task of ["nested_ok", "nested_notebook_run", "nested_outside"]) {
      expect({ task, found: finding(task) }).toEqual({ task, found: [] });
    }
  });

  test("the finding is at the line in the notebook, with the task", () => {
    const [issue] = issues.filter((i) => i.taskName === "run_missing");
    expect(issue).toMatchObject({ severity: "error", file: path.join(jobs, "run_missing.py"), line: 2 });
    const [nbrun] = issues.filter((i) => i.taskName === "nbrun_missing");
    expect(nbrun).toMatchObject({ file: path.join(jobs, "nbrun_missing.py"), line: 2 });
  });
});

describe("checkRunTarget", () => {
  const from = path.join(jobs, "run_ok.py");
  test.each([
    ["./helper_nb", "notebook"],
    ["./helper_nb.py", "notebook"],
    ["../shared/shared_nb", "notebook"],
    ["./missing_helper", "missing"],
    ["./helper_plain", "file"],
    ["./helper_plain.py", "file"],
    ["./somefolder", "folder"],
    ["/Workspace/Shared/x", "unchecked"],
    ["helper_nb", "unchecked"],
    ['"./helper_nb"', "notebook"],
    ["'./missing_helper'", "missing"],
  ])("%s is %s", (target, status) => {
    expect(checkRunTarget(from, target).status).toBe(status);
  });

  describe("with the bundle folder (#768)", () => {
    test.each([
      ["../../../env_config", "outside"],
      ["../../..", "outside"],
      ['"../../../env_config"', "outside"],
      ["../../missing_top", "missing"],
      ["../../src/jobs/helper_nb", "notebook"],
      ["../../src/../../run-targets/src/jobs/helper_nb", "notebook"],
      ["./somefolder", "folder"],
      ["/Workspace/Shared/x", "unchecked"],
    ])("%s is %s", (target, status) => {
      expect(checkRunTarget(from, target, "contains", bundleRoot).status).toBe(status);
    });

    test("a folder whose name starts with .. is in the bundle", () => {
      expect(checkRunTarget(path.join(bundleRoot, "x.py"), "./..cache/nb", "contains", bundleRoot).status).toBe("missing");
    });

    test("the bundle folder itself is in the bundle", () => {
      expect(checkRunTarget(path.join(jobs, "x.py"), "../..", "contains", bundleRoot).status).toBe("folder");
    });

    test("without the bundle folder, a path out of it is looked up on disk as before", () => {
      expect(checkRunTarget(from, "../../../env_config").status).toBe("missing");
    });
  });

  test("a path built at run time is unchecked", () => {
    expect(checkRunTarget(from, null).status).toBe("unchecked");
  });
});
