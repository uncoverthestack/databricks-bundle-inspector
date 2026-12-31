Fixed

- **No warning for a widget read in a `try` that has an `except`** ([#1454](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1454)). A comment on the `except` line, or right under it, made the inspector miss that the notebook handles a missing widget. It no longer judges which errors the `except` catches or what it does then, so `except KeyError` gets no warning either.
