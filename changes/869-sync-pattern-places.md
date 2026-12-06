Fixed

- **`excluded_from_sync` lists every place a `sync.exclude` pattern is written** ([#869](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/869)): with the same pattern in two files, such as `src/*` in `databricks.yml` and `../src/*` in `resources/sync.yml`, the fix named one, so removing it left the file out still. The fix now names each file and line.
