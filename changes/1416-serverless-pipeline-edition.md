Added

- **A serverless pipeline with `edition: PRO` or `CORE` gets an error** ([#1416](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1416)). `bundle validate` passes, then `bundle deploy` refuses it, because serverless pipelines only take the `ADVANCED` edition. Every target is checked before you pick one.
