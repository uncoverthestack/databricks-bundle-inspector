Fixed

- **The Issues list says what the problem is first** ([#1271](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1271)). For some checks, the main line had only a detail, such as `Columns: Total`, and the problem was cut off in the grey line under it, or missing. Now the main line says that the alert may fail, and the detail is under it. This also covers variables that refer to each other in a loop, wheels with no build command, files a pipeline doesn't accept, tasks with the wrong `source`, and folders that couldn't be fully checked.
