Fixed

- **`--output` says when a file or folder can't be written to, before the check starts** ([#1356](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1356)). It ran the whole check, then printed a stack trace. `check` and `changes` now exit with 2, as for a folder that doesn't exist.
