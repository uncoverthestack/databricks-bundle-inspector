Fixed

- **The SQL preview fills empty values** ([#820](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/820)). An empty task parameter, and a job parameter written without a default, are shown as `''`, which is what Databricks runs. The note no longer says a job parameter replaces a task value that only points at it.
