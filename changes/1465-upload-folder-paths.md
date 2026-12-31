Fixed

- **Files named with `${workspace.file_path}` are checked when you pick a target** ([#1465](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1465)). A task or pipeline path such as `${workspace.file_path}/src/etl` is now read like any other file in the bundle. If no file would be uploaded there, a warning says so: `bundle validate` and deploy don't check these paths, and the run may fail.
