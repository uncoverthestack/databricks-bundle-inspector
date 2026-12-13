Fixed

- **The structural preview no longer warns about a for-each loop's child job limit when a target changes that job** ([#1068](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1068)). A target can raise the child job's `max_concurrent_runs`, and so can development mode (to 4) or `presets.jobs_max_concurrent_runs` when the child sets no limit. The preview leaves the warning to checking a target, which reads the merged settings.
