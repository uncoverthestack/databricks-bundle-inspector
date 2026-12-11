Fixed

- **No "may not be used" note when a notebook reads its parameters with `getCurrentBindings()`** ([#1003](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1003)). A notebook that reads every parameter at once with `dbutils.notebook.entry_point.getCurrentBindings()` got `unused_parameter` on each task parameter, with a fix that said to remove it. It now gets `parameters_not_checked`, as `dbutils.widgets.getAll()` does: on serverless job runs (Databricks CLI v1.31.0, twice), both returned the task's and the job's parameters.
