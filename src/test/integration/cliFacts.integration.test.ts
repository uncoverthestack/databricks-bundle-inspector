import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RECREATE_SETTINGS } from "../../bundle/diff/recreateSettings.js";
import { BundleSchema, databricksCli, inParallel } from "./bundleSchemaSettings.js";
import { blockFacts, CliPlanner, emptyTextFacts, factLines, ownBlocks, settingFacts, type LeavingAnswer } from "./cliFacts.js";
import { startDeployedWorkspace, type DeployedWorkspace } from "./deployedWorkspace.js";

/**
 * What the next deploy does with every resource type and setting, asked of the installed CLI and
 * compared with `docs/databricks-cli-facts.txt` (#1137). The delete and recreate warnings of the
 * Bundle Changes tab rest on it. When a CLI release differs, this fails with the lines that
 * changed: `npm run cli-facts:update` writes them, and `cliFacts.test.ts` then says what to change
 * in the lists the warnings use.
 */
const RECORD = path.resolve(__dirname, "../../../docs/databricks-cli-facts.txt");
const cliVersion = /v\d+\.\d+\.\d+/.exec(spawnSync(databricksCli, ["--version"], { encoding: "utf-8" }).stdout ?? "")?.[0] ?? "unknown";
const recorded = existsSync(RECORD) ? readFileSync(RECORD, "utf-8").trimEnd().split(/\r?\n/) : [];
const isUpdate = process.env.UPDATE_CLI_FACTS === "1";
// A new release differs for everyone at once. The weekly run says so, not somebody's pull request.
const isPullRequest = ["pull_request", "merge_group"].includes(process.env.GITHUB_EVENT_NAME ?? "");
const testRecord = isPullRequest && !recorded[0]?.includes(`${cliVersion}.`) ? test.skip : test;

const HEADER = [
  `# What the next deploy does, asked of Databricks CLI ${cliVersion}. Made by \`npm run cli-facts:update\`, not by hand.`,
  "# type: what happens to a resource that is no longer in the bundle.",
  "# setting: what happens when it is changed, added or removed and what is around it stays. One word when all three are the same.",
  "# block: what happens when all of it comes or goes, where that isn't what the settings in it do.",
  "# recreates: deletes the resource and creates it again. own request: permissions and grants, which are deployed apart. refused: the CLI stops with an error.",
];

let folder: string;
let workspace: DeployedWorkspace;
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "dbi-cli-facts-"));
  workspace = await startDeployedWorkspace();
});
afterAll(async () => {
  await workspace.close();
  await rm(folder, { recursive: true, force: true });
});

describe(`what the next deploy does (${cliVersion})`, () => {
  testRecord("is what the record says, for every type, setting and block", async () => {
    const schema = await BundleSchema.read();
    const planner = new CliPlanner(folder, workspace, cliVersion);
    const types = schema.types();
    const answers = await inParallel(types, (type) => planner.leaving(type), 6);
    const leaving: Record<string, LeavingAnswer> = Object.fromEntries(types.map((type, index) => [type, answers[index]!]));
    const settings = await settingFacts(schema, planner, types);
    const blocks = await blockFacts(schema, planner, settings);

    // The pretend workspace has to follow the CLI. When it doesn't, the answers mean nothing.
    expect(answers.filter(({ answer }) => answer === "deletes").length).toBeGreaterThan(30);
    expect([...settings, ...blocks.plain, ...blocks.recreating].flatMap(({ type, path: parts, errors }) => errors.filter((error) => error.endsWith("nothing changed")).map((error) => `${type}.${parts.join(".")}: ${error}`))).toEqual([]);

    const lines = factLines(leaving, settings, ownBlocks(blocks));
    if (isUpdate) return writeFile(RECORD, `${[...HEADER, "", ...lines].join("\n")}\n`);
    const facts = new Set(recorded.filter((line) => line !== "" && !line.startsWith("#")));
    const now = new Set(lines);
    expect([...[...facts].filter((line) => !now.has(line)).map((line) => `- ${line}`), ...lines.filter((line) => !facts.has(line)).map((line) => `+ ${line}`)]).toEqual([]);
  }, 600_000);

  test("an empty text is no setting, so adding or removing one gives no warning", async () => {
    const schema = await BundleSchema.read();
    const texts = Object.entries(RECREATE_SETTINGS).flatMap(([type, listed]) => schema.settings(type).filter(({ path: [name, ...inside], kind, values }) => inside.length === 0 && name! in listed && kind === "string" && !values));
    expect(texts.length).toBeGreaterThan(60);
    const facts = await emptyTextFacts(schema, new CliPlanner(folder, workspace, cliVersion), texts);
    // An empty dashboard folder is another folder to the CLI. The tab doesn't warn for it.
    expect(facts.filter(({ answers }) => Object.values(answers).some((answer) => answer !== "nothing")).map(({ type, path: [name] }) => `${type}.${name}`)).toEqual(["dashboards.parent_path"]);
  }, 60_000);
});
