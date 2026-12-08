Added

- **A task that waits on both outcomes of an if/else condition is flagged** ([#918](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/918)). It deploys, but Databricks skips it on every run and the run still succeeds. The warning suggests depending on a task from each branch with `run_if: AT_LEAST_ONE_SUCCESS`, which runs either way.
