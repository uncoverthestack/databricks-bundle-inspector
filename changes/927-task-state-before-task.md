Added

- **Reading how a task ran without running after it** ([#927](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/927)). `{{tasks.ingest.result_state}}`, `error_code` or `run_id` in a task that doesn't depend on `ingest` passes validate and may fail deploy.
- **`{{input}}` outside a loop, and an if/else task inside one** ([#928](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/928)). Both pass validate and may fail deploy.
