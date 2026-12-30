Added

- **A trigger time under 60 seconds gets an error** ([#1402](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1402)). `bundle validate` passes a file arrival or table update trigger with `min_time_between_triggers_seconds: 30`, then `bundle deploy` refuses it. 60 and more are fine, and so is 0.
