Fixed

- **`sync.include` and `sync.exclude` are matched the way deploy matches them** ([#1369](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1369)). `tests/*` in `sync.exclude` also leaves out `src/tests/`, so a task on a notebook there gets a warning before the run fails. A file that a later pattern brings back, such as `!/src` after `/*`, and a folder that differs only in letter case no longer get a false warning.
