import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { buildInspectorIssues } from "../../../bundle/issues.js";
import { fixEdit } from "../../../bundle/quickFix.js";

// Names and settings deploy rejects though validate passes (#238): live, CLI v1.33.0, 2026-12-24.
// The fixture's JSON is what the CLI prints for the structural preview.
const bundleRoot = path.resolve(__dirname, "../../fixtures/rejected-settings");
const CODES = ["invalid_app_name", "invalid_schema_name", "invalid_volume_name", "pipeline_schema_and_target", "serverless_pipeline_clusters", "serverless_pipeline_edition"];

type Groups = Record<string, Record<string, Record<string, unknown>>>;

async function findings(edit: (resources: Groups, bundle: ParsedBundleConfig) => void = () => undefined, target?: string) {
  const bundle = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
  edit(bundle.resources as unknown as Groups, bundle);
  const graph = await extractBundleGraph(bundle, bundleRoot, target ? { target } : {});
  return buildInspectorIssues(graph, bundle, [], bundleRoot, target).filter((issue) => CODES.includes(issue.kind));
}

const keyOf = (issue: { resourceId?: string }) => issue.resourceId!.split(".").at(-1)!;

/** The finding for an app, schema or volume with this name, in place of a fixture resource's. */
async function named(group: "apps" | "schemas" | "volumes", name: unknown) {
  const key = { apps: "two", schemas: "capitals", volumes: "symbols" }[group];
  const issues = await findings((resources) => { resources[group]![key]!.name = name; });
  return issues.find((issue) => issue.resourceId === `resources.${group}.${key}`);
}

describe("settings deploy rejects though validate passes", () => {
  test("are errors on the line that writes them, naming a target only when others are fine", async () => {
    const issues = await findings();
    expect(issues.map((issue) => `${issue.line} ${issue.kind} ${issue.title}`).sort()).toEqual([
      '30 invalid_app_name App name "my_app" has characters Databricks doesn\'t accept, so deploy may fail.',
      '33 invalid_app_name App name "orders-dashboard-for-the-finance-team" is longer than 30 characters, so deploy may fail.',
      '36 invalid_app_name App name "a" is shorter than 2 characters, so deploy may fail.',
      '39 invalid_app_name App name "orders-" starts or ends with a dash, so deploy may fail.',
      '42 invalid_app_name App name "my_app-${workspace.current_user.short_name}" has characters Databricks doesn\'t accept, so deploy may fail.',
      '45 invalid_app_name App name "Shop_App" has characters Databricks doesn\'t accept on target "prod", so deploy may fail.',
      '60 invalid_schema_name Schema name "main.sales" has a dot, so deploy may fail.',
      '69 invalid_volume_name Volume name "raw files" has a space, so deploy may fail.',
      '73 invalid_volume_name Volume name "raw/files" has a slash, so deploy may fail.',
      '20 invalid_volume_name Volume name "landing zone" has a space on target "prod", so deploy may fail.',
      '91 pipeline_schema_and_target Pipeline "both" sets both schema and target, so deploy may fail.',
      '94 serverless_pipeline_clusters Pipeline "clusters" is serverless and also sets clusters, so deploy may fail.',
      '98 serverless_pipeline_clusters Pipeline "serverless_in_prod" is serverless and also sets clusters on target "prod", so deploy may fail.',
      '118 serverless_pipeline_edition Pipeline "edition_pro" is serverless and sets edition PRO, so deploy may fail.',
      '120 serverless_pipeline_edition Pipeline "edition_in_prod" is serverless and sets edition core on target "prod", so deploy may fail.',
    ].sort());
    expect(new Set(issues.map((issue) => issue.severity))).toEqual(new Set(["error"]));
    expect(new Set(issues.map((issue) => issue.id)).size).toBe(issues.length);
  });

  test("near miss (invalid_app_name): 2 and 30 characters, a digit first, and a reference the files don't fill are fine", async () => {
    const warned = (await findings()).map(keyOf);
    for (const quiet of ["thirty", "two", "reference"]) expect(warned).not.toContain(quiet);
    expect(await named("apps", "a".repeat(30))).toBeUndefined();
    expect(await named("apps", "a".repeat(31))).toBeDefined();
    // Too short or ending in a dash only as far as the files show.
    expect(await named("apps", "a${workspace.current_user.short_name}")).toBeUndefined();
    expect(await named("apps", "app-${workspace.current_user.short_name}")).toBeUndefined();
  });

  test("near miss (invalid_schema_name): capitals and dashes are fine", async () => {
    expect((await findings()).map(keyOf)).not.toContain("capitals");
    expect(await named("schemas", "${var.catalog}_sales")).toBeUndefined();
  });

  test("near miss (invalid_volume_name): symbols, accents and a value the files don't have are fine", async () => {
    const warned = (await findings()).map(keyOf);
    for (const quiet of ["symbols", "unknown"]) expect(warned).not.toContain(quiet);
  });

  test("near miss (pipeline_schema_and_target): only one of them, or an empty or unknown one, is fine", async () => {
    const warned = (await findings()).map(keyOf);
    for (const quiet of ["schema_only", "target_only"]) expect(warned).not.toContain(quiet);
    for (const target of ["", null, "${var.volume}"]) {
      const issues = await findings((resources) => { resources.pipelines!.both!.target = target; });
      expect(issues.map(keyOf)).not.toContain("both");
    }
  });

  test("near miss (serverless_pipeline_clusters): an empty list, or clusters without serverless, is fine", async () => {
    const warned = (await findings()).map(keyOf);
    for (const quiet of ["empty_list", "own_clusters"]) expect(warned).not.toContain(quiet);
    for (const serverless of [undefined, false, "${var.volume}"]) {
      const issues = await findings((resources) => { resources.pipelines!.clusters!.serverless = serverless; });
      expect(issues.map(keyOf)).not.toContain("clusters");
    }
  });

  // #1416: live, CLI v1.34.0, 2026-12-30.
  test("near miss (serverless_pipeline_edition): ADVANCED, no edition, or an edition without serverless, is fine", async () => {
    expect((await findings()).map(keyOf)).not.toContain("edition_advanced");
    const quiet = async (settings: Record<string, unknown>) => {
      const issues = await findings((resources) => { Object.assign(resources.pipelines!.edition_pro!, settings); });
      expect(issues.map(keyOf)).not.toContain("edition_pro");
    };
    for (const edition of ["advanced", "", null, undefined, "${var.volume}"]) await quiet({ edition });
    for (const serverless of [undefined, false, "${var.volume}"]) await quiet({ serverless });
  });

  test("a target that sets the edition, or gives the one its variable has, is reported", async () => {
    const edition = async (own: unknown, prod: unknown) => (await findings((resources, bundle) => {
      resources.pipelines!.edition_pro!.edition = own;
      bundle.variables = { ...bundle.variables, edition: { default: "ADVANCED" } };
      bundle.targets = { dev: {}, prod } as unknown as NonNullable<ParsedBundleConfig["targets"]>;
    })).filter((issue) => keyOf(issue) === "edition_pro").map((issue) => issue.title);
    const named = 'Pipeline "edition_pro" is serverless and sets edition CORE on target "prod", so deploy may fail.';
    expect(await edition("ADVANCED", { resources: { pipelines: { edition_pro: { edition: "CORE" } } } })).toEqual([named]);
    expect(await edition("${var.edition}", { variables: { edition: { default: "CORE" } } })).toEqual([named]);
    expect(await edition("PRO", { resources: { pipelines: { edition_pro: { edition: "ADVANCED" } } } }))
      .toEqual(['Pipeline "edition_pro" is serverless and sets edition PRO on target "dev", so deploy may fail.']);
  });

  test("a name is offered as a fix only when the file writes the whole name", async () => {
    const issues = await findings();
    const fixes = Object.fromEntries(issues.filter((issue) => issue.fix).map((issue) => [keyOf(issue), [issue.fix!.oldText, issue.fix!.newText]]));
    expect(fixes).toEqual({
      underscore: ["my_app", "my-app"],
      dash_at_end: ["orders-", "orders"],
      full_name: ["main.sales", "sales"],
      space: ["raw files", "raw_files"],
      slash: ["raw/files", "raw_files"],
      renamed_in_prod: ["landing zone", "landing_zone"],
    });
    // Each can be applied where the finding points (#1246): the light bulb looks nowhere else.
    for (const issue of issues.filter(({ fix }) => fix)) {
      const line = readFileSync(issue.file!, "utf8").split(/\r?\n/)[issue.line! - 1]!;
      const edit = fixEdit(line, issue.fix!.oldText, issue.fix!.newText, issue.column!);
      expect(edit && line.slice(0, edit.start) + edit.text + line.slice(edit.end)).toBe(line.replace(issue.fix!.oldText, issue.fix!.newText));
    }
    // From a variable, the fix is in words only; a name that is too long isn't cut.
    expect(issues.find((issue) => keyOf(issue) === "bad_in_prod")!.fixHint).toBe('Use only lowercase letters, numbers and dashes. Try "shop-app".');
    expect(issues.find((issue) => keyOf(issue) === "too_long")!.fixHint).toBe("Use 2 to 30 characters.");
  });

  test.each([
    ["apps", "My App", 'App name "My App" has characters Databricks doesn\'t accept, so deploy may fail.', "my-app"],
    ["apps", "__", 'App name "__" has characters Databricks doesn\'t accept, so deploy may fail.', undefined],
    ["volumes", "a b/c.d", 'Volume name "a b/c.d" has a space and a dot and a slash, so deploy may fail.', "d"],
    ["volumes", "a\tb", 'Volume name "a\tb" has a control character, so deploy may fail.', "a_b"],
    ["schemas", "${var.volume}.sales", 'Schema name "${var.volume}.sales" has a dot, so deploy may fail.', undefined],
  ] as const)("in %s, the name %j is reported", async (group, name, title, suggestion) => {
    const issue = await named(group, name);
    expect(issue?.title).toBe(title);
    expect(issue?.fix?.newText).toBe(suggestion);
  });

  // The CLI fills in only `${...}` here: cleaned up, `{{var.volume}}` became the name `volume}}` (#1284).
  test.each([
    ["schemas", "{{var.volume}}", "${var.volume}", "Write ${var.volume} instead of {{var.volume}}, which isn't filled in here."],
    ["schemas", "raw_{{ var.volume }}", "raw_${var.volume}", "Write ${var.volume} instead of {{ var.volume }}, which isn't filled in here."],
    ["volumes", "{{var.volume}}_${var.volume}", "${var.volume}_${var.volume}", "Write ${var.volume} instead of {{var.volume}}, which isn't filled in here."],
    ["apps", "shop-{{bundle.target}}", "shop-${bundle.target}", "Write ${bundle.target} instead of {{bundle.target}}, which isn't filled in here."],
    ["apps", "${{ var.volume }}", "${var.volume}", "Write ${var.volume} instead of ${{ var.volume }}, which isn't filled in here."],
    ["schemas", "{{var.not_declared}}", undefined, "Use the name itself, or a bundle variable written ${var.<name>}: {{var.not_declared}} isn't filled in here."],
    ["schemas", "{{job.parameters.name}}", undefined, "Use the name itself, or a bundle variable written ${var.<name>}: {{job.parameters.name}} isn't filled in here."],
    // Correcting one of the two would leave a name that is still refused.
    ["schemas", "{{var.volume}}_{{job.id}}", undefined, "Write ${var.volume} instead of {{var.volume}}, which isn't filled in here."],
    ["schemas", "{var.volume}", undefined, "Write only the schema's own name here, and the catalog in catalog_name."],
    ["apps", "$(var.volume)", undefined, "Use only lowercase letters, numbers and dashes."],
  ] as const)("in %s, the reference %j is never cleaned up into a name", async (group, name, corrected, fixHint) => {
    const issue = await named(group, name);
    expect(issue?.fixHint).toBe(fixHint);
    expect(issue?.fix).toEqual(corrected && { oldText: name, newText: corrected, title: `Change to "${corrected}"` });
  });

  test("a name that isn't text is left to the CLI", async () => {
    for (const name of [undefined, null, "", 12]) expect(await named("apps", name)).toBeUndefined();
  });

  test("with a target, only what the CLI resolved for it counts, and no target is named", async () => {
    const resolved = (name: string) => (resources: Groups, bundle: ParsedBundleConfig) => {
      delete bundle.targets;
      Object.assign(bundle.bundle!, { target: name === "Shop_App" ? "prod" : "dev" });
      resources.apps!.bad_in_prod!.name = name;
      resources.volumes!.renamed_in_prod!.name = name === "Shop_App" ? "landing zone" : "landing";
    };
    expect((await findings(resolved("shop-app"), "dev")).map(keyOf)).not.toContain("bad_in_prod");
    const prod = await findings(resolved("Shop_App"), "prod");
    expect(prod.find((issue) => keyOf(issue) === "bad_in_prod")!.title).toBe('App name "Shop_App" has characters Databricks doesn\'t accept, so deploy may fail.');
    // The target's own line, not the pipeline's or volume's.
    expect(prod.find((issue) => keyOf(issue) === "renamed_in_prod")!.line).toBe(20);
  });

  test("a variable with a different wrong value per target is one mistake, and a different mistake is another", async () => {
    const withNames = (dev: string, prod: string) => findings((resources, bundle) => {
      resources.apps!.two!.name = "${var.shop}";
      bundle.variables = { ...bundle.variables, shop: { default: "shop" } };
      const own = (name: string) => ({ variables: { shop: { default: name } } });
      bundle.targets = { dev: own(dev), prod: own(prod) } as unknown as NonNullable<ParsedBundleConfig["targets"]>;
    }).then((issues) => issues.filter((issue) => keyOf(issue) === "two"));

    const same = await withNames("my_shop", "My_Shop");
    expect(same.map((issue) => [issue.title, issue.fixHint])).toEqual([[
      'App name "${var.shop}" has characters Databricks doesn\'t accept, so deploy may fail.',
      'Use only lowercase letters, numbers and dashes. It is "my_shop", "My_Shop" there.',
    ]]);
    const different = await withNames("my_shop", "shop-");
    expect(different.map((issue) => issue.title)).toEqual([
      'App name "my_shop" has characters Databricks doesn\'t accept on target "dev", so deploy may fail.',
      'App name "shop-" starts or ends with a dash on target "prod", so deploy may fail.',
    ]);
    expect(new Set(different.map((issue) => issue.id)).size).toBe(2);
  });

  test("a target that leaves the name empty keeps the resource's own line", async () => {
    const issues = await findings((resources, bundle) => {
      resources.volumes!.renamed_in_prod!.name = "landing zone";
      const volumes = { renamed_in_prod: { name: null } };
      bundle.targets = { prod: { resources: { volumes } } } as unknown as NonNullable<ParsedBundleConfig["targets"]>;
    });
    expect(issues.find((issue) => keyOf(issue) === "renamed_in_prod")!.line).toBe(77);
  });

  test("a schema name the CLI put the target's prefix on gets no name to copy", async () => {
    const picked = (name: string) => findings((resources, bundle) => {
      delete bundle.targets;
      Object.assign(bundle, { presets: { name_prefix: "[dev ana] " } });
      Object.assign(bundle.bundle!, { target: "dev" });
      resources.schemas!.capitals!.name = name;
    }, "dev").then((issues) => issues.find((issue) => keyOf(issue) === "capitals")!.fixHint);
    expect(await picked("dev_ana_my sales")).toBe("Use a name without spaces, dots or slashes.");
    expect(await picked("dev_ana_main.sales")).toContain('Try "sales".');
  });

  test("a resource only a target has is checked too, and each target's own line is listed", async () => {
    const issues = await findings((_, bundle) => {
      const apps = { only_here: { name: "Only_Here", source_code_path: "./app" } };
      bundle.targets = { dev: { resources: { apps } }, prod: { resources: { apps } } } as unknown as NonNullable<ParsedBundleConfig["targets"]>;
    });
    const only = issues.filter((issue) => keyOf(issue) === "only_here");
    expect(only.map((issue) => issue.title)).toEqual(Array(2).fill('App name "Only_Here" has characters Databricks doesn\'t accept, so deploy may fail.'));
    expect(new Set(only.map((issue) => issue.id)).size).toBe(2);
  });
});

// Deployed on CLI v1.34.0, serverless, 2027-01-02, two runs each (#1531).
describe("a value of a job's run in a pipeline's configuration", () => {
  const inConfiguration = async (edit?: (pipelines: Groups[string], bundle: ParsedBundleConfig) => void, target?: string) => {
    const bundle = JSON.parse(readFileSync(path.join(bundleRoot, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    edit?.((bundle.resources as unknown as Groups).pipelines!, bundle);
    const graph = await extractBundleGraph(bundle, bundleRoot, target ? { target } : {});
    return buildInspectorIssues(graph, bundle, [], bundleRoot, target).filter((issue) => issue.kind === "dollar_job_parameter_reference");
  };

  test("is an error on its line, and {{...}} isn't offered as the fix", async () => {
    const issues = await inConfiguration();
    expect(issues.map(({ line, severity, title }) => `${line} ${severity} ${title}`)).toEqual([
      '129 error Pipeline "run_time_value" has ${tasks.load.values.rows} in configuration "name", so deploy may fail.',
      '128 error Pipeline "run_time_value" has ${job.run_id} in configuration "run", so deploy may fail.',
    ]);
    expect(issues[1]!.fixHint).toBe('Write the value itself, or remove "run". Only a job\'s own settings can use a value of its run: here, {{job.run_id}} stays as text.');
    // `name` here isn't the pipeline's name, so no rename is offered.
    expect(issues.map(({ fix }) => fix)).toEqual([undefined, undefined]);
    expect(new Set(issues.map(({ id }) => id)).size).toBe(2);
  });

  test("is found through a variable, and names the target that sets it", async () => {
    const issues = await inConfiguration((pipelines, bundle) => {
      pipelines.run_time_value!.configuration = { run: "${var.run}" };
      Object.assign(bundle.variables!, { run: { default: "nightly" } });
      const prod = bundle.targets!.prod as unknown as { variables: Record<string, unknown> };
      prod.variables.run = { value: "${job.run_id}", default: "${job.run_id}" };
    });
    expect(issues.map(({ title }) => title)).toEqual(['Pipeline "run_time_value" has ${job.run_id} in configuration "run" on target "prod", so deploy may fail.']);
  });

  test("is found with a target picked", async () => {
    const issues = await inConfiguration((_pipelines, bundle) => { delete (bundle as { targets?: unknown }).targets; }, "dev");
    expect(issues.map(({ line }) => line)).toEqual([129, 128]);
  });

  test("near miss (dollar_job_parameter_reference): every target replaces it, or it is text", async () => {
    const issues = await inConfiguration((_pipelines, bundle) => {
      for (const target of Object.values(bundle.targets as unknown as Record<string, { resources?: Record<string, Record<string, unknown>> }>)) {
        target.resources = { pipelines: { run_time_value: { configuration: { run: "nightly", name: "load" } } } };
      }
    });
    expect(issues).toEqual([]);
  });
});
