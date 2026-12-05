Fixed

- **`FROM {{name}}` is reported in more subqueries** ([#825](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/825)). Such as `coalesce((SELECT count(*) FROM {{table}}), 0)` or `THEN (SELECT count(*) FROM {{table}})`: Databricks puts the value in quotes, so the run may fail.
