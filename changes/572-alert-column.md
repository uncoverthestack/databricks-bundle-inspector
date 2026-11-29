Added

- **Detects an alert whose condition names a column its query doesn't return** ([#572](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/572)). Validate and deploy pass, and the alert fails when it runs with an error that doesn't name the column. Names must match letter case, and a column inside a `WITH` query doesn't count. Queries whose columns can't all be named, such as `select *` or `count(*)` with no alias, are left alone.
