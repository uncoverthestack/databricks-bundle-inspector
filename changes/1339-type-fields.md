Fixed

- **A field in an SQL type is no longer reported as a missing parameter** ([#1339](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1339)). With `STRUCT<id:INT, date:STRING>` in a SQL file or notebook, the inspector asked for a parameter called `STRING`, because `date` is also an SQL word.
