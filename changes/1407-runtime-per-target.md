Fixed

- **An old Databricks Runtime is judged as each target deploys it** ([#1407](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1407)). With no target picked, a version that every target replaces is no longer reported. One that only a target sets, or that comes from a variable holding the whole cluster, now is.
