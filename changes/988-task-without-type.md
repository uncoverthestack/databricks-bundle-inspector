Added

- **A task with no task type is reported on its own line** ([#988](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/988)). A task with none of the task types, for example when `notebook_path` is indented one level too little, now gets `Task "load" has no task type, so deploy may fail.` on the task's line. Before, it got the note `Task type not recognised by the inspector` at line 1. `bundle validate` passes such a task and `bundle deploy` fails with `No task defined for load` (checked live on Databricks CLI v1.31.0).
