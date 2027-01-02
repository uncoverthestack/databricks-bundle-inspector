import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectorFindings } from "../../../bundle/inspectBundle.js";
import { signedOutConfigIn } from "../../signedOutCli.js";

let base: string;
let made = 0;
beforeAll(() => { base = mkdtempSync(path.join(os.tmpdir(), "preinit-")); });
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** Nothing these name is there, apart from a folder `src/dir.py`. */
const RESOURCES = `resources:
  jobs:
    nightly:
      tasks:
        - { task_key: script, environment_key: e, spark_python_task: { python_file: ./src/gone.py } }
        - { task_key: notebook, notebook_task: { notebook_path: ./src/nb.py } }
      environments: [{ environment_key: e, spec: { environment_version: "4", dependencies: ["-r ./requirements.txt"] } }]
  pipelines:
    etl: { libraries: [{ file: { path: ./src/gone.sql } }] }
  apps:
    shop: { name: shop, source_code_path: ./app }
  genie_spaces:
    space: { title: s, warehouse_id: w, file_path: ./src/dir.py }
`;

/** Findings about files, with `scripts` as the bundle's own. */
async function about(scripts: string) {
  const root = path.join(base, `b${made++}`);
  mkdirSync(path.join(root, "src/dir.py"), { recursive: true });
  writeFileSync(path.join(root, "databricks.yml"), `bundle: { name: shop }\n${scripts}${RESOURCES}targets: { dev: {}, prod: {} }\n`);
  const { issues } = await inspectorFindings({ ok: true, data: signedOutConfigIn(root) }, root);
  return issues.filter(({ kind }) => /^missing_|check_incomplete/.test(kind));
}

// `bundle validate` runs preinit before it looks for a file: it passes when the script writes the
// file and stops without the script (Databricks CLI v1.34.0, 2027-01-02).
describe("files a preinit script may write (#1537)", () => {
  test("are a note, whichever setting names them, and what is there but no file stays an error", async () => {
    const found = await about("experimental: { scripts: { preinit: make files } }\n");
    expect(found.map(({ kind, severity, title }) => `${severity} ${kind} ${title}`).sort()).toEqual([
      "error missing_file Not a file",
      ...["-r ./requirements.txt", "./app", "./src/gone.py", "./src/gone.sql", "./src/nb.py"].map((file) => `info check_incomplete Not checked: "${file}" isn't there, but this bundle's preinit script may write it.`),
    ]);
  });

  test.each([
    ["no script", ""],
    ["an empty one", 'experimental: { scripts: { preinit: " " } }\n'],
    ["one that runs after the files are looked for", "experimental: { scripts: { postinit: make files, prebuild: make files } }\n"],
  ])("near miss (check_incomplete): %s", async (_what, scripts) => {
    const found = await about(scripts);
    expect(found.every(({ severity }) => severity === "error")).toBe(true);
    expect(found).toHaveLength(6);
  });
});
