Added

- **A task value read from a task on the other branch of an if/else condition is flagged** ([#924](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/924)). When the reading task runs, the other task was skipped and set no values, so the run fails.
