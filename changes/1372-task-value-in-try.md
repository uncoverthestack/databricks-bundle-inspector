Fixed

- **No false warning for a task value read inside `try`/`except`** ([#1372](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1372)). When the `except` catches the missing value and the notebook goes on, the inspector no longer says that the other task may not set it, or may not exist. An `except` that doesn't catch it, such as `except KeyError`, still gets the warning.
