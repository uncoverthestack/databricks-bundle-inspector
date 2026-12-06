Fixed

- **Widget checks skip guarded or dead code, allow Python and SQL widgets to mix, and give dynamic-read notes their own code and line** ([#851](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/851)): `widget_not_set` no longer fires on `try/except` fallbacks, `if "env" in dbutils.widgets.getAll()` guards, `if False:` dead code, or widgets created in Python and read in `%sql` (verified on both serverless and classic compute). Dynamic widget "not checked" notes now use `parameters_not_checked` with the line number of the runtime read instead of `unused_parameter`.
