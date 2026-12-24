Added

- **A warning when a job runs a continuous pipeline** ([#540](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/540)). Deploy starts a pipeline with `continuous: true`, so a job task that runs it may fail with "Pipeline update already in progress", though `bundle validate` and `bundle deploy` pass. The warning says why, and which targets it affects: development mode turns `continuous` off.
