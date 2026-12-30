Added

- **A job with the same `environment_key` twice gets an error** ([#1403](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1403)). It happens when a target lists the job's environment again to change its version: the Databricks CLI adds it instead of merging it. `bundle validate` passes, then `bundle deploy` refuses the job. Every target is checked before you pick one.
