Fixed

- **No false warning for a task value read inside `try`/`except`** ([#1372](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1372)). In a `try` that has an `except`, the inspector no longer says that the other task may not set the value, or may not exist.
