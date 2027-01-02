import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectorFindings } from "../../../bundle/inspectBundle.js";
import { signedOutConfigIn } from "../../signedOutCli.js";

let base: string;
beforeAll(() => { base = mkdtempSync(path.join(os.tmpdir(), "app-names-")); });
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Block = Record<string, unknown>;
const WAREHOUSE = { name: "my-warehouse", sql_warehouse: { id: "1", permission: "CAN_USE" } };
const config = (value_from: string): Block => ({ config: { env: [{ name: "MODE", value: "x" }, { name: "WH", value_from }] } });

async function findings(app: Block, appYaml?: string, more: Block = {}): Promise<string[]> {
  const root = mkdtempSync(path.join(base, "b"));
  mkdirSync(path.join(root, "app"));
  writeFileSync(path.join(root, "app", "app.py"), "print(1)\n");
  if (appYaml !== undefined) writeFileSync(path.join(root, "app", "app.yaml"), appYaml);
  writeFileSync(path.join(root, "databricks.yml"), JSON.stringify({ bundle: { name: "b" }, resources: { apps: { web: { name: "web", source_code_path: "./app", ...app } } }, ...more }, null, 1));
  const { issues } = await inspectorFindings({ ok: true, data: signedOutConfigIn(root) }, root);
  return issues.filter(({ kind }) => kind === "unknown_app_resource").map(({ severity, title, file, line }) => `${severity} ${path.basename(file ?? "")}:${line}: ${title}`);
}

const SAYS = 'App resource "my-warehous" may not exist, so WH may not be set. Did you mean "my-warehouse"?';
const APP_YAML = 'command: ["python", "app.py"]\nenv:\n  - name: WH\n    valueFrom: my-warehous\n';

describe("an app's variable from a resource it doesn't have (#1528)", () => {
  test("is found in the bundle, and in app.yaml on its own line", async () => {
    const inBundle = await findings({ resources: [WAREHOUSE], ...config("my-warehous") });
    expect(inBundle.map((text) => text.replace(/:\d+:/, ":<line>:"))).toEqual([`warning databricks.yml:<line>: ${SAYS}`]);
    expect(await findings({ resources: [WAREHOUSE] }, APP_YAML)).toEqual([`warning app.yaml:4: ${SAYS}`]);
  });

  test("near miss (unknown_app_resource): the right name, and an app whose resources the bundle doesn't list", async () => {
    expect(await findings({ resources: [WAREHOUSE], ...config("my-warehouse") })).toEqual([]);
    expect(await findings({ resources: [WAREHOUSE] }, APP_YAML.replace("my-warehous\n", "my-warehouse\n"))).toEqual([]);
    expect(await findings({}, APP_YAML)).toEqual([]);
    expect(await findings({ ...config("my-warehous") })).toEqual([]);
  });

  test("says nothing when a name isn't known, or app.yaml can't be read", async () => {
    const variables = { which: { description: "none" } };
    expect(await findings({ resources: [{ ...WAREHOUSE, name: "${var.which}" }], ...config("my-warehous") }, undefined, { variables })).toEqual([]);
    expect(await findings({ resources: [WAREHOUSE], ...config("${var.which}") }, undefined, { variables })).toEqual([]);
    expect(await findings({ resources: [WAREHOUSE] }, "env: [")).toEqual([]);
  });

  test("a resource that only one target adds is told apart", async () => {
    const targets = { dev: {}, prod: { resources: { apps: { web: { resources: [{ ...WAREHOUSE, name: "other" }] } } } } };
    expect(await findings({ resources: [WAREHOUSE], ...config("other") }, undefined, { targets })).toEqual([expect.stringContaining('Target "dev": App resource "other" may not exist')]);
  });
});
