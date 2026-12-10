Fixed

- **No schema rename warning on a table's own name before a column** ([#999](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/999)). In `SELECT sales.region FROM finance_catalog.reporting.sales`, `sales.region` is the table and its column, so it no longer gets `schema_renamed_in_target` when the bundle also defines a schema named `sales`. This applies to a table named after `FROM`, `JOIN` or `USING` with no alias, in the same statement. Three-part names, a call such as `sales.fn(x)`, and the table name itself are checked as before.
