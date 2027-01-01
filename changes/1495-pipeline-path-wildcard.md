Fixed

- **A wildcard in a pipeline's `file` or `notebook` path is no longer reported as a missing file** ([#1495](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1495)). With no target picked, `path: ./transformations/*.py` was an error although the files were there. Each file it matches is now read as a source of the pipeline, as the Databricks CLI does.
