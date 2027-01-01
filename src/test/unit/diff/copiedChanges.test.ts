import { describe, expect, test } from "@jest/globals";
import type { ChangedFile } from "../../../bundle/diff/bundleDiff.js";
import { clean, LONGEST_TEXT, moreWords } from "../../../bundle/diff/words/changeLines.js";
import { changesMarkdown } from "../../../bundle/diff/words/changesMarkdown.js";
import { notComparedNotes } from "../../../bundle/diff/words/compareWords.js";
import { moreOfKind, ofKind } from "../../../webview/lib/changesView.js";
import { changedBundle, copiedLines, copiedText } from "../../changedBundle.js";

const TARGETS = "targets: { dev: {}, prod: {} }\n";
type Changed = Awaited<ReturnType<typeof changedBundle>>;
/** The report the tab copies for the same bundle, without its last line. */
const report = ({ diff, drawn }: Changed, outdated?: string): string =>
  changesMarkdown({ version: "1.2.3", bundles: [{ path: ".", name: "shop", diff, comparedWith: "main", versions: { old: drawn.old, now: drawn.now.config }, ...(outdated !== undefined ? { outdated } : {}) }] });
const task = (key: string, more = "") => `{ task_key: ${key}, notebook_task: { notebook_path: ./${key}.py }${more ? `, ${more}` : ""} }`;
const jobs = (tasks: string[], more = "") => `resources: { jobs: { nightly: { ${more}tasks: [${tasks.join(", ")}] } } }\n${TARGETS}`;

test("an underscore inside a name needs no backslash, and one that Markdown reads keeps it", () => {
  expect(["clean_orders", "a__b", "Größe_2", "__init__", "_raw", "raw_", "a_*b*", "a\\_b"].map(clean)).toEqual(["clean_orders", "a__b", "Größe_2", "\\_\\_init\\_\\_", "\\_raw", "raw\\_", "a\\_\\*b\\*", "a\\\\\\_b"]);
});

test("text from a bundle stays text: a value, a job, a target, a file, the bundle and the branch", async () => {
  const evil = "<b>x</b> [a](https://example.com) @someone #12 __init__ `x` | *b*";
  const bundle = (value: string) => ({
    "databricks.yml": `resources: { jobs: { "@job": { tasks: [{ task_key: "#7", notebook_task: { notebook_path: ./a.py, base_parameters: { "@p": ${JSON.stringify(value)} } } }] } } }\ntargets: { dev: {}, "@prod": { resources: { jobs: { "@job": { description: ${JSON.stringify(value)} } } } } }\n`,
  });
  const changed = await changedBundle(bundle("one"), bundle(`${evil}\n# Title`), { changedFiles: [{ file: "@a/#3.py", change: "changed" }] });
  const notes = [{ text: "1 code file changed:", files: [{ name: "@a/#3_.py", change: "changed" as const }] }];
  for (const view of [{}, { job: "@job" }, { target: "@prod" }]) {
    const text = copiedText(changed, { ...view, bundleName: "@shop", onBranch: "@you/#9_a", comparedWith: "where your branch left fix/#12-@me", notes });
    expect(text).not.toMatch(/<b>|(?<!\\)\]\(|@(?=\w)|#\d|https:\/\/|^# |(?<!\\)__init/m);
  }
});

describe("a part of the changes says which part it is", () => {
  const bundle = (size: string, runs: number, workers: number) => `variables: { size: { default: ${size} } }
resources: { jobs: { a: { max_concurrent_runs: ${runs}, tasks: [{ task_key: t, new_cluster: { node_type_id: "\${var.size}" } }] }, b: { tasks: [{ task_key: t, new_cluster: { num_workers: ${workers} } }] } } }
targets: { dev: {}, prod: { resources: { jobs: { b: { max_concurrent_runs: ${runs}, tasks: [{ task_key: t, new_cluster: { spark_version: "${workers}" } }] } } } } }
`;
  const inJob = ({ changes }: Changed, job: string) => ({ job, changes: changes.filter(({ ownerKey }) => ownerKey === job), settings: [], more: [] });

  test("an open job, also one that changed only through a variable, whose row isn't there to say it", async () => {
    const changed = await changedBundle(bundle("small", 1, 1), bundle("big", 1, 1));
    expect(copiedText(changed, inJob(changed, "a"))).toBe(`**Changes in job a** of shop, structural preview: 1 change. Compared with where your branch left main (c).

**Changes**

- **job a**: task t: node_type_id changed: ~~small~~ → big, from variable size (\`databricks.yml:2\`)`);
    expect(copiedText(changed, { ...inJob(changed, "b"), noChanges: "No changes in this job" })).toBe("**Changes in job b** of shop, structural preview. No changes in this job. Compared with where your branch left main (c).");
  });

  test("what is ahead on another branch, with whose it is, and never as yours to deploy", async () => {
    const schema = (catalog: string, prod: string) => `resources: { schemas: { raw: { name: raw, catalog_name: ${catalog} } } }\ntargets: { dev: {}, prod: { resources: { schemas: { raw: { comment: ${prod} } } } } }\n`;
    const changed = await changedBundle(schema("shop", "one"), schema("store", "two"));
    const text = copiedText(changed, { onBranch: "feature/new_catalog", comparedWith: "the last commit shared with trunk" });
    expect(text.split("\n").slice(0, 3)).toEqual(["**Changes in shop** on branch feature/new_catalog, structural preview: 1 change in 1 resource. Compared with the last commit shared with trunk (c).", "", "**Check before this is deployed**"]);
    expect(text).not.toContain("before you deploy");
    const whole = changesMarkdown({ version: "1.2.3", bundles: [{ path: ".", name: "shop", diff: changed.diff, onBranch: "feature/new_catalog", comparedWith: "trunk", versions: { old: changed.drawn.old, now: changed.drawn.now.config } }] });
    expect(whole).toContain("\n\nChanges on `feature/new_catalog`, compared with `trunk` (c): **1 change** in 1 resource.\n\n**Check before this is deployed**\n");
    expect(whole).not.toContain("before you deploy");
  });

  test("one kind of change, here and in the other targets", async () => {
    const changed = await changedBundle(bundle("small", 1, 1), bundle("big", 2, 3));
    const compute = { kind: "compute" as const, ...ofKind(changed, "compute"), more: moreOfKind(changed.more, "compute") };
    expect(copiedText(changed, compute)).toBe(`**Changes in shop**, structural preview, filtered to Compute and packages: 2 changes in 2 resources. Compared with where your branch left main (c).

**Changes**

- variable size changed: ~~small~~ → big, used by 1 resource (\`databricks.yml:1\`)
- **job b**: task t: num_workers changed: ~~1~~ → 3 (\`databricks.yml:2\`)

**Target prod: 1 more change**

- job b, task t: spark_version changed: ~~1~~ → 3 (\`databricks.yml:3\`)`);
    expect(ofKind(changed, "settings")).toMatchObject({ settings: [{ name: "size" }], changes: [{ ownerKey: "a", onlyVariables: true }] });
    expect(moreOfKind(changed.more, "names")).toEqual([]);
    expect(ofKind(changed, "all")).toEqual({ changes: changed.changes, settings: changed.settings });
  });
});

describe("an old name that is still used", () => {
  test("every resource is named with its lines, and another setting gets another fix", async () => {
    const bundle = (name: string) => `resources:
  schemas: { raw: { name: ${name}, catalog_name: main } }
  pipelines:
    clean: { catalog: main, schema: raw }
    load: { catalog: main, schema: raw }
  volumes:
    files:
      { name: f, catalog_name: main, schema_name: raw }
${TARGETS}`;
    const changed = await changedBundle(bundle("raw"), bundle("landing"));
    const lines = [
      "- schema raw: name changed: ~~raw~~ → landing (`databricks.yml:2`). 3 resources still use the old name. To follow the rename, write:",
      "  - `schema: ${resources.schemas.raw.name}` in pipeline clean (`databricks.yml:4`) and pipeline load (`databricks.yml:5`)",
      "  - `schema_name: ${resources.schemas.raw.name}` in volume files (`databricks.yml:8`)",
    ];
    expect(copiedLines(changed)).toEqual(["**Check before you deploy**", ...lines]);
    expect(report(changed)).toContain(lines.join("\n"));
  });

  test("a resource that is gone has no line to write, and says who still names it", async () => {
    const bundle = (schema: string) => `resources: { schemas: { ${schema} }, pipelines: { clean: { catalog: main, schema: raw } } }\n${TARGETS}`;
    const [, removed] = copiedLines(await changedBundle(bundle("raw: { name: raw, catalog_name: main }"), bundle("other: { name: o, catalog_name: main }")));
    expect(removed).toBe("- schema ~~raw~~ removed (was at `databricks.yml:1`). The next deploy may delete this schema and everything in it. pipeline clean (`databricks.yml:1`) still uses the old name.");
  });
});

test("a changed file that a deploy may not upload says so in both texts", async () => {
  const text = jobs([task("load")]);
  const changedFiles: ChangedFile[] = [{ file: "load.py", change: "changed", lines: { added: 2, removed: 0 } }];
  const changed = await changedBundle(text, text, { changedFiles, code: { "load.py": "" }, notUploaded: () => () => "gitignore" });
  const words = "task load: load.py changed, 2 lines added. A deploy may not upload it: a Git ignore rule leaves it out.";
  expect(copiedLines(changed)).toEqual(["**Changes**", `- **job nightly**: ${words}`]);
  expect(report(changed)).toContain(`| job nightly | ${words} |`);
});

describe("many changed code files in the short summary (#1307)", () => {
  const text = jobs([task("load")]);
  const lineFor = async (files: string[]) => {
    const changed = await changedBundle(text, text, { changedFiles: files.map((file) => ({ file, change: "changed" as const })) });
    return copiedLines(changed, { notes: notComparedNotes(changed.diff.notAnalyzed) }).filter((line) => line.includes("code file"));
  };
  const said = (count: number) => `- ${count} code files changed that no resource names. Code that runs may still use them:`;

  test("are counted by folder, the most files first, and never folded", async () => {
    expect(await lineFor(["setup.py", "lib/_a.py", "src/a.py", "src/b.py", "src/c.py", "_x/@y/a.py"])).toEqual([`${said(6)} 3 in src, 1 in the bundle folder, 1 in \\_x/@\u200by and 1 in lib`]);
  });

  test("all in one folder", async () => {
    expect(await lineFor(Array.from({ length: 6 }, (_, index) => `src/${index}.py`))).toEqual([`${said(6)} 6 in src`]);
  });

  test("the folders past ten are counted, and never as one more", async () => {
    const folders = (count: number) => Array.from({ length: count }, (_, index) => `d${index + 10}/a.py`);
    expect((await lineFor(folders(11)))[0]).toMatch(/, 1 in d19 and 1 in d20$/);
    expect((await lineFor(folders(12)))[0]).toMatch(/, 1 in d19 and 2 more folders$/);
  });
});

describe("other targets", () => {
  test("a resource that only follows another one there is something to check, never 0 changes", async () => {
    const bundle = (catalog: string) => `resources: { schemas: { raw: { name: raw, catalog_name: ${catalog} } } }
targets: { dev: {}, prod: { resources: { volumes: { v: { name: v, catalog_name: "\${resources.schemas.raw.catalog_name}", schema_name: s } } } } }
`;
    const changed = await changedBundle(bundle("one"), bundle("two"));
    for (const text of [copiedText(changed), report(changed)]) {
      expect(text).toContain("**Target prod: 1 to check before you deploy**\n\n- volume v: catalog_name changed: ~~one~~ → two, from schema raw (`databricks.yml:2`). The next deploy may delete and recreate this volume. Everything in it may be lost.");
    }
  });

  test("the row in the tab says the same, also for one box", () => {
    const follows = { form: "setting", follows: { kind: "schema", key: "raw" }, place: "p" };
    const more = (...changes: object[]) => moreWords({ changes, settings: [] } as unknown as Parameters<typeof moreWords>[0], " here");
    expect(more({ ...follows, check: { places: [] } })).toBe("1 to check here before you deploy");
    expect(more(follows)).toBe("1 more change here");
    expect(more({ form: "setting", place: "p" }, { ...follows, check: { places: [] } })).toBe("1 more change here");
  });

  test("the same change on another line in each target is said once, without a line", async () => {
    const bundle = (runs: number) => `resources: { jobs: { a: { name: a } } }
targets:
  dev: {}
  test: { resources: { jobs: { a: { max_concurrent_runs: ${runs} } } } }
  prod: { resources: { jobs: { a: { max_concurrent_runs: ${runs} } } } }
`;
    expect(copiedLines(await changedBundle(bundle(1), bundle(4)))).toEqual(["**Targets test and prod: 1 more change**", "- job a: max_concurrent_runs changed: ~~1~~ → 4"]);
  });

  test("a new resource of the target in view says it is only there", async () => {
    const bundle = (more: string) => `resources: { jobs: { a: { name: a } } }\ntargets: { dev: { resources: { jobs: { a: { name: a }${more} } } }, prod: {} }\n`;
    expect(copiedLines(await changedBundle(bundle(""), bundle(", b: { name: b }"), { target: "dev" }), { target: "dev" })).toEqual(["**Changes**", "- **job b** added (dev only) (`databricks.yml:2`)"]);
  });
});

test("the same edit in two tasks has two lines, in three it is one, and a cluster says who uses it", async () => {
  const at = (count: number, retries: string, workers: number) => jobs(["a", "b", "d"].map((key, index) => task(key, `job_cluster_key: main${index < count ? retries : ""}`)), `job_clusters: [{ job_cluster_key: main, new_cluster: { num_workers: ${workers} } }], `);
  expect(copiedLines(await changedBundle(at(2, "", 1), at(2, ", max_retries: 2", 1)))).toEqual(["**Changes**", "- **job nightly**", "  - task a: max_retries added: 2 (`databricks.yml:1`)", "  - task b: max_retries added: 2 (`databricks.yml:1`)"]);
  expect(copiedLines(await changedBundle(at(3, "", 1), at(3, ", max_retries: 2", 4)))).toEqual(["**Changes**", "- **job nightly**", "  - cluster main: num_workers changed: ~~1~~ → 4, used by 3 tasks (`databricks.yml:1`)", "  - 3 tasks (a, b and d): max_retries added: 2"]);
});

test("a `|` in a file name doesn't end its cell in the report, and is as it is in a list", async () => {
  const files = (name: string) => ({ "databricks.yml": TARGETS, "a_b.yml": `resources: { jobs: { a: { name: ${name} } } }\n` });
  const written = await changedBundle(files("one"), files("two"));
  // Windows can't write a file with this name, but a repository can have one: it is only put in the result.
  const renamed = <Part,>(part: Part): Part => JSON.parse(JSON.stringify(part).replaceAll("a_b.yml", "a|b.yml")) as Part;
  const changed = { ...written, diff: renamed(written.diff), changes: renamed(written.changes) };
  expect(report(changed)).toContain("| job a | name changed: ~~one~~ → two (`a\\|b.yml:1`) |");
  expect(copiedLines(changed)).toContain("- **job a**: name changed: ~~one~~ → two (`a|b.yml:1`)");
});

test("when a newer comparison failed, both texts say that they are from the one before", async () => {
  const outdated = "From the last comparison that worked, not the newest files. This bundle doesn't load.";
  const changed = await changedBundle(jobs([task("a")]), jobs([task("a", "max_retries: 1")]));
  expect(copiedText(changed, { outdated }).split("\n").slice(1, 3)).toEqual(["", outdated]);
  expect(report(changed, outdated)).toContain(`## Bundle changes: shop\n\n${outdated}\n\nCompared with`);
  // Also when nothing changed in it.
  const same = await changedBundle(jobs([task("a")]), jobs([task("a")]));
  expect(report(same, outdated)).toContain(outdated);
});

test("a very long list still fits in a comment, and says where it stops", async () => {
  const long = "x".repeat(150);
  const all = (value: string) => `resources: { jobs: { ${Array.from({ length: 400 }, (_, index) => `j${index}: { description: ${value}${index}${long} }`).join(", ")} } }\n${TARGETS}`;
  const text = copiedText(await changedBundle(all("a"), all("b")));
  expect(text.length).toBeLessThanOrEqual(LONGEST_TEXT);
  expect(text).toContain("400 changes in 400 resources");
  expect(text.split("\n").slice(-2)).toEqual(["", "The list was too long and stops here."]);
}, 30_000);

test("a target that got another name is listed beside the others, and marked as one the tab can't show by itself", async () => {
  const at = (target: string, catalog: string) => `resources: { schemas: { raw: { name: raw, catalog_name: "\${var.c}" } } }\nvariables: { c: { default: one } }\ntargets: { dev: {}, ${target}: { workspace: { root_path: /Shared/shop }, variables: { c: ${catalog} } } }\n`;
  for (const target of [null, "dev"]) {
    const changed = await changedBundle(at("prod", "x"), at("production", "y"), { target });
    expect(changed.diff.targets).toEqual(["dev"]);
    expect(changed.more).toEqual([expect.objectContaining({ target: "production", isRenamed: true })]);
    expect(moreOfKind(changed.more, "settings")[0]?.isRenamed).toBe(true);
    expect(copiedText(changed, { target })).toMatch(/Target production: 1 more change[\s\S]*~~x~~ → y/);
  }
  const kept = await changedBundle(at("prod", "x"), at("prod", "y"));
  expect(kept.more.map(({ target, isRenamed }) => [target, isRenamed])).toEqual([["prod", undefined]]);
});
