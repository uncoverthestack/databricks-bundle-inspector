Fixed

- **No "may not have this table" when every target adds files to the pipeline** ([#1507](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1507)). With no target picked, only the bundle's own files were read. Pick a target to check the selection with that target's files.
