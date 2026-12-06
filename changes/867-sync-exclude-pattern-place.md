Fixed

- **`excluded_from_sync` names the `sync.exclude` pattern and its file** ([#867](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/867)): the warning showed no pattern and its fix always pointed at `databricks.yml`, even for a pattern written in an included file such as `resources/sync.yml`. It now names the pattern as written, the file, and the line.
