import { describe, expect, test } from "@jest/globals";
import { changedFiles, countEdits, foldAlike } from "../../../bundle/diff/words/bundleChanges.js";
import { settingAsText, settingsBehind } from "../../../bundle/diff/words/bundleSettings.js";
import { changedBundle, copiedLines } from "../../changedBundle.js";

/** What the Bundle Changes tab says of a change to the bundle's own settings (#1136). */

const TARGETS = "targets: { dev: {}, prod: {} }\n";
/** Each change as the tab says it. */
const said = async (old: string, now: string, options: Parameters<typeof changedBundle>[2] = { target: "dev" }) => {
  const { settings, diff } = await changedBundle(old, now, options);
  return settings.map((setting) => settingAsText(setting, diff.targets.length));
};

describe("a change to the bundle's own settings says what it is about", () => {
  test("a setting by its path in databricks.yml, and what people named by its name", async () => {
    const old = `bundle: { name: shop }
workspace: { file_path: /Shared/a }
permissions: [{ group_name: team, level: CAN_VIEW }]
artifacts: { lib: { type: whl, path: ./lib } }
experimental: { scripts: { predeploy: ./a.sh } }
sync: { exclude: [tmp] }
run_as: { user_name: a@b.c }
${TARGETS}`;
    const now = `bundle: { name: shop }
workspace: { file_path: /Shared/b }
permissions: [{ group_name: team, level: CAN_MANAGE }, { user_name: a@b.c, level: CAN_VIEW }]
artifacts: { lib: { type: whl, path: ./src } }
experimental: { scripts: { predeploy: ./b.sh } }
sync: { exclude: [tmp, "*.csv"] }
run_as: { service_principal_name: robot }
${TARGETS}`;
    expect((await said(old, now)).sort()).toEqual([
      "added to permissions: user_name: a@b.c, level: CAN_VIEW",
      "added to sync.exclude: *.csv",
      "artifact lib path changed: ~~./lib~~ → ./src",
      "permission team changed: ~~CAN_VIEW~~ → CAN_MANAGE",
      "run_as changed: ~~user_name: a@b.c~~ → service_principal_name: robot",
      "script predeploy changed: ~~./a.sh~~ → ./b.sh",
      "workspace.file_path changed: ~~/Shared/a~~ → /Shared/b",
    ]);
  });

  test("a variable by its name, however its value changed", async () => {
    const variables = (text: string) => `variables: { ${text} }\n${TARGETS}`;
    for (const [old, now, expected] of [
      ["size: { default: 1 }", "size: { default: 2 }", "variable size changed: ~~1~~ → 2"],
      ["size: { default: 1 }", "size: { default: 1 }, node: { default: i3 }", "variable node added: i3"],
      ["size: { default: 1 }, node: { default: i3 }", "size: { default: 1 }", "variable node removed: ~~i3~~"],
      ["size: { description: s }", "size: { description: s, default: 1 }", "variable size default added: 1"],
      ["size: { description: s, default: 1 }", "size: { description: s }", "variable size default removed: ~~1~~"],
      ["size: { description: s, default: 1 }", "size: { description: t, default: 1 }", "variable size description changed: ~~s~~ → t"],
      ["c: { default: { node_type_id: i3, num_workers: 1 } }", "c: { default: { node_type_id: i4, num_workers: 1 } }", "variable c node_type_id changed: ~~i3~~ → i4"],
      ["c: { default: [{ a: 1 }] }", "c: { default: [{ a: 1 }, { b: 2 }] }", "added to variable c: b: 2"],
      ['w: { lookup: { warehouse: Small } }', 'w: { lookup: { warehouse: Big } }', "variable w lookup.warehouse changed: ~~Small~~ → Big"],
    ] as const) {
      expect(await said(variables(old), variables(now))).toEqual([expected]);
    }
  });

  test("a secret's value is never in the words", async () => {
    const variable = (value: string) => `variables: { token: { sensitive: true, default: ${value} } }\nresources: { jobs: { a: { tags: { t: "\${var.token}" } } } }\n${TARGETS}`;
    const { settings, changes } = await changedBundle(variable("old-secret"), variable("new-secret"), { target: "dev" });
    expect(settings.map((setting) => settingAsText(setting, 2))).toEqual(["variable token changed: ****, used by 1 resource"]);
    expect(JSON.stringify([settings, changes])).not.toMatch(/old-secret|new-secret/);
  });

  test("a target that came or went, whichever target is in view", async () => {
    const targets = (...names: string[]) => `targets: { ${names.map((name) => `${name}: {}`).join(", ")} }\n`;
    for (const target of ["dev", null]) {
      expect(await said(targets("dev", "qa"), targets("dev", "staging"), { target })).toEqual(["target ~~qa~~ removed", "target staging added"]);
    }
  });
});

describe("a setting and the targets", () => {
  const bundle = (shared: string, prod: string) => `variables: { size: { default: ${shared} } }\ntargets: { dev: {}, prod: { variables: { size: ${prod} } } }\n`;

  test("each target has its own value, and says where another one is", async () => {
    expect(await said(bundle("1", "5"), bundle("2", "6"), { target: "dev" })).toEqual(["variable size changed: ~~1~~ → 2 (differs in prod)"]);
    expect(await said(bundle("1", "5"), bundle("2", "6"), { target: "prod" })).toEqual(["variable size changed: ~~5~~ → 6 (differs in dev)"]);
    expect(await said(bundle("1", "5"), bundle("2", "5"), { target: "dev" })).toEqual(["variable size changed: ~~1~~ → 2 (dev only)"]);
    expect(await said(bundle("1", "5"), bundle("2", "5"), { target: null })).toEqual(["variable size changed: ~~1~~ → 2 (dev only)"]);
  });

  test("a new variable that only the targets give a value has none in the preview", async () => {
    const now = "variables: { size: { description: s } }\ntargets: { dev: { variables: { size: 1 } }, prod: { variables: { size: 5 } } }\n";
    expect(await said(TARGETS, now, { target: null })).toEqual(["variable size added (differs in dev, prod)"]);
    expect(await said(TARGETS, now, { target: "prod" })).toEqual(["variable size added: 5 (differs in dev)"]);
  });

  test("the same change is the same one where other resources use the variable", async () => {
    const jobs = (size: number) => `variables: { size: { default: ${size} } }\nresources: { jobs: { a: { max_concurrent_runs: "\${var.size}" } } }\ntargets: { dev: {}, prod: { resources: { jobs: { b: { max_concurrent_runs: "\${var.size}" } } } } }\n`;
    expect(await said(jobs(1), jobs(2), { target: "dev" })).toEqual(["variable size changed: ~~1~~ → 2, used by 1 resource"]);
    expect(await said(jobs(1), jobs(2), { target: "prod" })).toEqual(["variable size changed: ~~1~~ → 2, used by 2 resources"]);
  });

  test("the preview says a deploy may create a second copy when a target's own record moves, and only then", async () => {
    const at = (name: string, top: string, prod: string) => `bundle: { name: ${name} }\nworkspace: { root_path: "${top}" }\ntargets: { dev: {}, prod: { workspace: { root_path: "${prod}" } } }\n`;
    const everyOwn = (name: string, top: string) => at(name, top, "/Shared/p").replace("dev: {}", "dev: { workspace: { root_path: /Shared/d } }");
    const note = ". A deploy may create a second copy.";
    for (const [old, now, expected] of [
      [everyOwn("shop", "/Shared/a"), everyOwn("shop", "/Shared/b"), ["workspace.root_path changed: ~~/Shared/a~~ → /Shared/b (in no target)"]],
      [everyOwn("shop", "/Shared/${bundle.name}"), everyOwn("store", "/Shared/${bundle.name}"), ["bundle.name changed: ~~shop~~ → store"]],
      [at("shop", "/Shared/a", "/Shared/p"), at("shop", "/Shared/b", "/Shared/p"), [`workspace.root_path changed: ~~/Shared/a~~ → /Shared/b (dev only)${note}`]],
      // The folder at the top doesn't have the name in it, and the one of a target does.
      [at("shop", "/Shared/a", "/Shared/${bundle.name}"), at("store", "/Shared/a", "/Shared/${bundle.name}"), [`bundle.name changed: ~~shop~~ → store${note}`]],
      // No target to ask.
      [at("shop", "/Shared/a", "/Shared/p").replace(/targets.*/, "targets: { x: {} }"), at("shop", "/Shared/b", "/Shared/p").replace(/targets.*/, "targets: { y: {} }"), ["target ~~x~~ removed", "target y added", `workspace.root_path changed: ~~/Shared/a~~ → /Shared/b${note}`]],
    ] as const) {
      expect(await said(old, now, { target: null })).toEqual(expected);
    }
  });

  test("what only another target has is counted there", async () => {
    const { settings, more } = await changedBundle(bundle("1", "5"), bundle("1", "6"), { target: "dev" });
    expect(settings).toEqual([]);
    expect(more.map(({ target, changes, settings: others }) => [target, countEdits(changes, others)])).toEqual([["prod", 1]]);
  });
});

describe("a variable and what came with it", () => {
  const bundle = (size: number, name = "shop", path = "/Shared/${bundle.name}/${var.size}") => `bundle: { name: ${name} }
workspace: { file_path: "${path}" }
variables: { size: { default: ${size} } }
resources: { jobs: { ${["a", "b", "c", "d"].map((key) => `${key}: { max_concurrent_runs: "\${var.size}", tags: { from: "\${bundle.name}" } }`).join(", ")} } }
${TARGETS}`;

  test("is one edit, with every resource that uses it and none of them listed again", async () => {
    const { changes, settings } = await changedBundle(bundle(1), bundle(2), { target: "dev" });
    expect(settings.map((setting) => settingAsText(setting, 2))).toEqual([
      "workspace.file_path changed: ~~/Shared/${bundle.name}/1~~ → /Shared/${bundle.name}/2, from variable size",
      "variable size changed: ~~1~~ → 2, used by 4 resources",
    ]);
    expect(settings.at(-1)!.usedBy[0]).toEqual({ box: "resources.jobs.a", label: "a" });
    expect(changes).toHaveLength(4);
    expect(foldAlike(changes)).toEqual({ folds: [], rest: [] });
    expect([countEdits(changes, settings), countEdits(changes), countEdits([], settings)]).toEqual([1, 1, 1]);
    expect(changedFiles(changes, settings)).toEqual([{ file: "databricks.yml", count: 1 }]);
  });

  test("the bundle's name is told like a variable, with the note that a deploy may create a second copy", async () => {
    const { changes, settings } = await changedBundle(bundle(1), bundle(1, "store"), { target: "dev" });
    expect(settings.map((setting) => settingAsText(setting, 2))).toEqual(["bundle.name changed: ~~shop~~ → store, used by 4 resources. A deploy may create a second copy."]);
    expect(changes.map(({ variables }) => variables?.map(({ name }) => name))).toEqual(Array.from({ length: 4 }, () => ["bundle.name"]));
    expect(countEdits(changes, settings)).toBe(1);
  });

  test("with one kind of change picked, only the variables behind it are left", async () => {
    const more = (text: string) => `${text}presets: { trigger_pause_status: PAUSED }\n`;
    const { changes, settings } = await changedBundle(bundle(1), more(bundle(2)), { target: "dev" });
    expect(settings).toHaveLength(3);
    expect(settingsBehind(settings, changes).map(({ name }) => name)).toEqual(["size"]);
    expect(settingsBehind(settings, [])).toEqual([]);
  });
});

test("the copied text has them after what to check first, and other targets count theirs", async () => {
  const bundle = (path: string, size: number, prod: number) => `workspace: { root_path: ${path} }
variables: { size: { default: 1 } }
resources: { jobs: { a: { max_concurrent_runs: ${size} } } }
targets: { dev: {}, prod: { variables: { size: ${prod} } } }
`;
  expect(copiedLines(await changedBundle(bundle("/Shared/a", 1, 1), bundle("/Shared/b", 2, 2), { target: "dev" }), { target: "dev" })).toEqual([
    "**Changes**",
    "- workspace.root_path changed: ~~/Shared/a~~ → /Shared/b (`databricks.yml:1`). A deploy may create a second copy.",
    "- **job a**: max_concurrent_runs changed: ~~1~~ → 2 (`databricks.yml:3`)",
    "**Target prod: 1 more change**",
    "- variable size changed: ~~1~~ → 2 (`databricks.yml:4`)",
  ]);
});
