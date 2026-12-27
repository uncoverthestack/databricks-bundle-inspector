Fixed

- **The command-line tool says so when it can't write the report** ([#1289](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1289)). `--output reports/r.md` with no folder `reports` ran the whole check, then printed a stack trace. `check` and `changes` now say which folder is missing before they start, and exit with 2. The same goes for an `--output` that is a folder.
