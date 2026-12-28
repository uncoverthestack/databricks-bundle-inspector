Added

- **A warning when a pipeline's SQL reads a `:name` parameter that nothing gives a value** ([#1341](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1341)). `bundle validate` and `bundle deploy` pass, and the run may then fail with "Found the unbound parameter". The warning is on the line that reads it and says where to add the value: under `parameters` of the pipeline or of the job that runs it. When no job in the bundle runs the pipeline, it is a note under **Not checked**, because whoever starts it can pass the value.
