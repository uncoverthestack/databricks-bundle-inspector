Fixed

- **With a target, a wrong path is listed once** ([#1420](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1420)). The Databricks CLI's own message about the same path, which has no line, was listed too: for a notebook without its extension, a dbt project, app, dashboard or alert that isn't there, a folder, or the wrong kind of file.
