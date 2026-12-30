Fixed

- **Python below `%pip` in the same cell is read** ([#1381](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1381)). The whole cell was skipped, so a widget it creates was reported as not passed, and a secret or widget it reads wasn't checked. Databricks runs that Python.
