Fixed

- **No more "File not found" for a dashboard or alert that exists** ([#1184](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1184)). With a target picked, a dashboard or alert written in a subfolder such as `resources/` was reported as an error although its file was there. The same happened when `sync.paths` included a folder outside the bundle, and to apps when another file was missing.
