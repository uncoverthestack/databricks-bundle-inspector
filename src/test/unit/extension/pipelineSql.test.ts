import { describe, expect, test } from "@jest/globals";
import { readPipelineSql, tokenize } from "../../../bundle/pipelineSql.js";

const edges = (sql: string, config?: Record<string, string>) =>
  readPipelineSql(sql, config).reads.map((read) => `${read.source} -> ${read.target}`);
const names = (sql: string) => readPipelineSql(sql).datasets.map((d) => `${d.kind} ${d.name}`);

describe("pipeline SQL: what each statement creates (Databricks pipeline SQL reference)", () => {
  test("streaming tables, materialized views, views, tables", () => {
    expect(names(`
      CREATE OR REFRESH STREAMING TABLE raw AS SELECT * FROM STREAM read_files('/Volumes/x');
      CREATE OR REFRESH MATERIALIZED VIEW mv AS SELECT * FROM raw;
      CREATE TEMPORARY VIEW tv AS SELECT 1;
      CREATE VIEW v AS SELECT * FROM mv;
      CREATE TABLE output FLOW INSERT BY NAME SELECT * FROM STREAM(samples.tpch.orders);
      CREATE OR REFRESH PRIVATE MATERIALIZED VIEW priv AS SELECT * FROM mv;
    `)).toEqual([
      "streaming_table raw", "materialized_view mv", "view tv", "view v", "table output", "materialized_view priv",
    ]);
  });

  test("a streaming table with no query, filled by a flow", () => {
    const result = readPipelineSql(`
      CREATE OR REFRESH STREAMING TABLE orders;
      CREATE FLOW users_flow AS INSERT INTO orders BY NAME SELECT * FROM stream(raw_data.users);
    `);
    expect(result.datasets.map((d) => d.name)).toEqual(["orders"]);
    expect(result.reads).toEqual([expect.objectContaining({ source: "raw_data.users", target: "orders", streaming: true, flow: "users_flow" })]);
  });

  test("AUTO CDC and its older name APPLY CHANGES write into their target", () => {
    expect(edges(`
      CREATE OR REFRESH STREAMING TABLE target;
      CREATE FLOW flow AS AUTO CDC INTO target FROM stream(cdc_data.users) KEYS (userId) APPLY AS DELETE WHEN operation = "DELETE" SEQUENCE BY sequenceNum;
      APPLY CHANGES INTO LIVE.legacy_target FROM STREAM(LIVE.cdc_raw) KEYS (id) SEQUENCE BY ts;
    `)).toEqual(["cdc_data.users -> target", "cdc_raw -> legacy_target"]);
  });

  test("one-time flows: INSERT ONCE", () => {
    expect(edges(`CREATE FLOW backfill_users AS INSERT ONCE INTO users BY NAME SELECT * FROM user_backfill_table;`)).toEqual(["user_backfill_table -> users"]);
  });

  test("the legacy LIVE keyword and LIVE. prefix", () => {
    expect(names(`CREATE OR REFRESH LIVE TABLE old_mv AS SELECT * FROM LIVE.raw; CREATE STREAMING LIVE TABLE old_st AS SELECT * FROM STREAM(LIVE.raw);`))
      .toEqual(["materialized_view old_mv", "streaming_table old_st"]);
    expect(edges(`CREATE LIVE TABLE a AS SELECT * FROM LIVE.raw`)).toEqual(["raw -> a"]);
  });
});

describe("pipeline SQL: what each query reads", () => {
  test("joins, commas, aliases and three-part names", () => {
    expect(edges(`
      CREATE MATERIALIZED VIEW m AS
      SELECT * FROM main.sales.orders o
      JOIN customers AS c ON o.id = c.id
      LEFT JOIN \`weird name\`.x w USING (id), extra e;
    `).sort()).toEqual(["customers -> m", "extra -> m", "main.sales.orders -> m", "weird name.x -> m"]);
  });

  test("a FROM inside a function is not a table", () => {
    expect(edges(`
      CREATE MATERIALIZED VIEW m AS
      SELECT EXTRACT(YEAR FROM order_date) y, TRIM(BOTH ' ' FROM name) n, SUBSTRING(code FROM 2) s, a IS DISTINCT FROM b
      FROM orders;
    `)).toEqual(["orders -> m"]);
  });

  test("a subquery's own FROM is read; a WITH name is not a table", () => {
    expect(edges(`
      CREATE MATERIALIZED VIEW m AS
      WITH recent AS (SELECT * FROM orders WHERE d > '2026-01-01')
      SELECT * FROM recent WHERE id IN (SELECT id FROM vip);
    `)).toEqual(["orders -> m", "vip -> m"]);
  });

  test("read_files is a file source; other table functions are reported, not guessed", () => {
    const result = readPipelineSql(`CREATE STREAMING TABLE a AS SELECT * FROM STREAM read_files('/Volumes/main/raw/in', format => 'json');
      CREATE MATERIALIZED VIEW b AS SELECT * FROM my_table_function(1)`);
    expect(result.reads.map((r) => r.source)).toEqual(["files:/Volumes/main/raw/in"]);
    expect(result.unread.map((u) => u.reason)).toEqual(["reads from the function my_table_function(…)"]);
  });

  test("Spark's direct file reads, FROM format.`path`, are file sources", () => {
    expect(edges("CREATE MATERIALIZED VIEW a AS SELECT * FROM parquet.`/databricks-datasets/x/`; CREATE MATERIALIZED VIEW b AS SELECT * FROM json.`dbfs:/data/y.json` j JOIN delta.`s3://bucket/z` d ON j.k = d.k"))
      .toEqual(["files:/databricks-datasets/x/ -> a", "files:dbfs:/data/y.json -> b", "files:s3://bucket/z -> b"]);
    // A real table in a schema called json stays a table.
    expect(edges("CREATE MATERIALIZED VIEW c AS SELECT * FROM json.events")).toEqual(["json.events -> c"]);
  });

  test("words inside strings and comments are not read", () => {
    expect(edges(`
      -- CREATE MATERIALIZED VIEW ghost AS SELECT * FROM nowhere;
      /* FROM also_nowhere */
      CREATE MATERIALIZED VIEW m COMMENT 'built FROM the orders table' AS SELECT 'x FROM y' AS t FROM orders;
    `)).toEqual(["orders -> m"]);
  });

  test("statements without semicolons, as in Databricks' own examples", () => {
    expect(edges(`-- first\nCREATE MATERIALIZED VIEW a AS SELECT * FROM src\n\n-- second\nCREATE MATERIALIZED VIEW b AS SELECT * FROM a\nAPPLY CHANGES INTO c FROM STREAM(b) KEYS (id) SEQUENCE BY ts`))
      .toEqual(["src -> a", "a -> b", "b -> c"]);
  });

  test("AUTO CDC FROM SNAPSHOT reads the snapshot query; the version helpers read no table", () => {
    const result = readPipelineSql(`CREATE FLOW f AS AUTO CDC INTO orders
      FROM SNAPSHOT (SELECT * FROM read_files('/Volumes/c/s/in/') WHERE p = (SELECT version.path FROM current_snapshot_version()))
      WITH VERSION (SELECT struct(t, path) AS version FROM list_files('/Volumes/c/s/in/') WHERE NOT EXISTS (SELECT 1 FROM last_snapshot_version()))
      KEYS (id) STORED AS SCD TYPE 2`);
    expect(result.reads.map((r) => `${r.source} -> ${r.target}`)).toEqual(["files:/Volumes/c/s/in/ -> orders"]);
    expect(result.unread).toEqual([]);
  });

  test("the Databricks notebook source format", () => {
    expect(edges(`-- Databricks notebook source\nCREATE MATERIALIZED VIEW a AS SELECT * FROM b\n\n-- COMMAND ----------\n\nCREATE MATERIALIZED VIEW c AS SELECT * FROM a`))
      .toEqual(["b -> a", "a -> c"]);
  });

  test("lines point at the name", () => {
    const result = readPipelineSql(`\n\nCREATE MATERIALIZED VIEW\n  a AS\nSELECT *\nFROM b`);
    expect(result.datasets[0]!.line).toBe(4);
    expect(result.reads[0]!.line).toBe(6);
  });
});

describe("pipeline SQL: settings in names", () => {
  test("a ${key} the pipeline's configuration gives is filled in", () => {
    expect(edges(`CREATE MATERIALIZED VIEW \${env}_m AS SELECT * FROM \${source_schema}.orders`, { env: "dev", source_schema: "raw" }))
      .toEqual(["raw.orders -> dev_m"]);
  });

  test("a file path fills ${key} from the configuration, and keeps it as written otherwise", () => {
    expect(edges(`CREATE STREAMING TABLE a AS SELECT * FROM STREAM read_files('\${landing}/orders')`, { landing: "/Volumes/main/sales/landing" }))
      .toEqual(["files:/Volumes/main/sales/landing/orders -> a"]);
    expect(edges(`CREATE STREAMING TABLE a AS SELECT * FROM STREAM read_files('\${landing}/orders')`)).toEqual(["files:${landing}/orders -> a"]);
  });

  // Live, serverless pipeline, 2026-11-25: `${my.src}` with `my.src: src_dotted` read the
  // pipeline's src_dotted (update COMPLETED, twice); `${not.set}` failed "Failed to analyze flow".
  test("a key with a dot in it fills in like any other: the dot is part of the key's name", () => {
    const config = { "my.src": "src_dotted", "my.catalog": "main", "my.name": "gold" };
    // The pipeline's own table is matched by the name it reads.
    expect(edges(`CREATE MATERIALIZED VIEW src_dotted AS SELECT 1 AS x;\nCREATE MATERIALIZED VIEW mv AS SELECT * FROM \${my.src};`, config))
      .toEqual(["src_dotted -> mv"]);
    expect(edges(`CREATE MATERIALIZED VIEW a AS SELECT * FROM \${my.catalog}.sales.orders`, config)).toEqual(["main.sales.orders -> a"]);
    expect(readPipelineSql(`CREATE MATERIALIZED VIEW \${my.name} AS SELECT * FROM t1`, config).datasets.map((d) => d.name)).toEqual(["gold"]);
    // In backticks, as written.
    expect(edges("CREATE MATERIALIZED VIEW a AS SELECT * FROM `${my.src}`", config)).toEqual(["src_dotted -> a"]);
  });

  test("a dot outside the ${key} still keeps a backticked part whole", () => {
    expect(edges("CREATE MATERIALIZED VIEW a AS SELECT * FROM main.`odd.${env}`", { env: "dev" })).toEqual(["main.`odd.dev` -> a"]);
    expect(edges("CREATE MATERIALIZED VIEW a AS SELECT * FROM main.`odd.name`")).toEqual(["main.`odd.name` -> a"]);
  });

  test("a dotted key the configuration does not give is still unreadable", () => {
    const result = readPipelineSql(`CREATE MATERIALIZED VIEW m AS SELECT * FROM \${not.set}`, { "my.src": "x" });
    expect(result.reads).toEqual([]);
    expect(result.unread.map((u) => u.reason)).toEqual(["a read named by a setting: ${not.set}"]);
  });

  test("a ${key} the configuration does not give makes the name unreadable, not guessed", () => {
    const result = readPipelineSql(`CREATE MATERIALIZED VIEW m AS SELECT * FROM \${source}.orders; CREATE MATERIALIZED VIEW \${name} AS SELECT 1`);
    expect(result.reads).toEqual([]);
    expect(result.datasets.map((d) => d.name)).toEqual(["m"]);
    expect(result.unread.map((u) => u.reason)).toEqual(["a read named by a setting: ${source}.orders", "a table named by a setting: ${name}"]);
  });
});

// https://docs.databricks.com/aws/en/ldp/parameters: a parameter sets a catalog, schema or
// table name with IDENTIFIER(:name) or a :name marker. The value is only known when the
// pipeline runs, so the name is reported, never guessed or dropped (#761).
describe("pipeline SQL: names set by a parameter", () => {
  test("USE with IDENTIFIER leaves the catalog and schema unknown", () => {
    const result = readPipelineSql(`USE CATALOG IDENTIFIER(:source_catalog);
      USE SCHEMA IDENTIFIER(:source_schema);
      CREATE MATERIALIZED VIEW daily AS SELECT * FROM transactions`);
    expect(result.datasets).toEqual([expect.objectContaining({ name: "daily", namespace: { catalog: null, schema: null } })]);
    expect(result.reads).toEqual([expect.objectContaining({ source: "transactions", target: "daily", namespace: { catalog: null, schema: null } })]);
    expect(result.unread).toEqual([]);
    // Each form of USE: with and without the CATALOG / SCHEMA / DATABASE word.
    for (const use of ["USE IDENTIFIER(:s)", "USE DATABASE IDENTIFIER(:s)", "USE SCHEMA :s", "USE CATALOG IDENTIFIER(:c || '_dev')"]) {
      const after = readPipelineSql(`USE CATALOG main; USE SCHEMA sales; ${use}; CREATE MATERIALIZED VIEW m AS SELECT 1`);
      expect(after.datasets[0]!.namespace).toEqual({ catalog: null, schema: null });
    }
  });

  test("a read with a :name marker in its name is reported, not dropped", () => {
    const result = readPipelineSql(`CREATE MATERIALIZED VIEW daily AS
      SELECT * FROM :source_catalog.sales.transactions t JOIN main.sales.stores s ON t.store = s.id`);
    expect(result.reads.map((r) => r.source)).toEqual(["main.sales.stores"]);
    expect(result.unread).toEqual([{ line: 2, target: "daily", reason: "a read named by a parameter: :source_catalog.sales.transactions", text: ":source_catalog.sales.transactions" }]);
  });

  test("a read through IDENTIFIER is named by a parameter, not a function", () => {
    const result = readPipelineSql(`CREATE STREAMING TABLE t AS SELECT * FROM STREAM(IDENTIFIER(:source_catalog || '.' || :source_schema || '.orders'));
      CREATE MATERIALIZED VIEW m AS SELECT * FROM a, IDENTIFIER(:other)`);
    expect(result.reads.map((r) => `${r.source} -> ${r.target}`)).toEqual(["a -> m"]);
    expect(result.unread.map((u) => `${u.target}: ${u.reason}`)).toEqual([
      "t: a read named by a parameter: IDENTIFIER(…)",
      "m: a read named by a parameter: IDENTIFIER(…)",
    ]);
  });

  test("a dataset or flow target named by a parameter is reported, never drawn as IDENTIFIER", () => {
    const result = readPipelineSql(`CREATE OR REFRESH MATERIALIZED VIEW IDENTIFIER(:target) AS SELECT * FROM main.sales.transactions;
      CREATE STREAMING TABLE :name;
      CREATE FLOW f AS INSERT INTO IDENTIFIER(:sink) BY NAME SELECT * FROM STREAM(src)`);
    expect(result.datasets).toEqual([]);
    expect(result.flowTargets).toEqual([]);
    expect(result.unread.map((u) => u.reason)).toEqual([
      "a table named by a parameter: IDENTIFIER(…)",
      "reads main.sales.transactions into a table the inspector could not name",
      "a table named by a parameter: :name",
      "a flow target named by a parameter: IDENTIFIER(…)",
      "reads src into a flow target the inspector could not name",
    ]);
  });

  test("the reads of a dataset named by a parameter are reported, not dropped", () => {
    const result = readPipelineSql(`CREATE MATERIALIZED VIEW IDENTIFIER(:n) AS SELECT * FROM bronze.orders o JOIN :c.sales.stores s ON o.s = s.id;
      CREATE FLOW f AS AUTO CDC INTO IDENTIFIER(:t) FROM STREAM(raw.cdc) KEYS (id) SEQUENCE BY ts;
      APPLY CHANGES INTO :t2 FROM STREAM(raw.legacy) KEYS (id) SEQUENCE BY ts;
      CREATE STREAMING TABLE \${missing} AS SELECT * FROM STREAM read_files('/Volumes/a')`);
    expect(result.reads).toEqual([]);
    expect(result.unread.map((u) => u.reason)).toEqual([
      "a table named by a parameter: IDENTIFIER(…)",
      "a read named by a parameter: :c.sales.stores",
      "reads bronze.orders into a table the inspector could not name",
      "a change target named by a parameter: IDENTIFIER(…)",
      "reads raw.cdc into a change target the inspector could not name",
      "a change target named by a parameter: :t2",
      "reads raw.legacy into a change target the inspector could not name",
      "a table named by a setting: \${missing}",
      "reads /Volumes/a into a table the inspector could not name",
    ]);
  });

  test("a table called identifier with a column list is a table, not a parameter", () => {
    const result = readPipelineSql(`CREATE OR REFRESH MATERIALIZED VIEW identifier (id INT, name STRING) AS SELECT * FROM bronze.a;
      CREATE VIEW Identifier (a, b) AS SELECT * FROM bronze.b`);
    expect(result.datasets.map((d) => d.name)).toEqual(["identifier", "Identifier"]);
    expect(result.reads.map((r) => `${r.source} -> ${r.target}`)).toEqual(["bronze.a -> identifier", "bronze.b -> Identifier"]);
    expect(result.unread).toEqual([]);
  });

  test("a table called identifier, with no brackets after it, is still a table", () => {
    expect(edges("CREATE MATERIALIZED VIEW identifier AS SELECT * FROM `identifier`")).toEqual(["identifier -> identifier"]);
  });
});

describe("pipeline SQL: what is not a dataset", () => {
  test("SET, USE and other statements are counted, not drawn", () => {
    const result = readPipelineSql(`SET spark.x = 1; USE CATALOG main; CREATE FUNCTION f() RETURNS INT RETURN 1;`);
    expect(result.datasets).toEqual([]);
    expect(result.ignored).toBe(2);
    expect(result.unread.map((u) => u.reason)).toEqual(["a CREATE FUNCTION statement the view does not draw"]);
  });
});

describe("pipeline SQL: dotted identifiers across whitespace and USE variables (#593)", () => {
  test("joins dotted identifiers across spaces, newlines, and comments before splitting statements", () => {
    const result = readPipelineSql(`
      USE CATALOG main
      USE SCHEMA main .
        sales
      CREATE MATERIALIZED VIEW mv .
        out AS
      SELECT * FROM catalog . /* schema */
        schema . -- table
        orders
      JOIN STREAM(LIVE .
        raw_events) USING (id)
      CREATE MATERIALIZED VIEW next_mv AS SELECT * FROM mv . out
    `);
    expect(result.datasets.map((d) => ({ name: d.name, namespace: d.namespace }))).toEqual([
      { name: "mv.out", namespace: { catalog: "main", schema: "sales" } },
      { name: "next_mv", namespace: { catalog: "main", schema: "sales" } },
    ]);
    expect(result.reads.map((r) => `${r.source} -> ${r.target} (${r.streaming ? "stream" : "batch"})`)).toEqual([
      "catalog.schema.orders -> mv.out (batch)",
      "raw_events -> mv.out (stream)",
      "mv.out -> next_mv (batch)",
    ]);
  });

  test("preserves backtick invariant and does not merge numeric literals across dots", () => {
    const numeric = tokenize("SELECT 1 . 2, 1.5 . 3 FROM orders")[0]!;
    expect(numeric.map((t) => t.text)).toEqual(["SELECT", "1", ".", "2", ",", "1.5", ".", "3", "FROM", "orders"]);

    const quotedTokens = tokenize("SELECT * FROM `SELECT` . tbl JOIN db . `CREATE` JOIN db . `1` JOIN `LIVE` . raw")[0]!;
    const selectTbl = quotedTokens.find((t) => t.text === "SELECT.tbl");
    const dbCreate = quotedTokens.find((t) => t.text === "db.CREATE");
    const dbOne = quotedTokens.find((t) => t.text === "db.1");
    const liveRaw = quotedTokens.find((t) => t.text === "LIVE.raw");
    expect(selectTbl).toMatchObject({ kind: "word", upper: "", parts: ["SELECT", "tbl"] });
    expect(dbCreate).toMatchObject({ kind: "word", upper: "", parts: ["db", "CREATE"] });
    expect(dbOne).toMatchObject({ kind: "word", upper: "", parts: ["db", "1"] });
    expect(liveRaw).toMatchObject({ kind: "word", upper: "", parts: ["LIVE", "raw"] });

    expect(edges("CREATE MATERIALIZED VIEW m AS SELECT 1 . 2 AS n FROM `LIVE` . raw JOIN `my catalog` . `my schema` . tbl"))
      .toEqual(["LIVE.raw -> m", "my catalog.my schema.tbl -> m"]);
  });

  test("coalesces parameter, setting, and Spark file reads across whitespace", () => {
    const result = readPipelineSql(
      "CREATE MATERIALIZED VIEW m AS SELECT * FROM ${cat} . ${sch} . orders JOIN :param_cat . s . t JOIN parquet . `/Volumes/x`",
      { cat: "main", sch: "sales" },
    );
    expect(result.reads.map((r) => r.source)).toEqual(["main.sales.orders", "files:/Volumes/x"]);
    expect(result.unread.map((u) => u.text)).toEqual([":param_cat.s.t"]);
  });

  test("USE CATALOG, USE SCHEMA, and USE DATABASE substitute configuration variables", () => {
    const resolved = readPipelineSql(`
      USE CATALOG \${cat};
      USE SCHEMA \${sch};
      CREATE MATERIALIZED VIEW a AS SELECT * FROM t1;
      USE DATABASE \${db};
      CREATE MATERIALIZED VIEW b AS SELECT * FROM t2;
      USE \${both};
      CREATE MATERIALIZED VIEW c AS SELECT * FROM t3;
      USE SCHEMA \${backticked};
      CREATE MATERIALIZED VIEW d AS SELECT * FROM t4;
    `, { cat: "main", sch: "bronze", db: "silver", both: "analytics.gold", backticked: "`odd.cat`.curated" });
    expect(resolved.datasets.map((d) => [d.name, d.namespace])).toEqual([
      ["a", { catalog: "main", schema: "bronze" }],
      ["b", { catalog: "main", schema: "silver" }],
      ["c", { catalog: "analytics", schema: "gold" }],
      ["d", { catalog: "odd.cat", schema: "curated" }],
    ]);
    expect(resolved.unread).toEqual([]);
  });

  test("unresolved USE variables reset namespace conservatively without guessing", () => {
    const afterCatalogMissing = readPipelineSql(`
      USE CATALOG main;
      USE SCHEMA sales;
      USE CATALOG \${missing_cat};
      CREATE MATERIALIZED VIEW a AS SELECT * FROM t1;
    `);
    expect(afterCatalogMissing.datasets[0]!.namespace).toEqual({ catalog: null, schema: null });

    const afterSingleSchemaMissing = readPipelineSql(`
      USE CATALOG main;
      USE SCHEMA sales;
      USE SCHEMA \${missing_schema};
      CREATE MATERIALIZED VIEW a AS SELECT * FROM t1;
      USE DATABASE \${missing_db};
      CREATE MATERIALIZED VIEW b AS SELECT * FROM t2;
      USE \${missing_ns};
      CREATE MATERIALIZED VIEW c AS SELECT * FROM t3;
    `);
    expect(afterSingleSchemaMissing.datasets.map((d) => d.namespace)).toEqual([
      { catalog: null, schema: null },
      { catalog: null, schema: null },
      { catalog: null, schema: null },
    ]);

    const explicitCatalogUnresolvedSchema = readPipelineSql(`
      USE SCHEMA main.\${missing_schema};
      CREATE MATERIALIZED VIEW a AS SELECT * FROM t1;
      USE DATABASE \${cat}.\${missing_schema};
      CREATE MATERIALIZED VIEW b AS SELECT * FROM t2;
      USE \${missing_cat}.sales;
      CREATE MATERIALIZED VIEW c AS SELECT * FROM t3;
    `, { cat: "analytics" });
    expect(explicitCatalogUnresolvedSchema.datasets.map((d) => d.namespace)).toEqual([
      { catalog: "main", schema: null },
      { catalog: "analytics", schema: null },
      { catalog: null, schema: null },
    ]);

    const emptyVar = readPipelineSql(`
      USE CATALOG \${empty};
      CREATE MATERIALIZED VIEW a AS SELECT 1;
      USE SCHEMA \${trailing_dot};
      CREATE MATERIALIZED VIEW b AS SELECT 1;
    `, { empty: "", trailing_dot: "main." });
    expect(emptyVar.datasets.map((d) => d.namespace)).toEqual([
      { catalog: null, schema: null },
      { catalog: null, schema: null },
    ]);
  });
});
