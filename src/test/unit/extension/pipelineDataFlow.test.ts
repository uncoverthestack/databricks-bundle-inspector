import { describe, expect, test } from "@jest/globals";
import { buildPipelineDataFlow, dataFlowColumnHeadings, dataFlowColumns, dataFlowSummary } from "../../../bundle/pipelineDataFlow.js";
import { readPipelineSql } from "../../../bundle/pipelineSql.js";

const flowOf = (files: Record<string, string>, defaults?: { catalog?: string; schema?: string }, notRead: { file: string; reason: string }[] = []) =>
  buildPipelineDataFlow(Object.entries(files).map(([file, sql]) => ({ file, result: readPipelineSql(sql) })), notRead, defaults);
const edgeNames = (flow: ReturnType<typeof flowOf>) => {
  const name = new Map(flow.nodes.map((node) => [node.id, node.name]));
  return flow.edges.map((edge) => `${name.get(edge.from)} -> ${name.get(edge.to)}`);
};

describe("pipeline data flow: joining a pipeline's SQL files", () => {
  test("Databricks' lakeflow_pipelines_sql example: a read in one file names a table made in another", () => {
    const flow = flowOf({
      "sample_trips.sql": "CREATE MATERIALIZED VIEW sample_trips AS SELECT pickup_zip, fare_amount FROM samples.nyctaxi.trips",
      "sample_zones.sql": "CREATE MATERIALIZED VIEW sample_zones AS SELECT pickup_zip, SUM(fare_amount) FROM sample_trips GROUP BY pickup_zip",
    });
    expect(edgeNames(flow)).toEqual(["samples.nyctaxi.trips -> sample_trips", "sample_trips -> sample_zones"]);
    expect(flow.nodes.map((node) => `${node.kind} ${node.name}`)).toEqual([
      "materialized_view sample_trips", "materialized_view sample_zones", "outside samples.nyctaxi.trips",
    ]);
    expect(dataFlowColumns(flow).map((column) => column.map((node) => node.name))).toEqual([
      ["samples.nyctaxi.trips"], ["sample_trips"], ["sample_zones"],
    ]);
  });

  test("a full name is the pipeline's own table only when its catalog and schema match the defaults", () => {
    const sql = { "a.sql": "CREATE MATERIALIZED VIEW orders AS SELECT 1; CREATE MATERIALIZED VIEW report AS SELECT * FROM main.sales.orders" };
    expect(edgeNames(flowOf(sql, { catalog: "main", schema: "sales" }))).toEqual(["orders -> report"]);
    expect(edgeNames(flowOf(sql, { catalog: "main", schema: "other" }))).toEqual(["main.sales.orders -> report"]);
  });

  test("with defaults from unresolved variables, a full name stays outside and says it may be the same", () => {
    const flow = flowOf(
      { "a.sql": "CREATE MATERIALIZED VIEW orders AS SELECT 1; CREATE MATERIALIZED VIEW report AS SELECT * FROM main.sales.orders" },
      { catalog: "${var.catalog}", schema: "${var.schema}" },
    );
    expect(flow.nodes.find((node) => node.name === "main.sales.orders")).toEqual(expect.objectContaining({ kind: "outside", maybeSameAs: "orders" }));
  });

  test("a table only a flow writes is still drawn, as written by a flow", () => {
    const flow = flowOf({ "a.sql": "CREATE FLOW f AS INSERT INTO landing BY NAME SELECT * FROM STREAM(raw.events)" });
    expect(flow.nodes.find((node) => node.name === "landing")?.kind).toBe("flow_target");
    expect(edgeNames(flow)).toEqual(["raw.events -> landing"]);
  });

  test("a flow target created in another file takes that file's kind", () => {
    const flow = flowOf({
      "flows.sql": "CREATE FLOW f AS INSERT INTO landing BY NAME SELECT * FROM STREAM(raw.events)",
      "tables.sql": "CREATE OR REFRESH STREAMING TABLE landing",
    });
    expect(flow.nodes.find((node) => node.name === "landing")).toEqual(expect.objectContaining({ kind: "streaming_table", file: "tables.sql" }));
  });

  test("a table created twice is drawn once and says where the second one is", () => {
    const flow = flowOf({ "a.sql": "CREATE MATERIALIZED VIEW t AS SELECT 1", "b.sql": "\nCREATE MATERIALIZED VIEW t AS SELECT 2" });
    expect(flow.nodes).toHaveLength(1);
    expect(flow.nodes[0]!.definedAgain).toEqual({ file: "b.sql", line: 2 });
  });

  test("files and outside tables sit in the first column; a loop does not grow forever", () => {
    const flow = flowOf({ "a.sql": "CREATE STREAMING TABLE raw AS SELECT * FROM STREAM read_files('/Volumes/in'); CREATE MATERIALIZED VIEW a AS SELECT * FROM b; CREATE MATERIALIZED VIEW b AS SELECT * FROM a" });
    const columns = dataFlowColumns(flow).map((column) => column.map((node) => node.name).sort());
    expect(columns[0]).toEqual(["/Volumes/in"]);
    expect(columns.flat().sort()).toEqual(["/Volumes/in", "a", "b", "raw"]);
  });

  test("an outside source sits just before the table it feeds, so its line never runs behind a box", () => {
    // The e2e fixture's shape: orders_silver is in column 2; the archive table feeds only it.
    const flow = flowOf({
      "bronze.sql": "CREATE STREAMING TABLE orders_bronze AS SELECT * FROM STREAM read_files('/Volumes/in')",
      "silver.sql": "CREATE STREAMING TABLE orders_silver AS SELECT * FROM STREAM(orders_bronze)",
      "backfill.sql": "CREATE FLOW f AS INSERT ONCE INTO orders_silver BY NAME SELECT * FROM main.archive.orders_2024; CREATE MATERIALIZED VIEW orders_audit AS SELECT * FROM ${x}.y",
    });
    const columns = dataFlowColumns(flow).map((column) => column.map((node) => node.name));
    const at = (name: string) => columns.findIndex((column) => column.includes(name));
    expect(at("main.archive.orders_2024")).toBe(at("orders_silver") - 1);
    expect(at("/Volumes/in")).toBe(at("orders_bronze") - 1);
    // A box linked to nothing goes last in its column, out of the way of the lines.
    const column1 = columns[at("orders_bronze")]!;
    expect(column1[column1.length - 1]).toBe("orders_audit");
  });

  test("what could not be read keeps its file, and skipped Python files are listed", () => {
    const flow = flowOf({ "a.sql": "CREATE MATERIALIZED VIEW m AS SELECT * FROM ${source}.orders" }, {}, [{ file: "b.py", reason: "Python" }]);
    expect(flow.unread).toEqual([{ file: "a.sql", line: 1, reason: "a read named by a setting: ${source}.orders", target: "dataset:m" }]);
    expect(flow.notRead).toEqual([{ file: "b.py", reason: "Python" }]);
  });

  test("the same read twice is one line", () => {
    const flow = flowOf({ "a.sql": "CREATE MATERIALIZED VIEW m AS SELECT * FROM x JOIN x y ON x.id = y.id" });
    expect(edgeNames(flow)).toEqual(["x -> m"]);
  });

  test("a later streaming read upgrades a deduplicated batch edge to streaming (#593)", () => {
    const batchThenStream = flowOf({
      "a.sql": "CREATE STREAMING TABLE m AS SELECT * FROM src UNION ALL SELECT * FROM STREAM(src)",
    });
    expect(batchThenStream.edges).toEqual([
      expect.objectContaining({ from: "outside:src", to: "dataset:m", streaming: true }),
    ]);

    const streamThenBatch = flowOf({
      "a.sql": "CREATE STREAMING TABLE m AS SELECT * FROM STREAM(src) UNION ALL SELECT * FROM src",
    });
    expect(streamThenBatch.edges).toEqual([
      expect.objectContaining({ from: "outside:src", to: "dataset:m", streaming: true }),
    ]);

    const batchOnly = flowOf({
      "a.sql": "CREATE MATERIALIZED VIEW m AS SELECT * FROM src UNION ALL SELECT * FROM src",
    });
    expect(batchOnly.edges).toEqual([
      expect.objectContaining({ from: "outside:src", to: "dataset:m", streaming: false }),
    ]);

    const distinctFlows = flowOf({
      "a.sql": `
        CREATE STREAMING TABLE m;
        CREATE FLOW f_batch AS INSERT INTO m BY NAME SELECT * FROM src;
        CREATE FLOW f_stream AS INSERT INTO m BY NAME SELECT * FROM STREAM(src);
      `,
    });
    expect(distinctFlows.edges).toEqual([
      expect.objectContaining({ from: "outside:src", to: "dataset:m", flow: "f_batch", streaming: false }),
      expect.objectContaining({ from: "outside:src", to: "dataset:m", flow: "f_stream", streaming: true }),
    ]);
  });

  test("USE variables and multiline dotted names connect datasets to pipeline defaults (#593)", () => {
    const sql = `
      USE CATALOG \${cat};
      USE SCHEMA \${sch};
      CREATE MATERIALIZED VIEW orders AS SELECT 1;
      CREATE MATERIALIZED VIEW report AS SELECT * FROM main .
        sales . orders;
    `;
    const flow = buildPipelineDataFlow(
      [{ file: "a.sql", result: readPipelineSql(sql, { cat: "main", sch: "sales" }) }],
      [],
      { catalog: "main", schema: "sales" },
    );
    expect(edgeNames(flow)).toEqual(["orders -> report"]);
    expect(flow.nodes.every((node) => node.kind !== "outside")).toBe(true);
  });
});

describe("summary line and column headings (#883)", () => {
  test("a chain from one outside source: sources, then a step per column", () => {
    const flow = flowOf({
      "bronze.sql": "CREATE STREAMING TABLE bronze AS SELECT * FROM STREAM(main.raw.events);",
      "silver.sql": "CREATE MATERIALIZED VIEW silver AS SELECT * FROM bronze;",
      "gold.sql": "CREATE MATERIALIZED VIEW gold AS SELECT * FROM silver;",
    });
    const columns = dataFlowColumns(flow);
    expect(dataFlowColumnHeadings(columns)).toEqual(["Outside sources", "Step 1", "Step 2", "Step 3"]);
    expect(dataFlowSummary(flow, columns)).toBe("3 tables and views · 1 outside source · 3 SQL files · 3 steps");
  });

  test("one table with no outside source: no source count and no step count", () => {
    const flow = flowOf({ "one.sql": "CREATE MATERIALIZED VIEW one AS SELECT 1;" });
    const columns = dataFlowColumns(flow);
    expect(dataFlowColumnHeadings(columns)).toEqual(["Step 1"]);
    expect(dataFlowSummary(flow, columns)).toBe("1 table or view · 1 SQL file");
  });

  test("a source read only by a later table shares that table's column, which keeps its step", () => {
    const flow = flowOf({
      "a.sql": "CREATE MATERIALIZED VIEW a AS SELECT 1;",
      "b.sql": "CREATE MATERIALIZED VIEW b AS SELECT * FROM a JOIN main.ref.codes;",
      "c.sql": "CREATE MATERIALIZED VIEW c AS SELECT * FROM b JOIN main.ref.regions;",
    });
    const headings = dataFlowColumnHeadings(dataFlowColumns(flow));
    expect(headings.filter((h) => h.startsWith("Step"))).toEqual(["Step 1", "Step 2", "Step 3"]);
  });
});

// Live, CLI v1.33.0, 2026-12-24, two runs each: a read of a name no table has passes validate and
// deploy, and the run fails at the start with only that name. An older table with it is read quietly.
describe("a read one typing mistake away from the pipeline's own table (#1240)", () => {
  const made = "CREATE MATERIALIZED VIEW orders_clean AS SELECT 1; ";
  const meant = (flow: ReturnType<typeof flowOf>) => flow.nodes.flatMap((node) => (node.mayMean ? [`${node.name} -> ${node.mayMean}`] : []));
  const reading = (name: string, sql = made) => ({ "a.sql": `${sql}CREATE MATERIALIZED VIEW report AS SELECT * FROM ${name}` });

  test.each([
    ["two letters swapped", "orders_claen"],
    ["a letter left out", "orders_clan"],
    ["a letter too many", "orders_cleann"],
    ["a wrong letter", "orders_cleam"],
    ["no underscore", "ordersclean"],
    ["the older LIVE. in front", "LIVE.orders_claen"],
    ["the pipeline's catalog and schema written out", "main.sales.orders_claen"],
  ])("%s", (_name, name) => {
    expect(meant(flowOf(reading(name), { catalog: "main", schema: "sales" }))).toEqual([`${name.replace("LIVE.", "")} -> orders_clean`]);
  });

  test("across files, and with the catalog and schema not known", () => {
    expect(meant(flowOf({ "a.sql": made, "b.sql": "CREATE MATERIALIZED VIEW report AS SELECT * FROM orders_claen" }))).toEqual(["orders_claen -> orders_clean"]);
  });

  test.each([
    ["the right name", reading("orders_clean")],
    ["another schema", reading("main.raw.orders_claen")],
    ["another catalog", reading("raw.sales.orders_claen")],
    ["two mistakes", reading("order_claen")],
    ["only a number differs", reading("orders_2", "CREATE MATERIALIZED VIEW orders_1 AS SELECT 1; ")],
    ["a word more", reading("raw_orders_clean")],
    ["very short", reading("tb", "CREATE MATERIALIZED VIEW ta AS SELECT 1; ")],
    ["two of its tables are as close", reading("orders_clea", `${made}CREATE MATERIALIZED VIEW orders_clear AS SELECT 1; `)],
    ["a table named by a setting may be the one", reading("orders_claen", `${made}CREATE MATERIALIZED VIEW \${name} AS SELECT 1; `)],
  ])("nothing said: %s", (_name, files) => {
    expect(meant(flowOf(files, { catalog: "main", schema: "sales" }))).toEqual([]);
  });

  test("nothing said when a source isn't read", () => {
    expect(meant(flowOf(reading("orders_claen"), {}, [{ file: "b.ipynb", reason: "notebook" }]))).toEqual([]);
  });
});
