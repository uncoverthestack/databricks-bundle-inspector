import { describe, expect, test } from "@jest/globals";
import { queryOutputColumns } from "../../../bundle/sqlColumns.js";

describe("queryOutputColumns (#572)", () => {
  test.each([
    ["select id DIV id as ratio from range(1, 3)", ["ratio"]],
    ["select 2 as total", ["total"]],
    ["SELECT 2 AS Total", ["Total"]],
    ["select 2 total", ["total"]],
    ["select 2 as `my col`", ["my col"]],
    ["select t.total from (select 2 as total) t", ["total"]],
    ["select a.b.c from t", ["c"]],
    ["select 2 as total, 1 as lim", ["total", "lim"]],
    ["with d as (select 2 as revenue) select revenue as total from d", ["total"]],
    ["with recursive d (x) as (select 1), e as (select 2 as y) select x as total from d", ["total"]],
    ["select case when a then 1 else 2 end as c from t", ["c"]],
    ["select sum(x) over (partition by y) as s from t where z > 1", ["s"]],
    ["select x::int as y from t", ["y"]],
    ["select distinct a from t", ["a"]],
    ["select date_trunc('DAY', ts) as day from t", ["day"]],
    ["select x as `select` from t", ["select"]],
    ["select a.`weird.name` from t", ["weird.name"]],
    ["select a || ' ' || b as full_name, count(*) as cnt from t where c || d = 'x'", ["full_name", "cnt"]],
    ["-- daily\nselect /* n */ 2 as total;", ["total"]],
  ])("%s", (sql, columns) => {
    expect(queryOutputColumns(sql)).toEqual(columns);
  });

  // Columns it can't name: the check says nothing for these.
  test.each([
    "select * from t",
    "select t.* from t",
    "with d as (select 2 as total) select * from d",
    "select count(*) from range(3)",
    "select id DIV id from range(1, 3)",
    "select 1 + 1",
    "select 2",
    "select sum(id) from range(3)",
    "select case when a then 1 else 2 end from t",
    "select interval 1 day",
    "select a from x union select b from y",
    "select a as total from t |> where total > 1",
    "select x as y; select 1",
    "select ${var.col} as total",
    "select {{col}} as total",
    "from t select a",
    "values (1)",
    "",
  ])("not read: %s", (sql) => {
    expect(queryOutputColumns(sql)).toBeUndefined();
  });
});
