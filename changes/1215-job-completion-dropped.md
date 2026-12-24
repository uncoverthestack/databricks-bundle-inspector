Added

- **A warning when `job_completion` shares one `trigger` with another type** ([#1215](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1215)). Databricks keeps only `job_completion`: a `periodic` beside it is dropped, and deploy says nothing. The fix now says how to keep both, in the `triggers` list.
