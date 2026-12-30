Added

- **A for-each task inside a for-each task gets an error** ([#1401](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1401)). `bundle validate` passes, then `bundle deploy` refuses the job. The fix is one loop with an item for every combination.
