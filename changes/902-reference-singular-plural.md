Added

- **A singular written for a plural in a `{{...}}` reference is now reported** ([#902](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/902)). Writing `{{tasks.load.value.rows}}` for `values`, `{{task.load.values.rows}}` for `tasks`, `{{job.trigger.types}}` for `type` or `{{tasks.q.output.row}}` for `rows` passes `bundle validate`. Passed to another job it also deploys, and then the run fails; elsewhere deploy fails, as it does for `{{job.parameter.x}}`. The finding shows the right form.
