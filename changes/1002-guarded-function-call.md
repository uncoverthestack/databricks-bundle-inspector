Fixed

- **No missing-widget warning for a read in a function called only inside `try`** ([#1002](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1002)). A widget read inside a function now gets no `widget_not_set` warning when every call of that function in the same file is inside a `try` whose `except` catches the missing widget (or a `contextlib.suppress` that does). One unguarded call, or the function passed around, keeps the warning.
