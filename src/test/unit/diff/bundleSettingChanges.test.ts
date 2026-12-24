import { describe, expect, test } from "@jest/globals";
import { BundleDiffSchema, type BundleSettingChange } from "../../../bundle/diff/bundleDiff.js";
import { compareVersions } from "../../../bundle/diff/compareVersions.js";
import { withHiddenValues } from "../../../bundle/diff/hiddenValues.js";
import { VariableFiller } from "../../../bundle/diff/resolvedResources.js";
import { WrittenBundle } from "../../../bundle/diff/writtenBundle.js";
import { signedOutConfig } from "../../signedOutCli.js";

/** Changes to the bundle's own settings (#1136). `bundleDiffSettings.integration.test.ts` tries every one in the CLI's schema. */

type Files = Record<string, string> | string;
function version(name: "old" | "new", given: Files) {
  const files = typeof given === "string" ? { "databricks.yml": given } : given;
  const written = new WrittenBundle(name, Object.entries(files).map(([file, text]) => ({ file, text })), (text, target) => String(new VariableFiller(config, target).text(text)));
  const config = withHiddenValues(signedOutConfig(Object.values(files)), written);
  return { config, written, warnings: [] };
}
function compare(old: Files, now: Files) {
  const result = compareVersions({ old: version("old", old), new: version("new", now), cliVersion: "v1.33.0" });
  BundleDiffSchema.parse({ schemaVersion: 1, status: "compared", base: { commit: "c" }, ...result });
  return result;
}
/** A bundle as people write it, and as the CLI prints it. */
interface BundleVersionText {
  asWritten: string;
  byCli: string;
}
const text = (value: unknown) => (typeof value === "object" ? JSON.stringify(value) : String(value));
/** `~ workspace.root_path: /a > /b [dev]`: the change, its values and its targets. */
const lines = (settings: readonly BundleSettingChange[]) =>
  settings.map(({ change, path, before, after, targets, movesRecord, onlyVariables, valueHidden }) => {
    const name = path.map((part) => (typeof part === "string" ? part : `[${part.value}]`)).join(".");
    const values = [before, after].filter((value) => value !== undefined).map(text).join(" > ");
    return `${{ added: "+", removed: "-", changed: "~" }[change]} ${name}${values ? `: ${values}` : ""}${valueHidden ? ": hidden" : ""} [${targets.join(" ")}]${movesRecord ? " moves the record" : ""}${onlyVariables ? " only through a variable" : ""}`;
  });
const changes = (old: Files, now: Files) => lines(compare(old, now).settings);
const usersOf = (settings: readonly BundleSettingChange[]) => Object.fromEntries(settings.map(({ path, targets, usedBy = [] }) => [`${path[1] as string} ${targets.join(" ")}`, usedBy.map(({ key }) => key)]));

const TARGETS = "targets: { dev: {}, prod: {} }\n";

describe("one edit is one change, for the targets it is in", () => {
  test("a shared setting that one target overrides did not change there", () => {
    const bundle = (root: string) => `workspace: { root_path: ${root} }\ntargets: { dev: {}, prod: { workspace: { root_path: /p } } }\n`;
    const { settings, preview } = compare(bundle("/a"), bundle("/b"));
    expect(lines(settings)).toEqual(["~ workspace.root_path: /a > /b [dev] moves the record"]);
    expect(lines(preview.settings)).toEqual(["~ workspace.root_path: /a > /b [] moves the record"]);
    expect(settings[0]!.location).toEqual({ version: "new", file: "databricks.yml", line: 1, column: 14 });
  });

  test("a target's own run_as takes the place of the shared one, whatever kind it is", () => {
    const bundle = (user: string) => `run_as: { user_name: ${user} }\ntargets: { dev: {}, prod: { run_as: { service_principal_name: robot } } }\n`;
    expect(changes(bundle("ann"), bundle("bob"))).toEqual(["~ run_as.user_name: ann > bob [dev]"]);
  });

  test("another kind of identity is one change", () => {
    expect(changes(`run_as: { user_name: ann }\n${TARGETS}`, `run_as: { service_principal_name: robot }\n${TARGETS}`)).toEqual(['~ run_as: {"user_name":"ann"} > {"service_principal_name":"robot"} [dev prod]']);
  });

  test("a target's git, cluster_id and compute_id win from the ones in bundle", () => {
    const bundle = (branch: string, cluster: string) => `bundle: { name: b, git: { branch: ${branch}, origin_url: u }, cluster_id: ${cluster} }\ntargets: { dev: {}, prod: { git: { branch: release }, cluster_id: p }, old: { compute_id: o } }\n`;
    expect(changes(bundle("a", "one"), bundle("b", "two"))).toEqual(["~ bundle.cluster_id: one > two [dev]", "~ bundle.git.branch: a > b [dev old]"]);
  });

  test("opens the line of compute_id, which the CLI gives the name that replaced it", () => {
    const printed = (id: string): BundleVersionText => ({ asWritten: `targets:\n  dev: {}\n  prod:\n    mode: production\n    compute_id: ${id}\n`, byCli: `targets: { dev: {}, prod: { mode: production, cluster_id: ${id} } }\n` });
    const versionOf = (name: "old" | "new", { asWritten, byCli }: BundleVersionText) => ({ ...version(name, asWritten), config: version(name, byCli).config });
    const { settings } = compareVersions({ old: versionOf("old", printed("a")), new: versionOf("new", printed("b")), cliVersion: "v1.33.0" });
    expect(settings).toMatchObject([{ path: ["cluster_id"], location: { version: "new", line: 5 } }]);
  });

  test("mode and default are a target's own", () => {
    expect(changes("targets: { dev: { mode: development, default: true }, prod: {} }\n", "targets: { dev: {}, prod: { mode: production, default: true } }\n")).toEqual([
      "- mode: development [dev]",
      "- default: true [dev]",
      "+ mode: production [prod]",
      "+ default: true [prod]",
    ]);
  });

  test("a section that came or went is each of its settings", () => {
    const bundle = (more: string) => `${more}${TARGETS}`;
    expect(changes(bundle(""), bundle("presets: { name_prefix: x_, tags: { team: a } }\n"))).toEqual(['+ presets.name_prefix: x_ [dev prod]', '+ presets.tags: {"team":"a"} [dev prod]']);
    expect(changes(bundle("sync: { exclude: [a] }\n"), bundle(""))).toEqual(["- sync.exclude: [\"a\"] [dev prod]"]);
    expect(changes(bundle("sync:\n"), bundle(""))).toEqual([]);
  });

  test("a permission is one item, with the line it is written on", () => {
    const bundle = (level: string) => `permissions:\n  - { group_name: all, level: CAN_VIEW }\n  - { user_name: ann, level: ${level} }\n${TARGETS}`;
    const { settings } = compare(bundle("CAN_VIEW"), bundle("CAN_MANAGE"));
    expect(lines(settings)).toEqual(['- permissions: {"user_name":"ann","level":"CAN_VIEW"} [dev prod]', '+ permissions: {"user_name":"ann","level":"CAN_MANAGE"} [dev prod]']);
    expect(settings.map(({ location }) => [location?.version, location?.line])).toEqual([["old", 3], ["new", 3]]);
  });

  test("Python's own section, in either place it can be written", () => {
    expect(changes(`python: { venv_path: a }\n${TARGETS}`, `python: { venv_path: b }\n${TARGETS}`)).toEqual(["~ python.venv_path: a > b [dev prod]"]);
    expect(changes(`experimental: { python: { venv_path: a } }\n${TARGETS}`, `experimental: { python: { venv_path: b } }\n${TARGETS}`)).toEqual(["~ experimental.python.venv_path: a > b [dev prod]"]);
  });

  test("another file in include is no change, and neither is another order of keys or a number in quotes", () => {
    const files = (include: string) => ({ "databricks.yml": `include: [${include}]\n${TARGETS}`, "a.yml": "resources: {}\n" });
    expect(changes(files("a.yml"), files("a.yml, b/*.yml"))).toEqual([]);
    expect(changes(`presets: { jobs_max_concurrent_runs: 1, name_prefix: x }\n${TARGETS}`, `presets: { name_prefix: x, jobs_max_concurrent_runs: "1" }\n${TARGETS}`)).toEqual([]);
  });
});

describe("a target that came or went", () => {
  test("is one change each, in every other target and in the preview", () => {
    const { settings, preview } = compare("targets: { dev: {}, qa: { mode: development } }\n", "targets: { dev: {}, prod: { run_as: { user_name: ann } } }\n");
    expect(lines(settings)).toEqual(["- targets.qa [dev]", "+ targets.prod [dev]"]);
    expect(lines(preview.settings)).toEqual(["- targets.qa []", "+ targets.prod []"]);
    expect(settings.map(({ location }) => location?.version)).toEqual(["old", "new"]);
  });

  test("a renamed one is one removed and one added, and never a second copy: which one it was isn't guessed", () => {
    const { settings, preview, targets } = compare("bundle: { name: b }\ntargets: { dev: {} }\n", "bundle: { name: b }\ntargets: { test: {} }\n");
    expect([targets, lines(settings), lines(preview.settings)]).toEqual([[], [], ["- targets.dev []", "+ targets.test []"]]);
  });

  test("the target the CLI gives a bundle without any was never written, so it never goes", () => {
    expect(lines(compare("bundle: { name: b }\n", "bundle: { name: b }\ntargets: { dev: {} }\n").preview.settings)).toEqual(["+ targets.dev []"]);
  });
});

describe("a variable", () => {
  const RESOURCES = `resources:
  jobs:
    direct: { name: "\${var.a}" }
    through: { name: "x-\${var.b}" }
    neither: { name: "\${var.other}", description: "var.a and $\${var.a}" }
  schemas:
    overridden: { name: "\${var.a}", catalog_name: main }
`;
  const bundle = (a: string, targets = TARGETS) => `variables: { a: { default: ${a} }, b: { default: "\${var.a}-y" }, other: { default: 1 } }\n${RESOURCES}${targets}`;

  test("names the resources that use it, directly or through another variable, and no others", () => {
    const { settings } = compare(bundle("one"), bundle("two"));
    expect(lines(settings)).toEqual(["~ variables.a.default: one > two [dev prod]"]);
    expect(usersOf(settings)).toEqual({ "a dev prod": ["direct", "through", "overridden"] });
  });

  test("a resource whose target writes something else there doesn't use it in that target", () => {
    const targets = "targets: { dev: {}, prod: { resources: { schemas: { overridden: { name: fixed } } } } }\n";
    expect(usersOf(compare(bundle("one", targets), bundle("two", targets)).settings)).toEqual({ "a dev": ["direct", "through", "overridden"], "a prod": ["direct", "through"] });
  });

  test("has the value of each target", () => {
    const targets = (dev: string, prod: string) => `targets: { dev: { variables: { a: ${dev} } }, prod: { variables: { a: { default: ${prod} } } }, qa: {} }\n`;
    const { settings, preview } = compare(bundle("one", targets("d1", "p1")), bundle("one", targets("d2", "p2")));
    expect(lines(settings)).toEqual(["~ variables.a.default: d1 > d2 [dev]", "~ variables.a.default: p1 > p2 [prod]"]);
    expect(lines(preview.settings)).toEqual([]);
    expect(changes(bundle("one", targets("d1", "p1")), bundle("two", targets("d1", "p1")))).toEqual(["~ variables.a.default: one > two [qa]"]);
  });

  test("that no resource uses is still a change, and so are one that came and one that went", () => {
    const only = (variables: string) => `variables: { ${variables} }\n${TARGETS}`;
    expect(changes(only("a: { default: 1 }, gone: { default: x }"), only("a: { default: 2 }, new: { description: y }"))).toEqual([
      "~ variables.a.default: 1 > 2 [dev prod]",
      "- variables.gone: x [dev prod]",
      "+ variables.new [dev prod]",
    ]);
  });

  test("its description is a change of its own, and says nothing about who uses its value", () => {
    const { settings } = compare(`variables: { a: { default: 1, description: old } }\n${RESOURCES}${TARGETS}`, `variables: { a: { default: 1, description: new } }\n${RESOURCES}${TARGETS}`);
    expect(lines(settings)).toEqual(["~ variables.a.description: old > new [dev prod]"]);
    expect(settings[0]).not.toHaveProperty("usedBy");
  });

  test("a block and a lookup are told by the setting inside", () => {
    const only = (value: string) => `variables: { a: { ${value} } }\n${TARGETS}`;
    expect(changes(only("default: { workers: 1, node: x }"), only("default: { workers: 2, node: x }"))).toEqual(["~ variables.a.default.workers: 1 > 2 [dev prod]"]);
    expect(changes(only("lookup: { warehouse: a }"), only("lookup: { warehouse: b }"))).toEqual(["~ variables.a.default.lookup.warehouse: a > b [dev prod]"]);
    expect(changes(only("default: x"), only("lookup: { warehouse: b }"))).toEqual(['~ variables.a.default: x > {"lookup":{"warehouse":"b"}} [dev prod]']);
  });

  test("opens the line that was edited, however deep in the value, and the old one for what is gone", () => {
    const cluster = (node: string, more = "") => `variables:\n  c:\n    description: d\n    default:\n      workers: 1\n      node: ${node}\n${more}${TARGETS}`;
    const placed = (old: string, now: string) => compare(old, now).settings.map(({ location }) => [location?.version, location?.line]);
    expect(placed(cluster("a"), cluster("b"))).toEqual([["new", 6]]);
    expect(placed(cluster("a", "      tags: x\n"), cluster("a"))).toEqual([["old", 7]]);
    expect(placed(`variables:\n  c:\n    description: d\n    default: 1\n${TARGETS}`, `variables:\n  c:\n    description: d\n${TARGETS}`)).toEqual([["old", 4]]);
    // Dev has a value of its own now, without the setting: that is what was edited.
    const inDev = (dev: string) => `${cluster("a").replace(TARGETS, "")}targets:\n  prod: {}\n  dev:\n${dev}`;
    expect(placed(inDev("    mode: development\n"), inDev("    mode: development\n    variables:\n      c: { workers: 1 }\n"))).toEqual([["new", 12]]);
  });

  test("a secret one never shows its value, nor the names inside it", () => {
    const only = (value: string, sensitive = true) => `variables: { a: { default: ${value}, sensitive: ${sensitive} } }\npresets: { name_prefix: "\${var.a}" }\n${TARGETS}`;
    const { settings, preview } = compare(only("sentinel-one"), only("sentinel-two"));
    expect(lines(settings)).toEqual(["~ presets.name_prefix: hidden [dev prod] only through a variable", "~ variables.a.default: hidden [dev prod]"]);
    expect(JSON.stringify([settings, preview, compare(only("sentinel", false), only("sentinel")).settings, compare(TARGETS, only("sentinel")).settings])).not.toContain("sentinel");
    expect(JSON.stringify(compare(only("{ sentinel: one }"), only("{ sentinel: two }")).settings.filter(({ path }) => path[0] === "variables"))).not.toContain("sentinel");
  });

  test("a setting of the bundle that uses it says so, and one variable never repeats another", () => {
    const only = (a: string) => `variables: { a: { default: ${a} }, b: { default: "\${var.a}" } }\nworkspace: { file_path: "/x/\${var.b}" }\n${TARGETS}`;
    const { settings } = compare(only("1"), only("2"));
    expect(lines(settings)).toEqual(["~ workspace.file_path: /x/1 > /x/2 [dev prod] only through a variable", "~ variables.a.default: 1 > 2 [dev prod]"]);
    expect(settings[0]!.variables).toEqual([{ name: "a", location: { version: "new", file: "databricks.yml", line: 1, column: 19 } }]);
  });
});

describe("the bundle's name", () => {
  const bundle = (name: string, more = "") => `bundle: { name: ${name} }\n${more}resources: { jobs: { a: { name: "\${bundle.name}-a" }, b: { name: b } } }\n${TARGETS}`;

  test("is told once: a resource that has it in a setting changed only through it", () => {
    const { settings, changes: inResources } = compare(bundle("one"), bundle("two"));
    expect(lines(settings)).toEqual(["~ bundle.name: one > two [dev prod] moves the record"]);
    expect(settings[0]!.usedBy).toEqual([{ type: "jobs", key: "a" }]);
    expect(inResources).toMatchObject([{ resource: { key: "a" }, before: "one-a", after: "two-a", onlyVariables: true, variables: [{ name: "bundle.name", location: { line: 1 } }] }]);
  });

  test("written out where it was a reference is no change", () => {
    expect(changes(bundle("one", 'workspace: { file_path: "/x/${bundle.name}/${bundle.target}" }\n'), bundle("one", "workspace: { file_path: /x/one/dev }\n"))).toEqual([
      "~ workspace.file_path: /x/${bundle.name}/${bundle.target} > /x/one/dev [prod]",
    ]);
  });
});

/**
 * Each case was deployed twice to a pretend workspace with CLI v1.33.0 (2026-12-24), the second time
 * from a new folder: `yes` when that created the job again.
 */
describe("a change that moves the CLI's record of what it deployed", () => {
  const bundle = (name = "one", workspace = "", inTarget = "") => `bundle: { name: ${name} }\nworkspace: { ${workspace} }\ntargets: { dev: { workspace: { ${inTarget} } } }\n`;
  const R = "root_path: /Workspace/Shared/x";
  const S = "state_path: /Workspace/Shared/s";
  const cases: [title: string, old: string, now: string, moved: string[]][] = [
    ["the name, with no root_path", bundle(), bundle("two"), ["bundle.name"]],
    ["the name, with a fixed root_path", bundle("one", R), bundle("two", R), []],
    ["the name, with a root_path that has it", bundle("one", 'root_path: "/Workspace/Shared/${bundle.name}"'), bundle("two", 'root_path: "/Workspace/Shared/${bundle.name}"'), ["bundle.name"]],
    ["the name, with a fixed state_path", bundle("one", S), bundle("two", S), []],
    ["root_path", bundle("one", R), bundle("one", `${R}2`), ["workspace.root_path"]],
    ["root_path, where there was none", bundle(), bundle("one", R), ["workspace.root_path"]],
    ["root_path, with a fixed state_path", bundle("one", `${R}, ${S}`), bundle("one", `${R}2, ${S}`), []],
    ["root_path, with a state_path in it", bundle("one", `${R}, state_path: "\${workspace.root_path}/s"`), bundle("one", `${R}2, state_path: "\${workspace.root_path}/s"`), ["workspace.root_path"]],
    ["root_path in the target", bundle("one", "", R), bundle("one", "", `${R}2`), ["workspace.root_path"]],
    ["a shared root_path the target overrides", bundle("one", R, "root_path: /Workspace/Shared/t"), bundle("one", `${R}2`, "root_path: /Workspace/Shared/t"), []],
    ["state_path", bundle("one", S), bundle("one", `${S}2`), ["workspace.state_path"]],
    ["state_path, where there was none", bundle(), bundle("one", S), ["workspace.state_path"]],
    ["file_path, resource_path and artifact_path", bundle(), bundle("one", "file_path: /Workspace/Shared/f, resource_path: /Workspace/Shared/r, artifact_path: /Workspace/Shared/a"), []],
    ["the default root_path written out", bundle(), bundle("one", 'root_path: "~/.bundle/${bundle.name}/${bundle.target}"'), []],
    ["a slash at the end", bundle("one", R), bundle("one", `${R}/`), []],
    ["without /Workspace in front", bundle("one", R), bundle("one", "root_path: /Shared/x"), []],
    ["the name and a new root_path that doesn't have it", bundle("one", R), bundle("two", `${R}2`), ["workspace.root_path"]],
  ];
  test.each(cases)("%s", (_title, old, now, moved) => {
    const { settings } = compare(old, now);
    expect(settings.filter(({ movesRecord }) => movesRecord).map(({ path }) => path.join("."))).toEqual(moved);
  });

  test("your own home folder, written with ~ or in full", () => {
    expect(changes(bundle("one", "root_path: ~/x"), bundle("one", 'root_path: "/Workspace/Users/${workspace.current_user.userName}/x"')).join()).not.toContain("moves");
  });

  test("a variable in it that changed", () => {
    const only = (env: string) => `variables: { env: { default: ${env} } }\nbundle: { name: one }\nworkspace: { root_path: "/Shared/\${var.env}" }\ntargets: { dev: {} }\n`;
    expect(changes(only("a"), only("b"))).toEqual(["~ workspace.root_path: /Shared/a > /Shared/b [dev] moves the record only through a variable", "~ variables.env.default: a > b [dev]"]);
  });
});
