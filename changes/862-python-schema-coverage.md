Changed

- **Schema rename checks cover SQL and YAML parameters only**: `schema_renamed_in_target` no longer scans Python strings, including `spark.table(...)` arguments and SQL inside `spark.sql(...)`. SQL files, SQL notebook cells (`%sql`), and YAML parameter checks remain supported. Python schema references are outside coverage; existing `dbutils` checks remain supported.
