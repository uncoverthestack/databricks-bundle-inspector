Added

- **References in AI Function tasks are checked** ([#1214](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1214)). `{{tasks.<task>.output.table_name}}` with a misspelled task, or a task it doesn't run after, makes deploy fail, and `bundle validate` accepts it. The table, column and ID columns of an `ai_function_task` get the same errors as other tasks now, also for a job parameter that isn't declared or a name that needs backticks.
