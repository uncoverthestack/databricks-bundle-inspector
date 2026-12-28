Fixed

- **Copy review with only Python-defined jobs copies the bundle's report** ([#1311](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1311)). It copied the review of a "Selected job" that wasn't there, with "No issues detected". The full report also says now that jobs and pipelines defined in Python aren't checked.
- **The full bundle report shows the target's name when an outside value is the same** ([#1311](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1311)). With `BUNDLE_VAR_env=dev` set, target `dev` was written as `[omitted]`.
