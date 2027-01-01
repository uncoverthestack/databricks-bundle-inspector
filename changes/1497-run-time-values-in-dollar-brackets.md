Added

- **A value of the job run written as `${...}` is now an error** ([#1497](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1497)). `${job.run_id}`, `${tasks.load.values.rows}`, `${task.name}` and `${input}` pass `bundle validate`, and then deploy fails. The finding names the form to write, such as `{{job.run_id}}`. Until now only `${job.parameters.<name>}` was reported.
