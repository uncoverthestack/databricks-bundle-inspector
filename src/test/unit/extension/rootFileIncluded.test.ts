import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph } from "../../../bundle/graph/bundleGraph.js";
import { rootIncludedFiles } from "../../../bundle/includeFiles.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { signedOutConfigIn } from "../../signedOutCli.js";

// `include: "*.yml"` matches databricks.yml too. The CLI skips it (process_root_includes.go), and
// reading it again listed its findings twice (#1421).
describe("an include that matches the root file (#1421)", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), "dbi-root-included-")); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const TASKS = "resources:\n  jobs:\n    load:\n      tasks:\n        - task_key: a\n        - task_key: a\n";
  const write = (include: string, name = "databricks.yml") => {
    writeFileSync(path.join(root, name), `bundle:\n  name: shop\ninclude:\n  - "${include}"\n${TASKS}`);
    writeFileSync(path.join(root, "more.yml"), "resources: {}\n");
  };

  test.each([["*.yml", "databricks.yml"], ["./*.yml", "databricks.yml"], ["*.y*ml", "databricks.yaml"]])("%s doesn't load %s again", (include, name) => {
    write(include, name);
    expect(rootIncludedFiles(root)).toEqual(["more.yml"]);
  });

  test("a mistake in the root file is listed once", async () => {
    write("*.yml");
    const bundle = signedOutConfigIn(root);
    const kinds = buildInspectorIssues(await extractBundleGraph(bundle, root), bundle, [], root).map((issue) => issue.kind);
    expect(kinds.filter((kind) => kind === "duplicate_task_key")).toHaveLength(1);
    expect(kinds).not.toContain("resource_not_included");
  });

  test("near miss: a file of that name in a folder is loaded", () => {
    write("*/databricks.yml");
    expect(rootIncludedFiles(root)).toEqual([]);
    write("more.yml");
    expect(rootIncludedFiles(root)).toEqual(["more.yml"]);
  });
});
