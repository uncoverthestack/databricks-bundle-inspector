Added

- **Misspelled variables are found in every setting, not only in tasks** ([#229](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/229)). A `${var.*}` that names no declared variable is now listed at its own line in job settings, job clusters, pipelines, other resources, `permissions`, `run_as`, `workspace` and the rest, with the targets it fails. `bundle validate` stops at the first one and names no line. When one letter is off, the fix says which variable you may have meant.
- **A bare `${var}` is listed too** ([#1163](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1163)). The Databricks CLI crashes on it without saying where it is.
