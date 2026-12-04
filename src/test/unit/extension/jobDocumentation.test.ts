import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "@jest/globals";
import { collectNativeDocumentationSignals } from "../../../bundle/documentationSignals.js";
import { extractBundleGraph } from "../../../bundle/graph/bundleGraph.js";
import type { ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import {
  buildJobDocumentation,
  renderJobDocumentationMarkdown,
} from "../../../bundle/jobDocumentation.js";

describe("job documentation", () => {
  test("renders native purpose, dbi task notes, and execution flow", async () => {
    const parsedBundle: ParsedBundleConfig = {
      bundle: { name: "demo-bundle" },
      resources: {
        jobs: {
          daily_ingest: {
            name: "Daily ingest",
            description: "Refreshes staging data for reporting.",
            parameters: [{ name: "env", default: "dev" }],
            tasks: [
              {
                task_key: "load_source",
                description: "Loads source rows.",
                notebook_task: { notebook_path: "./notebooks/load.py" },
              },
              {
                task_key: "validate_source",
                depends_on: [{ task_key: "load_source" }],
                sql_task: {
                  file: { path: "./queries/validate.sql" },
                  warehouse_id: "warehouse_id",
                },
              },
            ],
          },
        },
      },
    };
    const graph = await extractBundleGraph(parsedBundle);
    const signals = [
      ...collectNativeDocumentationSignals(parsedBundle),
      {
        scope: "task" as const,
        source: "dbi_comment" as const,
        jobKey: "daily_ingest",
        taskKey: "validate_source",
        text: "Blocks publishing if the row count looks wrong.",
        yamlPath: "resources.jobs.daily_ingest.tasks.validate_source",
      },
    ];

    const doc = buildJobDocumentation(
      parsedBundle,
      graph,
      "daily_ingest",
      signals,
      [],
    );
    const markdown = renderJobDocumentationMarkdown(doc);

    expect(markdown).toContain("# Job: Daily ingest");
    expect(markdown).toContain("Refreshes staging data for reporting.");
    expect(markdown).toContain("### validate\\_source");
    expect(markdown).toContain("Blocks publishing if the row count looks wrong.");
    expect(markdown).toContain("flowchart LR");
    expect(markdown).toContain("`validate_source` depends on `load_source`");
  });

  test("omits inspector issues from generated markdown", async () => {
    const parsedBundle: ParsedBundleConfig = {
      bundle: { name: "demo-bundle" },
      resources: {
        jobs: {
          config_job: {
            name: "config_job",
            tasks: [
              {
                task_key: "load",
                notebook_task: { notebook_path: "./load.py" },
              },
            ],
          },
        },
      },
    };
    const graph = await extractBundleGraph(parsedBundle);
    const doc = buildJobDocumentation(
      parsedBundle,
      graph,
      "config_job",
      [],
      [
        {
          id: "validation:0:0",
          severity: "warning",
          kind: "unknown_or_deprecated_field",
          title: "Unknown or deprecated field",
          detail: "desription",
          fixHint:
            "Remove the field or update it to a Databricks Bundle field supported by your CLI version.",
        },
      ],
    );
    const markdown = renderJobDocumentationMarkdown(doc);

    expect(markdown).not.toContain("## Known Issues");
    expect(markdown).not.toContain("| Issues |");
    expect(markdown).not.toContain("Unknown or deprecated field");
    expect(markdown).not.toContain(
      "Databricks CLI reported bundle diagnostics",
    );
  });
  test("source text cannot close Markdown code spans or Mermaid labels (#794)", async () => {
    const root = path.resolve("src/test/fixtures/job-settings");
    const bundle = JSON.parse(readFileSync(path.join(root, "validated-bundle.json"), "utf8")) as ParsedBundleConfig;
    const doc = buildJobDocumentation(bundle, await extractBundleGraph(bundle, root), "one_trigger", [], []);
    doc.bundleName = String.raw`C:\data\jobs|[name]`;
    doc.jobName = '<img src=x> *job*';
    doc.purpose = '<script>literal</script>\nsecond paragraph';
    doc.notes = ['@team [click](https://example.com)'];
    doc.tasks[0]!.key = 'a"\\#<>\nend';
    doc.tasks[0]!.files = ["C:\\dir\\a\\|b\\`tail"];
    const markdown = renderJobDocumentationMarkdown(doc);
    expect(markdown).toContain('# Job: &lt;img src=x&gt; \\*job\\*');
    expect(markdown).toContain('C:\\\\data\\\\jobs\\|\\[name\\]');
    expect(markdown).toContain('&lt;script&gt;literal&lt;/script&gt;\nsecond paragraph');
    expect(markdown).toContain('task_1["a#34;#92;#35;#60;#62;#10;end"]');
    expect(markdown).toContain('`` C:\\dir\\a\\|b\\`tail ``');
    expect(markdown).toContain('@\u200bteam \\[click\\](https:\u200b//example.com)');
  });
});
