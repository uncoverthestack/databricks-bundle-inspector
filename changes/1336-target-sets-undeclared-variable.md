Added

- **A target that sets a variable the bundle doesn't declare is listed** ([#1336](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1336)). With `warehous_id` under `prod` and `warehouse_id` declared, `dev` works and `prod` stops at deploy. [`unresolved_variable`](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/docs/checks.md#unresolved_variable) now names the line, the targets that stop, and the declared variable it may be.
