Fixed

- **A value read from the inner task of a disabled for-each task is now flagged** ([#1069](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1069)). A disabled loop runs no iterations, so it sets no values. A task that reads it still runs, and gets an empty list instead of the value.
