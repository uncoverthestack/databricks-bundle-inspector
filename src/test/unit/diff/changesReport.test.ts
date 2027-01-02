import { describe, expect, test } from "@jest/globals";
import type { ChangedFile } from "../../../bundle/diff/bundleDiff.js";
import { mermaidText } from "../../../bundle/diff/words/changesGraph.js";
import { LONGEST_TEXT } from "../../../bundle/diff/words/changeLines.js";
import { changesMarkdown, type BundleChanges } from "../../../bundle/diff/words/changesMarkdown.js";
import { neutraliseCommands } from "../../../cli/formats.js";
import { changedBundle } from "../../changedBundle.js";

const TARGETS = "targets: { dev: {}, prod: {} }\n";
const task = (key: string, more = "", after = "") => `{ task_key: ${key}, ${after ? `depends_on: [{ task_key: ${after} }], ` : ""}notebook_task: { notebook_path: ./${key}.py }${more ? `, ${more}` : ""} }`;
const job = (tasks: string[], more = "") => `jobs: { nightly: { ${more}tasks: [${tasks.join(", ")}] } }`;
const bundle = (resources: string, more = "") => `bundle: { name: shop }\n${more}resources: { ${resources} }\n${more.includes("targets:") ? "" : TARGETS}`;

async function compared(old: string, now: string, changedFiles: ChangedFile[] = [], more: { path?: string; name?: string } = { name: "shop" }): Promise<BundleChanges> {
  const { diff, drawn } = await changedBundle(old, now, { changedFiles });
  return { path: ".", ...more, diff, comparedWith: "main", versions: { old: drawn.old, now: drawn.now.config } };
}
const written = (...bundles: BundleChanges[]) => changesMarkdown({ version: "1.2.3", databricksCli: "v1.33.0", bundles });
const report = async (old: string, now: string, files?: ChangedFile[]) => written(await compared(old, now, files));
const linesWith = (text: string, words: string) => text.split("\n").filter((line) => line.includes(words));
const graphsIn = (text: string) => [...text.matchAll(/```mermaid\n([\s\S]*?)\n```/g)].map((match) => match[1]!);

describe("the change report (#104)", () => {
  test("a small change, as a reviewer sees it", async () => {
    const old = bundle(`${job([task("load"), task("clean", "", "load"), task("export", "", "load")])}, schemas: { raw: { name: raw, catalog_name: c } }, volumes: { files: { name: f, catalog_name: c, schema_name: s } }`);
    const now = bundle(`${job([task("load", "max_retries: 2"), task("clean", "timeout_seconds: 60"), task("check", "", "clean")], "max_concurrent_runs: 3, ")}, schemas: { raw: { name: raw, catalog_name: c } }`);
    expect(await report(old, now, [{ file: "load.py", change: "changed", lines: { added: 4, removed: 1 } }])).toBe(`## Bundle changes: shop

Compared with \`main\` (c): **8 changes** in 2 resources. No changes found in 1 other resource.

**Check before you deploy**

- volume ~~files~~ removed (was at \`databricks.yml:2\`). The next deploy may delete this volume and everything in it.

| Resource | Changes |
| --- | --- |
| job nightly | 7 changes |
| volume files | removed (was at \`databricks.yml:2\`) |

<details open><summary><b>job nightly</b>: 7 changes</summary>

\`\`\`mermaid
flowchart LR
  t0["load<br>2 changes"]:::changed
  t1["clean<br>2 changes"]:::changed
  t2["check<br>new"]:::added
  t3["export<br>removed"]:::removed
  t0 -. removed .-> t1
  t0 -.-> t3
  t1 ==> t2
  classDef changed stroke-width:3px
  classDef added stroke:#2da44e,stroke-width:3px
  classDef removed stroke:#cf222e,stroke-width:3px,stroke-dasharray:5
\`\`\`

- task load: max_retries added: 2 (\`databricks.yml:2\`)
- task clean: no longer waits for task ~~load~~ (was at \`databricks.yml:2\`)
- task clean: timeout_seconds added: 60 (\`databricks.yml:2\`)
- task ~~export~~ removed (was at \`databricks.yml:2\`)
- task check added (\`databricks.yml:2\`)
- max_concurrent_runs added: 3 (\`databricks.yml:2\`)
- task load: load.py changed, 4 lines added, 1 removed

</details>

**Not compared**

- Notebooks and other files may still use the old name of volume files. Search for it there.

<sub>Values are shown with no target applied, except below a target's name. Databricks Bundle Inspector 1.2.3, Databricks CLI v1.33.0.</sub>
`);
  });

  test("a bundle without a job has no graph, and every change in it", async () => {
    const text = await report(bundle("schemas: { a: { name: a, catalog_name: c, comment: one } }, dashboards: { d: { display_name: d, warehouse_id: w, file_path: ./d.lvdash.json } }"), bundle("schemas: { a: { name: a, catalog_name: c, comment: two } }, dashboards: { d: { display_name: d, warehouse_id: x, file_path: ./d.lvdash.json } }"));
    expect(graphsIn(text)).toEqual([]);
    expect(linesWith(text, "| ")).toEqual(["| Resource | Changes |", "| --- | --- |", "| schema a | comment changed: ~~one~~ → two (`databricks.yml:2`) |", "| dashboard d | warehouse_id changed: ~~w~~ → x (`databricks.yml:2`) |"]);
  });

  test("one shared cluster of a thousand tasks is one line, and says how many use it", async () => {
    const tasks = Array.from({ length: 1000 }, (_, index) => task(`t${index}`, "job_cluster_key: main", index > 0 ? `t${index - 1}` : ""));
    const at = (workers: number) => bundle(job(tasks, `job_clusters: [{ job_cluster_key: main, new_cluster: { num_workers: ${workers} } }], `));
    const text = await report(at(2), at(8));
    expect(linesWith(text, "num")).toEqual(["| job nightly | cluster main: num_workers changed: ~~2~~ → 8, used by 1000 tasks (`databricks.yml:2`) |"]);
    expect([graphsIn(text), text.length < 1000]).toEqual([[], true]);
  }, 30_000);

  test("a commit that touches every task says the same change once, and leaves the graph out with the reason", async () => {
    const all = (more: (index: number) => string) => bundle(job(Array.from({ length: 60 }, (_, index) => task(`t${index}`, more(index), index > 0 ? `t${index - 1}` : ""))));
    const same = await report(all(() => ""), all(() => "max_retries: 2"));
    expect(linesWith(same, "max")).toEqual(["| job nightly | 60 tasks (t0, t1, t2, t3, t4, t5, t6, t7, t8, t9 and 50 more): max_retries added: 2 |"]);
    const each = await report(all(() => ""), all((index) => `max_retries: ${index + 1}, timeout_seconds: 60`));
    expect(linesWith(each, "No graph here")).toEqual(["No graph here: with its 60 tasks, the graphs of this report would have more than 30."]);
    expect(linesWith(each, "- task t")).toHaveLength(39);
    expect(linesWith(each, "timeout")).toEqual(["- 60 tasks (t0, t1, t2, t3, t4, t5, t6, t7, t8, t9 and 50 more): timeout_seconds added: 60"]);
    expect([linesWith(each, " more"), graphsIn(each)]).toEqual([expect.arrayContaining(["- and 21 more"]), []]);
  });

  test("the graphs of all jobs together have room for 30 tasks", async () => {
    const jobs = (more: string) => bundle(`jobs: { ${["a", "b", "c"].map((key) => `${key}: { tasks: [${Array.from({ length: 12 }, (_, index) => task(`${key}${index}`, more && `${more}, description: ${key}${index}`, index > 0 ? `${key}${index - 1}` : "")).join(", ")}] }`).join(", ")} }`);
    const text = await report(jobs(""), jobs("max_retries: 1"));
    expect(graphsIn(text)).toHaveLength(2);
    expect(linesWith(text, "No graph here: with its 12 tasks")).toHaveLength(1);
  });

  test("a variable used by many types of resource is one change", async () => {
    const at = (catalog: string) => bundle(
      `schemas: { ${Array.from({ length: 6 }, (_, index) => `s${index}: { name: s${index}, catalog_name: "\${var.catalog}" }`).join(", ")} }, volumes: { v: { name: v, catalog_name: "\${var.catalog}", schema_name: s } }, pipelines: { p: { name: p, catalog: "\${var.catalog}" } }`,
      `variables: { catalog: { default: ${catalog} } }\n`,
    );
    const text = await report(at("one"), at("two"));
    expect(text).toContain("**1 change** in 8 resources.");
    expect(linesWith(text, "variable catalog")).toEqual([
      "- variable catalog: catalog_name changed: ~~one~~ → two. The next deploy may delete and recreate 6 schemas (s0, s1, s2, s3, s4 and s5) and 1 volume (v). Everything in them may be lost.",
      "- variable catalog changed: ~~one~~ → two, used by 8 resources (`databricks.yml:2`)",
    ]);
    expect(linesWith(text, "| ")).toEqual([]);
  });

  describe("a deploy is always to a target, so what no target has is nothing to check before one", () => {
    const volume = "volumes: { raw: { name: raw, catalog_name: c, schema_name: s } }";
    const setIn = (catalog: string, targets: string) => `bundle: { name: shop }\nvariables: { catalog: { default: ${catalog} } }\nresources: { volumes: { raw: { name: raw, catalog_name: "\${var.catalog}", schema_name: s } } }\ntargets: ${targets}\n`;
    const own = (catalog: string) => `{ variables: { catalog: ${catalog} } }`;
    const warnings = (text: string) => linesWith(text, "The next deploy may");

    test("a variable's default that every target replaces", async () => {
      const targets = `{ dev: ${own("d")}, prod: ${own("p")} }`;
      const text = await report(setIn("one", targets), setIn("two", targets));
      expect(text).not.toContain("Check before you deploy");
      expect(warnings(text)).toEqual([]);
      expect(text).toContain("- variable catalog changed: ~~one~~ → two (in no target), used by 1 resource");
    });

    test("a resource that moved from the top into every target", async () => {
      const text = await report(`bundle: { name: shop }\nresources: { ${volume} }\n${TARGETS}`, `bundle: { name: shop }\ntargets: { ${["dev", "prod"].map((name) => `${name}: { resources: { ${volume} } }`).join(", ")} }\n`);
      expect(warnings(text)).toEqual([]);
      expect(text).toContain("| volume raw | removed (in no target) (was at `databricks.yml:2`) |");
    });

    test("what only follows a resource that no target changes isn't told or counted", async () => {
      const at = (catalog: string) => `bundle: { name: shop }\nresources: { schemas: { raw: { name: raw, catalog_name: ${catalog} } }, volumes: { v: { name: v, catalog_name: "\${resources.schemas.raw.catalog_name}", schema_name: s } } }\ntargets: { dev: { resources: { schemas: { raw: { catalog_name: d } } } } }\n`;
      const text = await report(at("one"), at("two"));
      expect(text).toContain("**1 change** in 1 resource. No changes found in 1 other resource.");
      expect(linesWith(text, "volume")).toEqual([]);
      // With a target that has it, both are told and the volume has its warning.
      const inTarget = (catalog: string) => at(catalog).replace("resources: { schemas: { raw: { catalog_name: d } } }", "");
      expect(linesWith(await report(inTarget("one"), inTarget("two")), "this volume")).toHaveLength(1);
    });

    describe("a target that got another name", () => {
      const root = (folder: string, more = "") => `{ workspace: { root_path: ${folder} }${more} }`;
      const renamed = (before: string, after: string, others = own("d")) => report(setIn("one", `{ dev: ${others}, staging: ${before} }`), setIn("two", `{ dev: ${others}, stage: ${after} }`));

      test("still deploys over what the old name created when its folder is the same", async () => {
        const text = await renamed(root("/Shared/shop"), root("/Shared/shop"));
        expect(warnings(text)).toEqual(["- volume raw: catalog_name changed: ~~one~~ → two (stage only), from variable catalog (`databricks.yml:3`). The next deploy may delete and recreate this volume. Everything in it may be lost."]);
        expect(linesWith(text, "- variable catalog")).toEqual(["- variable catalog changed: ~~one~~ → two (stage only), used by 1 resource (`databricks.yml:2`)"]);
        expect(text).not.toContain("in no target");
      });

      test("and when the same folder is written in another way", async () => {
        expect(warnings(await renamed(root("/Workspace/Shared/shop"), root('"/Shared/${bundle.name}"')))).toHaveLength(1);
      });

      test("says so when its own value changed to others", async () => {
        const own = (catalog: string) => root("/Shared/shop", `, variables: { catalog: ${catalog} }`);
        expect(warnings(await renamed(own("x"), own("y")))).toEqual([expect.stringContaining("~~one~~ → two (differs in stage)")]);
      });

      test.each([
        ["its folder has its name in it, so nothing is deployed under the new one", "{}", "{}"],
        ["it has another folder", root("/Shared/a"), root("/Shared/b")],
        ["it is in another workspace", "{ workspace: { root_path: /Shared/shop, host: https://a.example.com } }", "{ workspace: { root_path: /Shared/shop, host: https://b.example.com } }"],
        ["it has a value of its own, which is the same", root("/Shared/shop", ", variables: { catalog: x }"), root("/Shared/shop", ", variables: { catalog: x }")],
      ])("no warning when %s", async (_, before, after) => {
        const text = await renamed(before, after);
        expect(warnings(text)).toEqual([]);
        expect(text).toContain("- variable catalog changed: ~~one~~ → two (in no target)");
      });

      test("what only it has is below its new name, with what the next deploy may delete", async () => {
        const own = (catalog: string) => root("/Shared/shop", `, variables: { catalog: ${catalog} }`);
        const at = (targets: string) => setIn("one", `{ ${targets} }`);
        for (const others of ["", "dev: {}, "]) {
          const text = await report(at(`${others}prod: ${own("x")}`), at(`${others}production: ${own("y")}`));
          expect(text).toContain("**Target production: 1 more change**");
          expect(warnings(text)).toEqual([expect.stringMatching(/catalog_name changed: ~~x~~ → y.*may delete and recreate this volume/)]);
        }
        // In another folder it is a new target, which changes nothing the old one created.
        const moved = await report(at(`prod: ${own("x")}`), at(`production: ${own("y").replace("/Shared/shop", "/Shared/other")}`));
        expect(moved).not.toContain("**Target production");
        expect(warnings(moved)).toEqual([]);
      });

      test.each([["the folder stays the same", "/Shared/shop", 0], ["the folder has the bundle's name in it", '"/Shared/${bundle.name}"', 1]])("with a new name for the bundle too, a second copy is named only when the record moves: %s", async (_, folder, count) => {
        const at = (name: string, target: string) => `bundle: { name: ${name} }\nresources: { schemas: { raw: { name: raw, catalog_name: c } } }\ntargets: { ${target}: ${root(folder)} }\n`;
        expect(linesWith(await report(at("shop", "prod"), at("store", "production")), "second copy")).toHaveLength(count);
      });

      test("isn't named beside a target with the old name that has the change too", async () => {
        expect(warnings(await renamed(root("/Shared/shop"), root("/Shared/shop"), "{}"))).toEqual([expect.stringMatching(/~~one~~ → two, from variable catalog/)]);
      });
    });

    test.each([
      ["one target uses the default", `{ dev: {}, prod: ${own("p")} }`, `{ dev: {}, prod: ${own("p")} }`, "(dev only)"],
      ["one target's own value changed too", `{ dev: ${own("d")}, prod: ${own("p")} }`, `{ dev: ${own("e")}, prod: ${own("p")} }`, "(differs in dev)"],
      ["the versions share no target", `{ old: ${own("o")} }`, `{ new: ${own("n")} }`, ""],
    ])("still warned: %s", async (_, before, after, words) => {
      const text = await report(setIn("one", before), setIn("two", after));
      expect(warnings(text)).toEqual([expect.stringContaining(`catalog_name changed: ~~one~~ → two${words ? ` ${words}` : ""}, from variable catalog`)]);
    });
  });

  test("the same edit in three resources is one line, not three rows", async () => {
    const at = (more: string) => bundle(`jobs: { ${["a", "b", "c"].map((key) => `${key}: { name: ${key}${more} }`).join(", ")} }`);
    const text = await report(at(""), at(", max_concurrent_runs: 2"));
    expect(linesWith(text, "max")).toEqual(["- 3 jobs (a, b and c): max_concurrent_runs added: 2"]);
    expect(linesWith(text, "| ")).toEqual([]);
  });

  test("three hidden values are three lines: whether they are the same isn't known", async () => {
    const keys = ["a", "b", "c"];
    const at = (value: (key: string) => string, more: string) => bundle(`jobs: { ${keys.map((key) => `${key}: { name: ${key}, description: "${value(key)}" }`).join(", ")} }`, `variables: { ${keys.map((key) => `pw_${key}: { ${more}${key} }`).join(", ")} }\n`);
    const text = await report(at((key) => `\${var.pw_${key}}`, "default: hunter_"), at((key) => `{{secrets/app/${key}}}`, "sensitive: true, description: "));
    expect(text).not.toContain("The same change in several resources");
    expect(text).not.toContain("hunter");
    expect(linesWith(text, "description changed: \\*\\*\\*\\*")).toEqual(keys.map((key) => expect.stringContaining(`| job ${key} |`)));
  });

  test("the same edit to a task in three jobs says which task, and never reads as the jobs' own setting", async () => {
    const at = (seconds: number, last = "load") => bundle(`jobs: { ${["a", "b", "c"].map((key) => `${key}: { name: ${key}, timeout_seconds: 9000, tasks: [${task(key === "c" ? last : "load", `timeout_seconds: ${seconds}`)}] }`).join(", ")} }`);
    expect(linesWith(await report(at(60), at(120)), "timeout")).toEqual(["- 3 jobs (a, b and c), task load: timeout_seconds changed: ~~60~~ → 120"]);
    expect(linesWith(await report(at(60, "export"), at(120, "export")), "timeout")).toEqual(["- 3 jobs (a, b and c), 3 tasks: timeout_seconds changed: ~~60~~ → 120"]);
  });

  test("the same setting of a job and of tasks in other jobs is not one line", async () => {
    const at = (seconds: number) => bundle(`jobs: { a: { name: a, timeout_seconds: ${seconds} }, b: { name: b, tasks: [${task("load", `timeout_seconds: ${seconds}`)}] }, c: { name: c, tasks: [${task("load", `timeout_seconds: ${seconds}`)}] } }`);
    const text = await report(at(60), at(120));
    expect(linesWith(text, " jobs (")).toEqual([]);
    expect(linesWith(text, "timeout")).toHaveLength(3);
  });

  test("what only some targets have is below their names, once for those with the same", async () => {
    const at = (runs: string) => `bundle: { name: shop }\nresources: { jobs: { a: { name: a } } }\ntargets: { dev: {}, ${["test", "prod"].map((name) => `${name}: { resources: { jobs: { a: { ${runs} } } } }`).join(", ")} }\n`;
    const text = await report(at("max_concurrent_runs: 1"), at("max_concurrent_runs: 4"));
    expect(text).toContain("No changes here.");
    expect(text).toContain("**Targets test and prod: 1 more change**\n\n- job a: max_concurrent_runs changed: ~~1~~ → 4 (`databricks.yml:3`)\n");
  });

  test("what a deploy to one target may delete is said there too, also when only its variable changed", async () => {
    const at = (catalog: string, runs = 1) => `bundle: { name: shop }
variables: { catalog: { default: dev_cat } }
resources:
  schemas: { raw: { name: raw, catalog_name: "\${var.catalog}" } }
  volumes: { files: { name: f, catalog_name: "\${var.catalog}", schema_name: raw } }
  jobs: { a: { name: a, tags: { catalog: "\${var.catalog}" } } }
targets: { dev: {}, prod: { variables: { catalog: ${catalog} }, resources: { jobs: { a: { max_concurrent_runs: ${runs} } } } } }
`;
    const variable = "- variable catalog changed: ~~old~~ → new, used by 3 resources (`databricks.yml:7`)";
    const check = "- variable catalog: catalog_name changed: ~~old~~ → new. The next deploy may delete and recreate 1 schema (raw) and 1 volume (files). Everything in them may be lost.";
    expect(await report(at("old"), at("new"))).toContain(`**Target prod: 1 more change**\n\n${check}\n${variable}\n\n`);
    // Beside an edit made by hand too, and that one is told once.
    expect(await report(at("old"), at("new", 4))).toContain(`**Target prod: 2 more changes**\n\n${check}\n${variable}\n- job a: max_concurrent_runs changed: ~~1~~ → 4 (\`databricks.yml:7\`)\n\n`);
  });

  test("a warning in one target that has no variable behind it is told once", async () => {
    const at = (catalog: string) => `bundle: { name: shop }\nresources: { schemas: { raw: { name: raw, catalog_name: dev_cat } } }\ntargets: { dev: {}, prod: { resources: { schemas: { raw: { catalog_name: ${catalog} } } } } }\n`;
    expect(linesWith(await report(at("old"), at("new")), "catalog")).toEqual(["- schema raw: catalog_name changed: ~~old~~ → new (`databricks.yml:3`). The next deploy may delete and recreate this schema. Everything in it may be lost."]);
  });

  // Which warning is right for which target, not whether a deploy does it: that was run for #1213 and #1290.
  describe("a deploy does something else to another target (#1536)", () => {
    /** At the top, in dev and in prod. */
    type Guards = [top: boolean | undefined, dev?: boolean | undefined, prod?: boolean | undefined];
    const guard = (on: boolean | undefined) => (on === undefined ? "" : `lifecycle: { prevent_destroy: ${on} }`);
    const volume = (schema: string, top: boolean | undefined, dev?: boolean, prod?: boolean) => {
      const inTarget = (on: boolean | undefined) => (on === undefined ? "{}" : `{ resources: { volumes: { files: { ${guard(on)} } } } }`);
      return `bundle: { name: shop }\nresources: { volumes: { files: { name: f, catalog_name: c, schema_name: ${schema}, ${guard(top)} } } }\ntargets: { dev: ${inTarget(dev)}, prod: ${inTarget(prod)} }\n`;
    };
    const warnings = async (...guards: Guards) =>
      (await report(volume("raw", ...guards), volume("landing", ...guards))).split("\n").filter((line) => /^\*\*(Check|Target)|The next deploy/.test(line)).map((line) => line.replace(/^- .*?\)\. /, ""));
    const RECREATES = "The next deploy may delete and recreate this volume. Everything in it may be lost.";
    const STOPS = "The next deploy may stop: prevent_destroy protects this volume from being deleted and recreated.";

    const cases: { what: string; guards: Guards; expected: string[] }[] = [
      { what: "not protected in dev", guards: [true, false], expected: ["**Check before you deploy**", STOPS, "**Target dev: 1 to check before you deploy**", RECREATES] },
      { what: "protected in prod only", guards: [undefined, undefined, true], expected: ["**Check before you deploy**", RECREATES, "**Target prod: 1 to check before you deploy**", STOPS] },
      { what: "protected in every target, not at the top", guards: [undefined, true, true], expected: ["**Check before you deploy**", STOPS] },
      { what: "the same in all of them is said once", guards: [true], expected: ["**Check before you deploy**", STOPS] },
    ];
    test.each(cases)("$what", async ({ guards, expected }) => {
      expect(await warnings(...guards)).toEqual(expected);
    });

    test("a removed pipeline takes its tables along in one target only", async () => {
      const at = (cascades: string, pipelines: string) => `bundle: { name: shop }\nresources: { jobs: { a: { name: a } }, ${pipelines} }\ntargets: { dev: {}, prod: ${cascades} }\n`;
      const text = await report(at("{ resources: { pipelines: { ing: { cascade_on_destroy: true } } } }", "pipelines: { ing: { name: ing } }"), at("{}", ""));
      expect(text).toMatch(/\*\*Check before you deploy\*\*\n\n.*The next deploy may delete this pipeline\.\n/);
      expect(text).toMatch(/\*\*Target prod: 1 to check before you deploy\*\*\n\n.*The next deploy may delete this pipeline and its tables\.\n/);
    });

    test("an old name that only one target still uses", async () => {
      const at = (name: string) => `bundle: { name: shop }\nresources: { schemas: { raw: { name: ${name}, catalog_name: c } } }\ntargets: { dev: {}, prod: { resources: { pipelines: { ing: { name: ing, catalog: c, schema: raw } } } } }\n`;
      const text = await report(at("raw"), at("landing"));
      expect(text).not.toContain("**Check before you deploy**");
      expect(text).toMatch(/\*\*Target prod: 1 to check before you deploy\*\*\n\n.*pipeline ing.* still uses the old name/);
    });
  });

  test("text from a bundle stays text", async () => {
    const evil = "<img src=x onerror=alert(1)> [a](https://example.com) @someone #12 | `x` **b** https://example.com";
    const resources = (comment: string) => bundle(`schemas: { a: { name: a, catalog_name: c, comment: ${JSON.stringify(comment)}, properties: { ${JSON.stringify("</summary>")}: x${comment.length} } } }, ${job([`{ task_key: ${JSON.stringify(`</details>\n::error::${evil}`)}, max_retries: ${comment.length} }`])}`);
    const text = neutraliseCommands(await report(resources("one"), resources(`${evil}\n\n# Title\n::warning::x`)));
    expect(text).not.toMatch(/<img|(?<!\\)\]\(|@someone|(?:^|[^\w])#12|https:\/\/|^# Title|^\s*::/m);
    expect(text.match(/<\/?(?:details|summary)[^>]*>/g)).toEqual(["<details open>", "<summary>", "</summary>", "</details>"]);
    for (const row of linesWith(text, "| schema")) expect(row.replaceAll("\\|", "").split("|")).toHaveLength(4);
  });

  test("no value of a secret, also not in the name of a task", async () => {
    const at = (value: string) => bundle(`secrets: { k: { scope: s, name: k, value: ${value} } }, ${job([task("load", "max_retries: 1"), `{ task_key: ${value}, max_retries: ${value.length} }`, task("last", `max_retries: ${value.length}`, value)])}`);
    const text = await report(at("hunter2"), at("hunter22"));
    expect(text).not.toContain("hunter");
    expect(text).toContain("last");
  });

  test("too long for a comment: single resources go first, and the warnings always stay", async () => {
    const long = "x".repeat(150);
    const many = (value: string) => bundle(`volumes: { ${value === "a" ? "gone: { name: g, catalog_name: c, schema_name: s }, " : ""}keep: { name: k, catalog_name: c, schema_name: s } }, jobs: { ${Array.from({ length: 12 }, (_, index) => `j${index}: { tasks: [${Array.from({ length: 20 }, (__, at) => task(`t${at}`, `description: ${value}${index}${at}${long}`)).join(", ")}] }`).join(", ")} }`);
    const one = await compared(many("a"), many("b"), [], { path: "x" });
    const text = written(one);
    expect(text.length).toBeLessThanOrEqual(LONGEST_TEXT);
    expect(text).toContain("The next deploy may delete this volume and everything in it.");
    expect(text).toMatch(/The details of \d+ more resources are left out: the report would be too long for a comment\./);
    expect(text.match(/<details/g)!.length).toBe(text.match(/<\/details>/g)!.length);
    // Hundreds of such bundles: still one report that fits, and says where it stops.
    const all = written(...Array.from({ length: 250 }, () => one));
    expect(all.length).toBeLessThanOrEqual(LONGEST_TEXT);
    expect(all).toContain("The report was too long and stops here.");
  });

  describe("many changed code files that no resource names (#1307)", () => {
    const same = bundle("jobs: { a: { name: a } }");
    const changed = (...files: string[]): ChangedFile[] => files.map((file) => ({ file, change: "changed", lines: { added: 1, removed: 2 } }));
    const foldsIn = (text: string) => [text.match(/<details/g)?.length ?? 0, text.match(/<\/details>/g)?.length ?? 0];

    test("every file is in a closed fold, below its folder", async () => {
      const files: ChangedFile[] = [
        ...changed("setup.py", "src/shop/b.py"),
        { file: "src/shop/a.py", change: "added", lines: { added: 9, removed: 0 } },
        { file: "src/shop/old.py", change: "removed", lines: { added: 0, removed: 4 } },
        { file: "src/x.sql", change: "changed" },
        { file: "tests/a_test.py", change: "added" },
      ];
      expect(await report(same, same, files)).toContain(`**Not compared**

- 6 code files changed that no resource names. Code that runs may still use them.
  <details><summary>Show the 6 files, in 4 folders</summary>

  - Bundle folder: 1 changed
    - \`setup.py\` (1 line added, 2 removed)
  - \`src\`: 1 changed
    - \`x.sql\`
  - \`src/shop\`: 1 new, 1 changed, 1 removed
    - \`a.py\` (new)
    - \`b.py\` (1 line added, 2 removed)
    - ~~\`old.py\`~~ (4 lines removed)
  - \`tests\`: 1 new
    - \`a_test.py\` (new)

  </details>

<sub>`);
    });

    test("up to five stay in the sentence", async () => {
      const text = await report(same, same, changed("a.py", "b.py", "c.py", "d.py", "lib/e.py"));
      expect(linesWith(text, "code files")).toEqual(["- 5 code files changed that no resource names. Code that runs may still use them: " + ["a.py", "b.py", "c.py", "d.py", "lib/e.py"].map((name) => `${name} (1 line added, 2 removed)`).join(", ")]);
      expect(foldsIn(text)).toEqual([0, 0]);
    });

    test("none is left out, however many there are in however many folders", async () => {
      const names = Array.from({ length: 300 }, (_, index) => `d${index % 60}/f${index}.py`);
      const text = await report(same, same, changed(...names));
      expect(names.filter((name) => !text.includes(`\`${name.split("/")[1]!}\``))).toEqual([]);
      expect(text).not.toMatch(/and \d+ more/);
    });

    test("a name that Markdown would read as a list, a title or a link stays a name", async () => {
      const names = ["1. load.py", "# title.py", "- dash.py", "+ plus.py", "@someone.py", "a`b.py", "</details>.py", "[a](b).py"];
      const lines = linesWith(neutraliseCommands(await report(same, same, changed(...names))), "    - ");
      expect(lines).toHaveLength(names.length);
      for (const line of lines) expect(line).toMatch(/^ {4}- (`+)( ?).+\2\1 \(1 line added, 2 removed\)$/);
    });

    test("without room for them they are counted, and what changed in a resource stays", async () => {
      const name = (index: number) => `src/part_${index % 14}/${"x".repeat(60)}${index}.py`;
      const at = (value: number) => bundle(job([task("load", `max_retries: ${value}, timeout_seconds: ${value}`)]));
      const text = await report(at(1), at(2), changed(...Array.from({ length: 1400 }, (_, index) => name(index))));
      expect(text.length).toBeLessThanOrEqual(LONGEST_TEXT);
      expect(linesWith(text, "code files")).toEqual([expect.stringMatching(/^- 1400 code files changed that no resource names\. Code that runs may still use them: 100 in src\/part_0, .*, 100 in src\/part_\d+ and 4 more folders$/)]);
      expect(text).toContain("- task load: max_retries changed: ~~1~~ → 2");
      expect(text).not.toMatch(/left out|stops here/);
      expect(foldsIn(text)).toEqual([1, 1]);
    });

    test("bundles without changes that have the same to say are one part, after those with changes", async () => {
      const shared = changed(...Array.from({ length: 300 }, (_, index) => `../shared/file_${index}.py`));
      const sync = "sync: { paths: [., ../shared] }\n";
      const [job, volume] = ["jobs: { a: { name: a } }", "volumes: { raw: { name: r, catalog_name: c, schema_name: s } }"].map((resources) => bundle(resources, sync)) as [string, string];
      const quiet = (path: string, files = shared) => compared(job, job, files, { path });
      const others = await Promise.all(Array.from({ length: 50 }, (_, index) => quiet(`etl_${index}`)));
      const text = written(...others, await quiet("ml", changed("own.py")), await compared(volume, job, shared, { path: "zoo" }), { path: "late", notCompared: ["This bundle is new: everything in it is added."] });
      const titles = linesWith(text, "## Bundle changes");
      expect(titles).toEqual(["## Bundle changes: `zoo`", "## Bundle changes: `late`", `## Bundle changes: ${Array.from({ length: 10 }, (_, index) => `\`etl_${index}\``).join(", ")} and 40 more`, "## Bundle changes: `ml`"]);
      expect(text.slice(0, 400)).toContain("The next deploy may delete this volume and everything in it.");
      expect(text).not.toContain("stops here");
      // Once for the one with a change, and once for all 50.
      expect(linesWith(text, "300 code files changed")).toHaveLength(2);
      expect(linesWith(text, "No settings changed")).toEqual(Array.from({ length: 2 }, () => "Compared with `main` (c): No settings changed."));
      const withPython = `${job}python: { resources: [resources:load_resources] }\n`;
      expect(linesWith(await report(withPython, withPython), "No changes found")).toEqual(["Compared with `main` (c): No changes found in what was compared."]);
    });

    test("the lists of several bundles share the room: those that fit are whole, the others counted", async () => {
      const files = changed(...Array.from({ length: 600 }, (_, index) => `src/file_${index}.py`));
      const text = written(...(await Promise.all(["a", "b", "c", "d"].map((key) => compared(same, bundle(`jobs: { a: { name: ${key} } }`), files, { path: key })))));
      expect(text.length).toBeLessThanOrEqual(LONGEST_TEXT);
      expect(foldsIn(text)).toEqual([2, 2]);
      expect(linesWith(text, "    - `file_")).toHaveLength(1200);
      expect(linesWith(text, "still use them: 600 in src")).toHaveLength(2);
      expect(text).not.toContain("stops here");
    });

    test("in every length of report each fold is closed, and the last line is there", async () => {
      const at = (value: string) => bundle(`jobs: { ${Array.from({ length: 6 }, (_, index) => `j${index}: { tasks: [${Array.from({ length: 12 }, (__, key) => task(`t${key}`, `description: ${value}${index}${key}${"x".repeat(120)}`)).join(", ")}] }`).join(", ")} }`);
      for (const count of [6, 100, 400, 700, 1000]) {
        const one = await compared(at("a"), at("b"), changed(...Array.from({ length: count }, (_, index) => `src/p${index % 9}/file_${index}.py`)), { path: "x" });
        for (const bundles of [1, 2, 5, 40]) {
          const text = written(...Array.from({ length: bundles }, () => one));
          const [opened, closed] = foldsIn(text);
          expect({ count, bundles, fits: text.length <= LONGEST_TEXT, unclosed: opened! - closed! }).toEqual({ count, bundles, fits: true, unclosed: 0 });
          expect(text).toMatch(/\n<sub>Values are shown .*<\/sub>\n$/);
        }
      }
    }, 60_000);
  });

  test("bundles without changes are named on one line, and one that can't be compared says why", async () => {
    const same = bundle("jobs: { a: { name: a } }");
    const quiet = (path: string) => compared(same, same, [], { path });
    const start = "compared with `main` \\(\\w+\\)";
    expect(written(await quiet("etl"), await quiet("ml"))).toMatch(new RegExp(`^## Bundle changes\n\nNo settings changed in \`etl\` and \`ml\`, ${start}\\.\n\n<sub>`));
    const text = written({ path: "new", notCompared: ["This bundle is new: everything in it is added."] }, await quiet("ml"));
    expect(text).toMatch(new RegExp(`^## Bundle changes: \`new\`\n\nThis bundle is new: everything in it is added\\.\n\nNo settings changed in \`ml\`, ${start}\\.\n`));
  });
});

test("a name in a graph is only ever text", () => {
  expect(mermaidText("load_sales-1")).toBe("load_sales-1");
  expect(mermaidText('a"]; click')).toBe("a#34;#93;#59; click");
  expect(mermaidText("fa:fa-car")).toBe("fa#58;\u200bfa-car");
  expect(mermaidText("x".repeat(60))).toBe(`${"x".repeat(39)}#8230;`);
  expect(mermaidText("a\nb")).toBe("a#10;b");
});
