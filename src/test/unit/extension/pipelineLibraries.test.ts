import { describe, test, expect, beforeAll, afterAll } from "@jest/globals";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getPipelineLibraryReferences } from "../../../bundle/resources/pipeline.js";

let bundleRoot: string;
let resourcesDir: string;

beforeAll(async () => {
  bundleRoot = await mkdtemp(path.join(tmpdir(), "bdi-pipeline-test-"));
  resourcesDir = path.join(bundleRoot, "resources");
  await mkdir(resourcesDir);
  await mkdir(path.join(bundleRoot, "src", "dlt", "transforms", "nested"), { recursive: true });
  await mkdir(path.join(bundleRoot, "src", "empty"), { recursive: true });
  await writeFile(path.join(bundleRoot, "src", "empty", ".gitkeep"), "", "utf8");
  await writeFile(path.join(bundleRoot, "src", "dlt", "bronze.py"), "# notebook", "utf8");
  await writeFile(path.join(bundleRoot, "src", "dlt", "helpers.py"), "x = 1", "utf8");
  await writeFile(path.join(bundleRoot, "src", "dlt", "transforms", "nested", "a.sql"), "select 1", "utf8");
});

afterAll(async () => {
  await rm(bundleRoot, { recursive: true, force: true });
});

function refsFor(libraries: unknown[]) {
  return getPipelineLibraryReferences(
    { libraries },
    path.join(resourcesDir, "pipelines.yml"),
    resourcesDir,
    bundleRoot,
  ).map((ref) => ({ kind: ref.kind, path: ref.path, exists: ref.exists, checked: ref.checked }));
}

describe("getPipelineLibraryReferences", () => {
  test("finds existing notebook and file sources relative to the declaring YAML file", () => {
    expect(
      refsFor([
        { notebook: { path: "../src/dlt/bronze.py" } },
        { file: { path: "../src/dlt/helpers.py" } },
      ]),
    ).toEqual([
      { kind: "notebook", path: "../src/dlt/bronze.py", exists: true, checked: true },
      { kind: "file", path: "../src/dlt/helpers.py", exists: true, checked: true },
    ]);
  });

  test("treats a notebook path without its extension as not found, as the CLI does", () => {
    expect(refsFor([{ notebook: { path: "../src/dlt/bronze" } }])).toEqual([
      { kind: "notebook", path: "../src/dlt/bronze", exists: false, checked: true },
    ]);
    const [ref] = getPipelineLibraryReferences(
      { libraries: [{ notebook: { path: "../src/dlt/bronze" } }] },
      path.join(resourcesDir, "pipelines.yml"),
      resourcesDir,
      bundleRoot,
    );
    expect(ref?.notebookProblem).toEqual({
      kind: "missing_extension",
      suggestedPath: "../src/dlt/bronze.py",
    });
  });

  test("a path written from the bundle root is not found, as in the CLI (#518)", () => {
    // The CLI reads resources/src/dlt/bronze.py, and the pipeline update fails on the glob.
    expect(
      refsFor([
        { notebook: { path: "src/dlt/bronze.py" } },
        { file: { path: "src/dlt/helpers.py" } },
        { glob: { include: "src/dlt/transforms/**" } },
      ]),
    ).toEqual([
      { kind: "notebook", path: "src/dlt/bronze.py", exists: false, checked: true },
      { kind: "file", path: "src/dlt/helpers.py", exists: false, checked: true },
      { kind: "glob", path: "src/dlt/transforms/**", exists: false, checked: true },
    ]);
  });

  test("reports missing notebook and file sources", () => {
    expect(
      refsFor([
        { notebook: { path: "../src/dlt/missing.py" } },
        { file: { path: "../src/dlt/missing_file.py" } },
      ]),
    ).toEqual([
      { kind: "notebook", path: "../src/dlt/missing.py", exists: false, checked: true },
      { kind: "file", path: "../src/dlt/missing_file.py", exists: false, checked: true },
    ]);
  });

  test("checks folder/** and folder/* globs for at least one file", () => {
    expect(
      refsFor([
        { glob: { include: "../src/dlt/transforms/**" } },
        { glob: { include: "../src/dlt/transforms/*" } },
        { glob: { include: "../src/empty/**" } },
        { glob: { include: "../src/nowhere/**" } },
      ]),
    ).toEqual([
      // nested/a.sql is found recursively by **
      { kind: "glob", path: "../src/dlt/transforms/**", exists: true, checked: true },
      // * only looks directly inside transforms/, which holds a folder but no file
      { kind: "glob", path: "../src/dlt/transforms/*", exists: false, checked: true },
      // only a hidden .gitkeep, which is not a source
      { kind: "glob", path: "../src/empty/**", exists: false, checked: true },
      { kind: "glob", path: "../src/nowhere/**", exists: false, checked: true },
    ]);
  });

  test("reads a wildcard in a file or notebook path as the files it matches, as the CLI does (#1495)", () => {
    expect(
      refsFor([
        { file: { path: "../src/dlt/*.py" } },
        { file: { path: "../src/*/transforms/nested/?.sql" } },
        { notebook: { path: "../src/dlt/[a-c]*.py" } },
      ]),
    ).toEqual([
      { kind: "file", path: "../src/dlt/bronze.py", exists: true, checked: true },
      { kind: "file", path: "../src/dlt/helpers.py", exists: true, checked: true },
      { kind: "file", path: "../src/dlt/transforms/nested/a.sql", exists: true, checked: true },
      { kind: "notebook", path: "../src/dlt/bronze.py", exists: true, checked: true },
    ]);
  });

  test("a wildcard that matches nothing is a missing file, and ** is one folder level (#1495)", () => {
    expect(refsFor([{ file: { path: "../src/dlt/*.scala" } }, { file: { path: "../src/**/a.sql" } }])).toEqual([
      { kind: "file", path: "../src/dlt/*.scala", exists: false, checked: true },
      { kind: "file", path: "../src/**/a.sql", exists: false, checked: true },
    ]);
  });

  test("leaves workspace paths, variables and complex globs unchecked", () => {
    expect(
      refsFor([
        { notebook: { path: "/Users/someone@example.com/pipelines/bronze" } },
        { notebook: { path: "/Workspace/Shared/bronze" } },
        { file: { path: "${var.source_dir}/bronze.py" } },
        { glob: { include: "../src/dlt/*.py" } },
      ]),
    ).toEqual([
      { kind: "notebook", path: "/Users/someone@example.com/pipelines/bronze", exists: false, checked: false },
      { kind: "notebook", path: "/Workspace/Shared/bronze", exists: false, checked: false },
      { kind: "file", path: "${var.source_dir}/bronze.py", exists: false, checked: false },
      { kind: "glob", path: "../src/dlt/*.py", exists: false, checked: false },
    ]);
  });

  test("ignores libraries that are not local sources", () => {
    expect(refsFor([{ jar: "dbfs:/libs/a.jar" }, { maven: { coordinates: "a:b:1" } }, null])).toEqual([]);
  });
});
