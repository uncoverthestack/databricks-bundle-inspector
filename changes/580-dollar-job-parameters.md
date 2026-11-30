Added

- **A job parameter written as `${job.parameters.x}` is reported** ([#580](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/580)). `bundle validate` passes it and `bundle deploy` fails, even when the job has that parameter. Write `{{job.parameters.x}}` instead. The inspector no longer reads the `${...}` form as the parameter's value.
