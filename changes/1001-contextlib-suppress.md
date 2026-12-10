Fixed

- **No missing-widget warning inside `contextlib.suppress`** ([#1001](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1001)). A widget read inside `with contextlib.suppress(Exception):` (or `suppress` imported from `contextlib`, also with `as` or a tuple of exceptions) is now treated like the same read inside `try/except Exception: pass`, and gets no `widget_not_set` warning. Exception types that don't catch a missing widget, such as `ValueError`, keep the warning.
