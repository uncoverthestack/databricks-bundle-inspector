Fixed

- **A folder in `sync.paths` that YAML reads as a number counts** ([#1384](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1384)). With `paths: [src, 2024]`, files in `2024` were reported as not deployed. The Databricks CLI uploads them.
