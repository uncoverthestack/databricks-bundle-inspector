Added

- **A task value read from a Run Job task gets a warning** ([#1404](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1404)). Values set inside the job it runs stay in that job, so the read fails when the job runs. `bundle validate` and `bundle deploy` pass.
