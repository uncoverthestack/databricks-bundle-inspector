Fixed

- **SQL and Python on the same line as `%sql` or `%python` is read** ([#1406](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1406)). In `%sql SELECT * FROM sales WHERE env = :env`, the parameter wasn't checked, and a widget created on such a line was reported as not passed. Databricks runs that code.
