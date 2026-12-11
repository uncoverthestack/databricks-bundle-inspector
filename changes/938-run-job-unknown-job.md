Added

- **A Run Job `job_id` that isn't a job in the bundle** ([#938](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/938)). A misspelled job key, a pipeline or a job's name passes validate and may fail deploy.
- **Greater or less than on something that isn't a number** ([#919](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/919)). Written out, it may fail deploy; as a job parameter's default, it may fail the run.
