Added

- **A warning when a pipeline's code reads a setting the bundle doesn't set** ([#1125](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1125)). `bundle validate` and `bundle deploy` pass. Then `spark.conf.get("source_table")` may fail the run, and `${region}` in SQL may be read as empty text, so the run can succeed with wrong data. The warning is on the line that reads the setting and shows what to add under `configuration`.
