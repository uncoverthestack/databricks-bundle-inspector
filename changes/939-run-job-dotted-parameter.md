Added

- **Dotted job parameter names in Run Job values** ([#939](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/939)). `{{job.parameters.a.b}}` in `run_job_task.job_parameters` now gets the error `run_job_parameter_reference_with_dot`. The spaced and bracketed forms were not tested live and are not reported. Deploy passes, then the run fails with `Unexpected error while resolving references`, even when the calling job declares `a.b`. Before, it got nothing, or only the note that the parameter may be supplied at runtime.
