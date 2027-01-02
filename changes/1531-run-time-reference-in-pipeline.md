Added

- **A job's run-time value in a pipeline's `configuration` is now an error** ([#1531](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1531)). `run: ${job.run_id}` there passes `bundle validate`, and deploy fails. The fix is to write the value itself: `{{job.run_id}}` works in a job, but stays as text in a pipeline.
