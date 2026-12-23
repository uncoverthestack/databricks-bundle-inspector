Added

- **A Run Job task with `environment_key` is an error** ([#942](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/942)). `bundle validate` passes it and `bundle deploy` fails. The finding says to remove the key.
- **The older `notebook_params` field on a Run Job task is an error where Databricks refuses it** ([#940](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/940)). A value with a reference such as `{{job.parameters.env}}` fails deploy. Using it together with `job_parameters`, or for a job that declares parameters, deploys and then fails the run. Each finding says to use `job_parameters`.
