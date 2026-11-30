# alert-columns (#572)

Each alert was deployed with a job running it as an `alert_task`, then the job was run: Databricks CLI v1.28.0, serverless SQL warehouse, 2026-11-29, two runs each with the same result. Every case passed `bundle validate` and `bundle deploy`. A failed run said `Alert task: Incompatible type in alert evaluation OR the empty result state is set to ERROR`, without naming the column.

| Alert | Query | Column named | Run | Finding |
|---|---|---|---|---|
| c01_control | `select 2 as total` | `total` | passed | none |
| c02_wrong | `select 2 as total` | `value` | failed | yes |
| c03_cte_ok | `with d as (select 2 as revenue) select revenue as total from d` | `total` | passed | none |
| c04_cte_inner | same | `revenue` | failed | yes |
| c05_cte_star_ok | `with d as (select 2 as total) select * from d` | `total` | passed | none |
| c06_cte_star_wrong | same | `value` | failed | none: `*` isn't read |
| c07_count_1 | `select count(*) from range(3)` | `count(1)` | passed | none |
| c08_count_star | same | `count(*)` | failed | none: an unnamed column isn't read |
| c09_thr_ok | `select 2 as total, 1 as lim` | source `total`, threshold column `lim` | passed | none |
| c10_thr_bad | same | threshold column `nope` | failed | yes |
| c11_qualified | `select t.total from (select 2 as total) t` | `total` | passed | none |
| c12_mixed_ok | `select 2 as Total` | `Total` | passed | none |
| c13_mixed_lower | same | `total` | failed | yes: letter case counts |
| c14_implicit_alias | `select 2 total` | `total` | passed | none |
| c15_backtick | ``select 2 as `my col` `` | `my col` | passed | none |
| c16_sum_unaliased | `select sum(id) from range(3)` | `sum(id)` | passed | none |
| c17_lit_spaces | `select 1 + 1` | `(1 + 1)` | passed | none |

An alert on its own schedule, not in a job, with a wrong column (`value` for `total`) went to state `ERROR`; the same alert with `total` went to `TRIGGERED`.
