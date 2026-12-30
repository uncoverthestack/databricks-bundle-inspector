Fixed

- **Findings on a value written as a YAML alias have a line** ([#1422](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1422)). For `libraries: *libs`, they lead to the line below `&libs` that has the value, as they already did for `<<: *libs`.
