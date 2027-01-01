Fixed

- **The value of a `sensitive` variable no longer shows in an error** ([#1514](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1514)). When such a variable holds a block or a number, the Databricks CLI can't print the bundle and puts the value in its error. The error is now shown without it, in `dabi check` and in VS Code.
