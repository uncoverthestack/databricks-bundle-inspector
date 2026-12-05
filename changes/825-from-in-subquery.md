Fixed

- **`FROM {{name}}` in a subquery inside a function is reported** ([#825](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/825)). Such as `coalesce((SELECT count(*) FROM {{table}}), 0)`: Databricks puts the value in quotes, so the run may fail.
