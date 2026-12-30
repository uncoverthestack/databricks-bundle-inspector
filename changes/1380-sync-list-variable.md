Fixed

- **A variable in `sync.include` or `sync.exclude` is no longer read as plain text** ([#1380](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1380)). With no target picked, a file that `${var.folder}/**` brings back was reported as not deployed. The upload checks now say that they weren't done, until you pick a target.
